export interface GoogleServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  md5Checksum?: string;
  modifiedTime?: string;
  isDir: boolean;
  isMedia: boolean;
  mediaKind?: "video" | "photo" | "audio";
}

export interface DriveTreeFile extends DriveItem {
  folderPath: string;
  projectCluster: string;
}

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
  email: string;
}

let cachedToken: CachedToken | null = null;

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const clean = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export function parseServiceAccount(rawJson: string | undefined): GoogleServiceAccount {
  if (!rawJson) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON secret is not configured");
  }
  const parsed = JSON.parse(rawJson) as Partial<GoogleServiceAccount>;
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON must contain client_email and private_key");
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    token_uri: parsed.token_uri || "https://oauth2.googleapis.com/token",
  };
}

export async function getDriveAccessToken(sa: GoogleServiceAccount): Promise<string> {
  const now = Date.now();
  if (cachedToken && cachedToken.email === sa.client_email && cachedToken.expiresAtMs - 60_000 > now) {
    return cachedToken.accessToken;
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: DRIVE_SCOPE,
      aud: sa.token_uri || "https://oauth2.googleapis.com/token",
      iat,
      exp,
    }),
  );
  const signingInput = `${header}.${claim}`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  const assertion = `${signingInput}.${base64UrlEncode(new Uint8Array(sigBuf))}`;

  const tokenResp = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!tokenResp.ok) {
    throw new Error(`Google OAuth token exchange failed (${tokenResp.status}): ${await tokenResp.text()}`);
  }
  const data = (await tokenResp.json()) as { access_token: string; expires_in?: number };
  cachedToken = {
    accessToken: data.access_token,
    expiresAtMs: now + (data.expires_in ?? 3500) * 1000,
    email: sa.client_email,
  };
  return data.access_token;
}

function classifyMediaKind(mimeType: string, name: string): "video" | "photo" | "audio" | undefined {
  if (mimeType.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(name)) return "video";
  if (mimeType.startsWith("image/") || /\.(jpg|jpeg|png|webp|heic)$/i.test(name)) return "photo";
  if (mimeType.startsWith("audio/") || /\.(mp3|wav|m4a|aac)$/i.test(name)) return "audio";
  return undefined;
}

export async function listDriveFolder(sa: GoogleServiceAccount, folderId: string): Promise<DriveItem[]> {
  const token = await getDriveAccessToken(sa);
  const safeFolderId = folderId.replace(/'/g, "");
  const q = `'${safeFolderId}' in parents and trashed = false`;
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("q", q);
  url.searchParams.set("pageSize", "200");
  url.searchParams.set("corpora", "allDrives");
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("includeItemsFromAllDrives", "true");
  url.searchParams.set("orderBy", "folder,name");
  url.searchParams.set("fields", "files(id,name,mimeType,size,md5Checksum,modifiedTime)");

  const resp = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) {
    throw new Error(`Google Drive list failed (${resp.status}): ${await resp.text()}`);
  }
  const data = (await resp.json()) as {
    files?: Array<{
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      md5Checksum?: string;
      modifiedTime?: string;
    }>;
  };
  return (data.files ?? []).map((f) => {
    const isDir = f.mimeType === "application/vnd.google-apps.folder";
    const mediaKind = isDir ? undefined : classifyMediaKind(f.mimeType, f.name);
    const isMedia = !isDir && (Boolean(mediaKind) || /\.blend$/i.test(f.name));
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      size: f.size,
      md5Checksum: f.md5Checksum,
      modifiedTime: f.modifiedTime,
      isDir,
      isMedia,
      mediaKind,
    };
  });
}

/**
 * Recursively crawls a client's Google Drive root folder (up to maxDepth)
 * returning all video/photo/audio media files with folderPath and projectCluster.
 */
export async function listDriveTreeRecursive(
  sa: GoogleServiceAccount,
  rootFolderId: string,
  maxDepth = 4,
  maxFiles = 500,
): Promise<DriveTreeFile[]> {
  const results: DriveTreeFile[] = [];
  const queue: Array<{ folderId: string; folderPath: string; depth: number }> = [
    { folderId: rootFolderId, folderPath: "", depth: 0 },
  ];

  while (queue.length > 0 && results.length < maxFiles) {
    const cur = queue.shift()!;
    const entries = await listDriveFolder(sa, cur.folderId);
    for (const item of entries) {
      if (item.isDir) {
        if (cur.depth < maxDepth) {
          const nextPath = cur.folderPath ? `${cur.folderPath}/${item.name}` : item.name;
          queue.push({ folderId: item.id, folderPath: nextPath, depth: cur.depth + 1 });
        }
      } else if (item.mediaKind) {
        const projectCluster = cur.folderPath.split("/")[0] || "Root";
        results.push({
          ...item,
          folderPath: cur.folderPath || "Root",
          projectCluster,
        });
        if (results.length >= maxFiles) break;
      }
    }
  }
  return results;
}

export async function getDriveFileMeta(
  sa: GoogleServiceAccount,
  fileId: string,
): Promise<{ id: string; name: string; mimeType: string; size?: string; parents?: string[] }> {
  const token = await getDriveAccessToken(sa);
  const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("fields", "id,name,mimeType,size,parents");
  const resp = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) {
    throw new Error(`Google Drive file metadata failed (${resp.status}): ${await resp.text()}`);
  }
  return (await resp.json()) as {
    id: string;
    name: string;
    mimeType: string;
    size?: string;
    parents?: string[];
  };
}

/**
 * Verifies that a Google Drive folder or file resides under a tenant's mapped root folder
 * by walking up the `parents` chain (max depth 8) so shared Service Account credentials
 * cannot be abused to browse or stream another tenant's Drive assets.
 */
export async function isDriveItemUnderRoot(
  sa: GoogleServiceAccount,
  itemId: string,
  rootFolderId: string,
  maxDepth = 8,
): Promise<boolean> {
  if (!itemId || !rootFolderId) return false;
  if (itemId === rootFolderId) return true;
  const visited = new Set<string>([itemId]);
  let frontier: string[] = [itemId];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const curId of frontier) {
      let meta: { parents?: string[] };
      try {
        meta = await getDriveFileMeta(sa, curId);
      } catch {
        continue;
      }
      for (const p of meta.parents ?? []) {
        if (p === rootFolderId) return true;
        if (!visited.has(p)) {
          visited.add(p);
          next.push(p);
        }
      }
    }
    frontier = next;
  }
  return false;
}

export async function downloadDriveFileStream(
  sa: GoogleServiceAccount,
  fileId: string,
): Promise<Response> {
  const token = await getDriveAccessToken(sa);
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(120_000),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`Google Drive download failed (${resp.status})`);
  }
  return resp;
}
