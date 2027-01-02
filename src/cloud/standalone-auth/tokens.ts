import type { CloudEnv } from "../env.js";

export const SESSION_COOKIE_NAME = "rc_session";
export const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days
const PBKDF2_ITERATIONS = 100_000;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomTokenHex(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(a)),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

// --- Password Hashing (PBKDF2-SHA256) ---

export async function hashPassword(password: string, saltHex?: string): Promise<{ hash: string; salt: string }> {
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return { hash: bytesToHex(new Uint8Array(derived)), salt: bytesToHex(salt) };
}

export async function verifyPassword(password: string, expectedHash: string, saltHex: string): Promise<boolean> {
  const computed = await hashPassword(password, saltHex);
  return constantTimeEqual(computed.hash, expectedHash);
}

// --- TOTP Secret Encryption at Rest (AES-GCM; requires dedicated TOTP_ENCRYPTION_KEY, fail-closed) ---

async function deriveAesKey(rawSecret: string, domain = "rc-totp"): Promise<CryptoKey> {
  const keyBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${domain}:${rawSecret}`));
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function resolveIntegrationEncryptionKey(env: CloudEnv): string {
  const keySource =
    env.INTEGRATION_ENCRYPTION_KEY?.trim() || env.TOTP_ENCRYPTION_KEY?.trim() || "";
  if (keySource.length >= 16) return keySource;
  if (env.ALLOW_DEV_NO_AUTH === "true") {
    return "reelcraft-dev-only-integration-key-32b";
  }
  throw new Error(
    "INTEGRATION_ENCRYPTION_KEY (or TOTP_ENCRYPTION_KEY, min 16 chars) must be configured to encrypt integration secrets",
  );
}

export async function encryptIntegrationSecret(secret: string, env: CloudEnv): Promise<string> {
  const keySource = resolveIntegrationEncryptionKey(env);
  const aesKey = await deriveAesKey(keySource, "rc-integration-secret");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    new TextEncoder().encode(secret),
  );
  return `aesgcm:${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipher))}`;
}

export async function decryptIntegrationSecret(stored: string, env: CloudEnv): Promise<string> {
  if (!stored.startsWith("aesgcm:")) {
    // Legacy plaintext fallback for rows created prior to encryption enforcement
    return stored;
  }
  const keySource = resolveIntegrationEncryptionKey(env);
  const [ivB64, ctB64] = stored.slice("aesgcm:".length).split(".");
  if (!ivB64 || !ctB64) {
    throw new Error("Malformed encrypted integration secret");
  }
  const aesKey = await deriveAesKey(keySource, "rc-integration-secret");
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlDecode(ivB64) as BufferSource },
    aesKey,
    base64UrlDecode(ctB64) as BufferSource,
  );
  return new TextDecoder().decode(plainBuf);
}

export async function encryptTotpSecret(secret: string, env: CloudEnv): Promise<string> {
  const keySource = env.TOTP_ENCRYPTION_KEY?.trim();
  if (!keySource || keySource.length < 16) {
    throw new Error("TOTP_ENCRYPTION_KEY (min 16 chars) must be configured before enabling 2FA");
  }
  const aesKey = await deriveAesKey(keySource);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    new TextEncoder().encode(secret),
  );
  return `aesgcm:${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipher))}`;
}

export async function decryptTotpSecret(stored: string, env: CloudEnv): Promise<string> {
  if (!stored.startsWith("aesgcm:")) {
    throw new Error("Unsupported or unencrypted TOTP secret format");
  }
  const keySource = env.TOTP_ENCRYPTION_KEY?.trim();
  if (!keySource || keySource.length < 16) {
    throw new Error("TOTP_ENCRYPTION_KEY must be configured to decrypt TOTP secret");
  }
  const [ivB64, ctB64] = stored.slice("aesgcm:".length).split(".");
  if (!ivB64 || !ctB64) {
    throw new Error("Malformed encrypted TOTP secret");
  }
  const aesKey = await deriveAesKey(keySource);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlDecode(ivB64) as BufferSource },
    aesKey,
    base64UrlDecode(ctB64) as BufferSource,
  );
  return new TextDecoder().decode(plainBuf);
}

// --- RFC 6238 TOTP (Web Crypto HMAC-SHA1) ---

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(str: string): Uint8Array {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function generateTotpSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return base32Encode(bytes);
}

export function buildOtpAuthUri(params: { issuer: string; email: string; secret: string }): string {
  const label = encodeURIComponent(`${params.issuer}:${params.email}`);
  const issuer = encodeURIComponent(params.issuer);
  return `otpauth://totp/${label}?secret=${params.secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

export async function generateTotpCode(secretBase32: string, timestampMs = Date.now()): Promise<string> {
  const counter = Math.floor(timestampMs / 1000 / 30);
  const counterBytes = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    counterBytes[i] = c & 0xff;
    c = Math.floor(c / 256);
  }
  const keyBytes = base32Decode(secretBase32);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counterBytes));
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, "0");
}

export async function verifyTotpCode(
  secretBase32: string,
  code: string,
  timestampMs = Date.now(),
  windowSteps = 1,
  lastUsedStep?: number | null,
): Promise<{ valid: boolean; matchedStep?: number }> {
  const normalized = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) return { valid: false };
  const baseStep = Math.floor(timestampMs / 1000 / 30);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateStep = baseStep + delta;
    const expected = await generateTotpCode(secretBase32, candidateStep * 30_000);
    if (await constantTimeEqual(normalized, expected)) {
      if (typeof lastUsedStep === "number" && candidateStep <= lastUsedStep) {
        return { valid: false };
      }
      return { valid: true, matchedStep: candidateStep };
    }
  }
  return { valid: false };
}

export async function generateRecoveryCodes(count = 8): Promise<{ plain: string[]; hashes: string[] }> {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = randomTokenHex(4).toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plain.push(formatted);
    hashes.push(await sha256Hex(formatted));
  }
  return { plain, hashes };
}
