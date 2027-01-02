import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  BrandKit,
  BrandKitSchema,
  SceneSpec,
  StaticDesignSpec,
  StaticDesignSpecSchema,
  VideoSpec,
  VideoSpecSchema,
} from "./types.js";
import {
  inferSubjectCluster,
  isRemoteRef,
  normalizeScenes,
  validateCopyAndFactFields,
  validateStaticDesignSpecObject,
  validateVideoSpecObject,
} from "./validator-core.js";

export {
  inferSubjectCluster,
  isRemoteRef,
  normalizeScenes,
  validateCopyAndFactFields,
  validateStaticDesignSpecObject,
  validateVideoSpecObject,
};

export function resolveAssetPath(src: string, baseDir: string): string {
  if (isRemoteRef(src) || isAbsolute(src)) return src;
  return resolve(baseDir, src);
}

function normalizeBrandLogoPath(brand: BrandKit, brandFilePath: string, repoRoot: string): BrandKit {
  if (!brand.logoSrc || isRemoteRef(brand.logoSrc) || isAbsolute(brand.logoSrc)) {
    return brand;
  }
  const relToBrand = resolve(dirname(brandFilePath), brand.logoSrc);
  if (existsSync(relToBrand)) {
    return { ...brand, logoSrc: relToBrand };
  }
  const relToRepo = resolve(repoRoot, brand.logoSrc);
  if (existsSync(relToRepo)) {
    return { ...brand, logoSrc: relToRepo };
  }
  return brand;
}

export function discoverExternalBrandKitPaths(clientSlug: string): string[] {
  const candidates: string[] = [];

  if (process.env.REELCRAFT_BRAND_PATH) {
    candidates.push(process.env.REELCRAFT_BRAND_PATH);
  }

  const searchRoots: string[] = [];
  if (process.env.REELCRAFT_BRANDS_DIR) {
    for (const part of process.env.REELCRAFT_BRANDS_DIR.split(":")) {
      if (part.trim()) searchRoots.push(part.trim());
    }
  }
  if (process.env.REELCRAFT_CLIENTS_ROOT) {
    searchRoots.push(process.env.REELCRAFT_CLIENTS_ROOT);
  }
  // Generic user workspace client folder fallback (no machine-specific volume hardcodes)
  searchRoots.push(resolve(homedir(), "Workspaces", "Clients"));

  for (const root of searchRoots) {
    if (!existsSync(root)) continue;
    const directFile = resolve(root, `${clientSlug}.brand.json`);
    if (existsSync(directFile)) candidates.push(directFile);

    const directSub = resolve(root, clientSlug, "brand-kit.json");
    if (existsSync(directSub)) candidates.push(directSub);

    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const bkPath = resolve(root, entry.name, "brand-kit.json");
        if (existsSync(bkPath)) candidates.push(bkPath);
      }
    } catch {
      // Ignore unreadable directories
    }
  }

  return [...new Set(candidates)];
}

export function loadBrandKit(clientSlug: string, repoRoot: string): BrandKit {
  for (const candidatePath of discoverExternalBrandKitPaths(clientSlug)) {
    try {
      const raw = JSON.parse(readFileSync(candidatePath, "utf8")) as { slug?: string };
      if (raw?.slug === clientSlug) {
        const parsed = BrandKitSchema.parse(raw);
        return normalizeBrandLogoPath(parsed, candidatePath, repoRoot);
      }
    } catch {
      // Skip malformed non-matching files unless it was explicitly targeted
    }
  }

  const brandPath = resolve(repoRoot, "clients", `${clientSlug}.brand.json`);
  if (!existsSync(brandPath)) {
    throw new Error(
      `Brand Kit "${clientSlug}" not found in workspace client folders (*/brand-kit.json) or ${brandPath}`,
    );
  }
  const raw = JSON.parse(readFileSync(brandPath, "utf8"));
  return normalizeBrandLogoPath(BrandKitSchema.parse(raw), brandPath, repoRoot);
}

export function validateVideoSpec(
  specPath: string,
  repoRoot: string,
  brandOverride?: BrandKit,
): { spec: VideoSpec; brand: BrandKit; scenes: SceneSpec[]; errors: string[] } {
  const raw = JSON.parse(readFileSync(specPath, "utf8"));
  const parsedSpec = VideoSpecSchema.parse(raw);
  const brand = brandOverride ?? loadBrandKit(parsedSpec.client, repoRoot);
  const { spec, scenes, errors } = validateVideoSpecObject(parsedSpec, brand);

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
    checkLocal(`scenes[${i}].blender.modelSrc`, sc.blender?.modelSrc);
    checkLocal(`scenes[${i}].blender.scriptSrc`, sc.blender?.scriptSrc);
  }
  for (const [i, ov] of spec.overlays.entries()) {
    checkLocal(`overlays[${i}].mediaSrc`, ov.mediaSrc);
    checkLocal(`overlays[${i}].blender.sceneSrc`, ov.blender?.sceneSrc);
    checkLocal(`overlays[${i}].blender.modelSrc`, ov.blender?.modelSrc);
    checkLocal(`overlays[${i}].blender.scriptSrc`, ov.blender?.scriptSrc);
  }
  if (spec.outro.bgImage.trim().length > 0) {
    checkLocal("outro.bgImage", spec.outro.bgImage);
  }
  checkLocal("vo.audioSrc", spec.vo.audioSrc);
  checkLocal("audio.bgm.src", spec.audio?.bgm?.src);
  for (const [i, sfx] of (spec.audio?.sfx ?? []).entries()) {
    checkLocal(`audio.sfx[${i}].src`, sfx.src);
  }

  return { spec, brand, scenes, errors };
}

export function validateStaticDesignSpec(
  specPath: string,
  repoRoot: string,
  brandOverride?: BrandKit,
): { spec: StaticDesignSpec; brand: BrandKit; errors: string[] } {
  const raw = JSON.parse(readFileSync(specPath, "utf8"));
  const parsed = StaticDesignSpecSchema.parse(raw);
  const brand = brandOverride ?? loadBrandKit(parsed.client, repoRoot);
  const res = validateStaticDesignSpecObject(parsed, brand);

  const specDir = resolve(specPath, "..");
  for (const [i, sl] of res.spec.slides.entries()) {
    if (sl.mediaSrc) {
      const p = resolveAssetPath(sl.mediaSrc, specDir);
      if (!isRemoteRef(p) && !existsSync(p)) {
        res.errors.push(`Missing slides[${i}].mediaSrc: ${p}`);
      }
    }
  }
  return res;
}
