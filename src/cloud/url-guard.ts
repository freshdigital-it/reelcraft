/**
 * Strict SSRF guard for outbound host-to-host URLs (webhooks, upload tickets, metrics pull).
 * Allows only HTTPS URLs targeting public internet hostnames (no private/loopback/link-local IPs,
 * no internal hostnames, no embedded credentials).
 */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isIpv4Literal(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host);
}

function isPrivateOrLiteralIpv6(host: string): boolean {
  const stripped = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (!stripped.includes(":")) return false;
  // Block all IPv6 literals to prevent ::1, fe80::, fc00::, ::ffff:127.0.0.1 bypasses
  return true;
}

export function validateSafeOutboundHttpsUrl(rawUrl: string): { valid: boolean; url?: URL; reason?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { valid: false, reason: "URL is empty or exceeds maximum length" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: "Malformed URL" };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, reason: "Only https:// URLs are permitted" };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: "Embedded credentials in URL are not permitted" };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || BLOCKED_HOSTNAMES.has(host)) {
    return { valid: false, reason: "Target host is not permitted" };
  }
  if (
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost") ||
    host.endsWith(".home.arpa")
  ) {
    return { valid: false, reason: "Internal domain suffixes are not permitted" };
  }
  if (isPrivateOrLiteralIpv6(host)) {
    return { valid: false, reason: "IPv6 literal targets are not permitted" };
  }
  if (isIpv4Literal(host)) {
    if (isPrivateIpv4(host) || /^\d+$/.test(host) || /^0x/i.test(host)) {
      return { valid: false, reason: "Private, loopback, or non-standard IP targets are not permitted" };
    }
  }
  if (!host.includes(".")) {
    return { valid: false, reason: "Target host must be a fully qualified public domain" };
  }
  return { valid: true, url: parsed };
}
