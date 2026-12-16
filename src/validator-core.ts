import { BrandKit, SceneSpec, VideoSpec } from "./types.js";

const EM_DASH_RE = /\u2014/;

export function isRemoteRef(src: string): boolean {
  return (
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("gdrive:") ||
    src.startsWith("r2:")
  );
}

export function normalizeScenes(spec: VideoSpec): SceneSpec[] {
  if (spec.scenes && spec.scenes.length > 0) return spec.scenes;
  return (spec.clips ?? []).map((clip, idx) => ({
    id: `scene-${idx + 1}`,
    type: "footage" as const,
    durationSec: clip.durationSec,
    mediaSrc: clip.src,
    clipStartSec: clip.startSec,
    secondaryClipStartSec: 0,
    badge: clip.label,
    transition: "fade" as const,
    panDirection: "in" as const,
  }));
}

/**
 * Pure, runtime-agnostic validator usable in both Node.js and Cloudflare Workers.
 */
export function validateVideoSpecObject(
  spec: VideoSpec,
  brand: BrandKit,
): { spec: VideoSpec; brand: BrandKit; scenes: SceneSpec[]; errors: string[] } {
  const scenes = normalizeScenes(spec);
  const errors: string[] = [];

  if (scenes.length === 0) {
    errors.push("At least one scene (scenes[] or clips[]) is required");
  }

  const copyFields: Array<[string, string | undefined]> = [
    ["hook.text", spec.hook.text],
    ["outro.headline", spec.outro.headline],
    ["outro.ctaText", spec.outro.ctaText],
    ["vo.text", spec.vo.text],
    ["beforeAfter.beforeLabel", spec.beforeAfter?.beforeLabel],
    ["beforeAfter.afterLabel", spec.beforeAfter?.afterLabel],
    ...(spec.listItems?.map((item, i): [string, string] => [`listItems[${i}].title`, item.title]) ?? []),
    ...scenes.flatMap((sc, i): Array<[string, string | undefined]> => [
      [`scenes[${i}].headline`, sc.headline],
      [`scenes[${i}].body`, sc.body],
      [`scenes[${i}].badge`, sc.badge],
    ]),
    ...spec.overlays.flatMap((ov, i): Array<[string, string | undefined]> => [
      [`overlays[${i}].title`, ov.title],
      [`overlays[${i}].subtitle`, ov.subtitle],
    ]),
  ];

  for (const [field, val] of copyFields) {
    if (val && EM_DASH_RE.test(val)) {
      errors.push(`Em-dash (—) forbidden in ${field}`);
    }
  }

  for (const [i, sc] of scenes.entries()) {
    if ((sc.type === "footage" || sc.type === "image-pan") && !sc.mediaSrc) {
      errors.push(`scenes[${i}] (${sc.type}) requires mediaSrc`);
    }
    if ((sc.type === "split-screen" || sc.type === "before-after") && (!sc.mediaSrc || !sc.secondarySrc)) {
      errors.push(`scenes[${i}] (${sc.type}) requires both mediaSrc and secondarySrc`);
    }
    if (sc.type === "blender-3d" && !sc.mediaSrc && !sc.blender) {
      errors.push(`scenes[${i}] (blender-3d) requires either blender config or pre-rendered mediaSrc`);
    }
  }

  if (spec.template === "ReelsListicle" && (!spec.listItems || spec.listItems.length === 0)) {
    errors.push("ReelsListicle template requires non-empty listItems");
  }
  if (spec.template === "ReelsBeforeAfter" && !spec.beforeAfter) {
    errors.push("ReelsBeforeAfter template requires beforeAfter configuration");
  }

  return { spec, brand, scenes, errors };
}
