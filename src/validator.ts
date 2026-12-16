import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { BrandKit, BrandKitSchema, SceneSpec, VideoSpec, VideoSpecSchema } from "./types.js";
import { isRemoteRef, normalizeScenes, validateVideoSpecObject } from "./validator-core.js";

export { isRemoteRef, normalizeScenes, validateVideoSpecObject };

export function resolveAssetPath(src: string, baseDir: string): string {
  if (isRemoteRef(src) || isAbsolute(src)) return src;
  return resolve(baseDir, src);
}

export function loadBrandKit(clientSlug: string, repoRoot: string): BrandKit {
  const brandPath = resolve(repoRoot, "clients", `${clientSlug}.brand.json`);
  if (!existsSync(brandPath)) {
    throw new Error(`Brand Kit not found: ${brandPath}`);
  }
  const raw = JSON.parse(readFileSync(brandPath, "utf8"));
  return BrandKitSchema.parse(raw);
}

export function validateVideoSpec(
  specPath: string,
  repoRoot: string,
  brandOverride?: BrandKit,
): { spec: VideoSpec; brand: BrandKit; scenes: SceneSpec[]; errors: string[] } {
  const raw = JSON.parse(readFileSync(specPath, "utf8"));
  const spec = VideoSpecSchema.parse(raw);
  const brand = brandOverride ?? loadBrandKit(spec.client, repoRoot);
  const { scenes, errors } = validateVideoSpecObject(spec, brand);

  // Verify local assets exist on disk
  const specDir = resolve(specPath, "..");
  const checkLocal = (label: string, src: string | undefined) => {
    if (!src) return;
    const p = resolveAssetPath(src, specDir);
    if (!isRemoteRef(p) && !existsSync(p)) {
      errors.push(`Missing ${label}: ${p}`);
    }
  };

  for (const [i, sc] of scenes.entries()) {
    checkLocal(`scenes[${i}].mediaSrc`, sc.mediaSrc);
    checkLocal(`scenes[${i}].secondarySrc`, sc.secondarySrc);
    checkLocal(`scenes[${i}].blender.sceneSrc`, sc.blender?.sceneSrc);
    checkLocal(`scenes[${i}].blender.scriptSrc`, sc.blender?.scriptSrc);
  }
  for (const [i, ov] of spec.overlays.entries()) {
    checkLocal(`overlays[${i}].mediaSrc`, ov.mediaSrc);
  }
  checkLocal("outro.bgImage", spec.outro.bgImage);
  checkLocal("vo.audioSrc", spec.vo.audioSrc);
  checkLocal("audio.bgm.src", spec.audio?.bgm?.src);
  for (const [i, sfx] of (spec.audio?.sfx ?? []).entries()) {
    checkLocal(`audio.sfx[${i}].src`, sfx.src);
  }

  return { spec, brand, scenes, errors };
}
