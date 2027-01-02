import type { BrandKit, VideoSpec } from "../../../types.js";
import { normalizeScenes } from "../../../validator-core.js";
import { isInternalSuperAdmin, type AuthContext } from "../../auth.js";
import type { CloudEnv } from "../../env.js";
import { ensureDriveAssetCached, verifyTenantDriveOwnership } from "../shared.js";

function collectSpecRemoteRefs(spec: VideoSpec, brand: BrandKit): string[] {
  const refs = new Set<string>();
  const add = (v?: string) => {
    if (v && (v.startsWith("gdrive:") || v.startsWith("r2:"))) {
      refs.add(v);
    }
  };
  for (const sc of normalizeScenes(spec)) {
    add(sc.mediaSrc);
    add(sc.secondarySrc);
    add(sc.blender?.sceneSrc);
    add(sc.blender?.modelSrc);
    add(sc.blender?.scriptSrc);
  }
  for (const ov of spec.overlays) {
    add(ov.mediaSrc);
    add(ov.blender?.sceneSrc);
    add(ov.blender?.modelSrc);
    add(ov.blender?.scriptSrc);
  }
  add(spec.outro.bgImage);
  add(spec.vo.audioSrc);
  add(spec.audio?.bgm?.src);
  for (const sfx of spec.audio?.sfx ?? []) add(sfx.src);
  add(brand.logoSrc);
  return [...refs];
}

async function isR2KeyOwnedByWorkspace(
  env: CloudEnv,
  workspaceSlug: string,
  r2Key: string,
): Promise<boolean> {
  if (!r2Key || r2Key.includes("\0") || r2Key.startsWith("/") || r2Key.includes("\\") || r2Key.includes("//")) {
    return false;
  }
  if (r2Key.split("/").some((segment) => segment === "..")) return false;
  if (
    r2Key.startsWith(`proxies/${workspaceSlug}/`) ||
    r2Key.startsWith(`brands/${workspaceSlug}/`) ||
    r2Key.startsWith(`cache/${workspaceSlug}/`) ||
    r2Key.startsWith(`assets3d/${workspaceSlug}/`)
  ) {
    return true;
  }
  const jobMatch = r2Key.match(/^jobs\/([^/]+)\//);
  if (jobMatch) {
    const jobRow = await env.REELCRAFT_DB.prepare(
      `SELECT client_slug FROM jobs WHERE job_id = ?`,
    )
      .bind(jobMatch[1])
      .first<{ client_slug: string }>();
    return Boolean(jobRow && jobRow.client_slug === workspaceSlug);
  }
  return false;
}

export async function resolveAssetUrlsForRender(
  env: CloudEnv,
  auth: AuthContext,
  origin: string,
  spec: VideoSpec,
  brand: BrandKit,
): Promise<{ ok: true; urlMap: Record<string, string> } | { ok: false; reason: string }> {
  const refs = collectSpecRemoteRefs(spec, brand);
  const urlMap: Record<string, string> = {};
  for (const ref of refs) {
    if (ref.startsWith("gdrive:")) {
      const fileId = ref.slice("gdrive:".length);
      if (!(await verifyTenantDriveOwnership(env, auth, spec.client, fileId))) {
        return { ok: false, reason: `Drive asset ${fileId} does not belong to workspace ${spec.client}` };
      }
      const cached = await ensureDriveAssetCached(env, spec.client, fileId);
      urlMap[ref] = `${origin}/media/${encodeURIComponent(cached.r2_key)}`;
    } else if (ref.startsWith("r2:")) {
      const key = ref.slice("r2:".length);
      const ownedByWorkspace = await isR2KeyOwnedByWorkspace(env, spec.client, key);
      if (!ownedByWorkspace && !isInternalSuperAdmin(auth)) {
        return { ok: false, reason: `R2 asset ${key} does not belong to workspace ${spec.client}` };
      }
      urlMap[ref] = `${origin}/media/${encodeURIComponent(key)}`;
    }
  }
  return { ok: true, urlMap };
}

export async function findBlockingGates(
  env: CloudEnv,
  jobId: string,
): Promise<Array<{ gate_key: string; status: string }>> {
  try {
    const res = await env.REELCRAFT_DB.prepare(
      `SELECT gate_key, status FROM job_gates WHERE job_id = ? AND gate_key IN ('vo', 'contact_sheet') AND status != 'approved'`,
    )
      .bind(jobId)
      .all<{ gate_key: string; status: string }>();
    return res.results ?? [];
  } catch {
    // Migration 0004 optional for legacy fixtures
    return [];
  }
}
