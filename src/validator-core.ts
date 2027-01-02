import {
  BrandKit,
  SceneSpec,
  StaticDesignSpec,
  SubjectScope,
  VideoSpec,
} from "./types.js";

const EM_DASH_RE = /\u2014/;
const EN_DASH_RE = /\u2013/;

const GENERIC_FOLDER_NAMES = new Set([
  "",
  ".",
  "..",
  "assets",
  "public",
  "_assets",
  "vo",
  "bgm",
  "sfx",
  "out",
  "jobs",
  "downloads",
  "renders",
  "_renders",
]);

export function isRemoteRef(src: string): boolean {
  return (
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("gdrive:") ||
    src.startsWith("r2:")
  );
}

/**
 * Infers subject/project cluster name from an asset path or explicit override.
 * Example: "/.../DemoStudio/Before-After-Sedan/IMG_7422.MOV" -> "before-after-sedan"
 */
export function inferSubjectCluster(mediaSrc?: string, explicitCluster?: string): string | null {
  if (explicitCluster && explicitCluster.trim()) {
    return explicitCluster.trim().toLowerCase();
  }
  if (!mediaSrc || isRemoteRef(mediaSrc)) return null;
  const normalized = mediaSrc.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const parent = parts[parts.length - 2].trim().toLowerCase();
  if (GENERIC_FOLDER_NAMES.has(parent) || /^\d{4}-\d{2}$/.test(parent)) {
    return null;
  }
  return parent;
}

export function normalizeScenes(spec: VideoSpec): SceneSpec[] {
  if (spec.scenes && spec.scenes.length > 0) return spec.scenes.map((s) => ({ ...s }));
  return (spec.clips ?? []).map((clip, idx) => ({
    id: `scene-${idx + 1}`,
    type: "footage" as const,
    durationSec: clip.durationSec,
    mediaSrc: clip.src,
    clipStartSec: clip.startSec,
    secondaryClipStartSec: 0,
    cropAnchor: "center" as const,
    safeZoom: 1,
    calloutDurationSec: 2.2,
    badge: clip.label,
    transition: "fade" as const,
    panDirection: "in" as const,
  }));
}

function splitIntoSentences(text: string): string[] {
  return text
    .split(/(?<=[.?!;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function validateCopyAndFactFields(
  copyFields: Array<[string, string | undefined]>,
  brand: BrandKit,
): string[] {
  const errors: string[] = [];
  const forbidEmDash = brand.copyPolicies?.forbidEmDash ?? true;
  const forbidEnDash = brand.copyPolicies?.forbidEnDash ?? false;
  const forbiddenPatterns = brand.copyPolicies?.forbiddenPatterns ?? [];
  const productCatalog = brand.productCatalog ?? [];

  for (const [field, val] of copyFields) {
    if (!val) continue;

    if (forbidEmDash && EM_DASH_RE.test(val)) {
      errors.push(`Em-dash (—) forbidden in ${field}`);
    }
    if (forbidEnDash && EN_DASH_RE.test(val)) {
      errors.push(`En-dash (–) forbidden in ${field}`);
    }

    for (const rule of forbiddenPatterns) {
      const re = new RegExp(rule.pattern, rule.flags || "i");
      if (re.test(val)) {
        errors.push(`[Policy:${rule.id}] in ${field}: ${rule.reason}`);
      }
    }

    if (productCatalog.length > 0) {
      const units = splitIntoSentences(val);
      for (const unit of units.length > 0 ? units : [val]) {
        const lowerUnit = unit.toLowerCase();
        for (const prod of productCatalog) {
          const matched = prod.matchTerms.some((t) => lowerUnit.includes(t.toLowerCase()));
          if (!matched) continue;
          const excluded = prod.excludeIfAlsoMatches.some((t) => lowerUnit.includes(t.toLowerCase()));
          if (excluded) continue;

          for (const bad of prod.forbiddenCooccurringPatterns) {
            const badRe = new RegExp(bad.pattern, bad.flags || "i");
            if (badRe.test(unit)) {
              errors.push(`[Fact:${prod.id}] in ${field}: ${bad.reason} (sentence: "${unit}")`);
            }
          }
        }
      }
    }
  }

  return errors;
}

/**
 * Auto-applies configured BrandKit safe-crop (<= 1.15x) when an asset carries known edge defects (e.g. ceiling AC unit).
 */
export function applyBrandEdgeSafeCrop(
  scenes: SceneSpec[],
  spec: VideoSpec,
  brand: BrandKit,
): { scenes: SceneSpec[]; outro: VideoSpec["outro"] } {
  const autoCrop = brand.visualPolicy?.edgeDefectAutoCrop;
  if (!autoCrop) return { scenes, outro: spec.outro };

  const defectSet = new Set(autoCrop.defectTags.map((t) => t.toLowerCase()));
  const fileMatchers = autoCrop.filePatterns.map((p) => new RegExp(p, "i"));

  const shouldCrop = (mediaSrc?: string, defects?: string[]): boolean => {
    if (defects?.some((d) => defectSet.has(d.toLowerCase()))) return true;
    if (mediaSrc && fileMatchers.some((re) => re.test(mediaSrc))) return true;
    return false;
  };

  const nextScenes = scenes.map((sc) => {
    if ((sc.safeZoom ?? 1) === 1 && shouldCrop(sc.mediaSrc, sc.defects)) {
      return {
        ...sc,
        cropAnchor: autoCrop.cropAnchor,
        safeZoom: autoCrop.safeZoom,
      };
    }
    return sc;
  });

  let nextOutro = spec.outro;
  if (spec.outro.safeZoom === 1 && shouldCrop(spec.outro.bgImage, spec.outro.defects)) {
    nextOutro = {
      ...spec.outro,
      cropAnchor: autoCrop.cropAnchor,
      safeZoom: autoCrop.safeZoom,
    };
  }

  return { scenes: nextScenes, outro: nextOutro };
}

/**
 * Pure, runtime-agnostic validator usable in both Node.js and Cloudflare Workers.
 */
export function validateVideoSpecObject(
  spec: VideoSpec,
  brand: BrandKit,
): { spec: VideoSpec; brand: BrandKit; scenes: SceneSpec[]; errors: string[] } {
  const rawScenes = normalizeScenes(spec);
  const cropped = applyBrandEdgeSafeCrop(rawScenes, spec, brand);
  const scenes = cropped.scenes;
  const effectiveSpec: VideoSpec = { ...spec, outro: cropped.outro };
  const errors: string[] = [];

  if (scenes.length === 0) {
    errors.push("At least one scene (scenes[] or clips[]) is required");
  }

  const sceneVoBeats = scenes.filter((s) => typeof s.voText === "string" && s.voText.trim().length > 0);
  const hasGlobalVo = Boolean(effectiveSpec.vo?.text && effectiveSpec.vo.text.trim().length > 0);

  if (!hasGlobalVo && sceneVoBeats.length === 0) {
    errors.push("Voiceover script is required: provide either scenes[].voText or vo.text");
  }
  if (sceneVoBeats.length > 0 && sceneVoBeats.length !== scenes.length) {
    errors.push(
      `When using per-scene scenes[].voText beat-sync, every scene must include voText (${sceneVoBeats.length}/${scenes.length} provided)`,
    );
  }
  if (brand.visualPolicy?.requireBeatSyncVo && sceneVoBeats.length === 0) {
    errors.push("BrandKit visualPolicy.requireBeatSyncVo requires per-scene scenes[].voText");
  }

  const visualPolicy = brand.visualPolicy;
  const blenderMode = visualPolicy?.blender3dMode ?? "full";
  if (blenderMode === "disabled") {
    for (const [i, sc] of scenes.entries()) {
      if (sc.type === "blender-3d" || sc.blender) {
        errors.push(`scenes[${i}] Blender 3D is disabled by BrandKit visualPolicy.blender3dMode`);
      }
    }
    for (const [i, ov] of effectiveSpec.overlays.entries()) {
      if (ov.kind === "pip-3d" || ov.blender) {
        errors.push(`overlays[${i}] Blender 3D is disabled by BrandKit visualPolicy.blender3dMode`);
      }
    }
  } else if (blenderMode === "full_except_hook_outro") {
    if (scenes.length > 0 && (scenes[0].type === "blender-3d" || Boolean(scenes[0].blender))) {
      errors.push(
        "scenes[0] (opening hook) must show real client footage/photo, not Blender 3D (visualPolicy.blender3dMode='full_except_hook_outro'); place Blender 3D on scenes[1+] or as a pip-3d overlay",
      );
    }
  }

  if (visualPolicy?.forbidDarkMotionCards) {
    for (const [i, sc] of scenes.entries()) {
      if (sc.type === "motion-card" || sc.type === "kinetic-text") {
        errors.push(`scenes[${i}] (${sc.type}) is forbidden by BrandKit visualPolicy.forbidDarkMotionCards`);
      }
      if (sc.body && sc.body.trim().length > 0) {
        errors.push(`scenes[${i}].body second-line descriptive subtitle is forbidden by BrandKit visualPolicy`);
      }
    }
  }

  if (visualPolicy?.forbidOverlaySubtitle ?? false) {
    for (const [i, ov] of effectiveSpec.overlays.entries()) {
      if (ov.subtitle && ov.subtitle.trim().length > 0) {
        errors.push(`overlays[${i}].subtitle descriptive text is forbidden by BrandKit visualPolicy`);
      }
    }
  }

  if (
    (visualPolicy?.forbidHookCalloutOverlap ?? true) &&
    effectiveSpec.hook.text.trim().length > 0 &&
    scenes.length > 0 &&
    scenes[0].type !== "motion-card" &&
    scenes[0].type !== "kinetic-text" &&
    (Boolean(scenes[0].headline?.trim()) || Boolean(scenes[0].badge?.trim()))
  ) {
    errors.push(
      "scenes[0] headline/badge collides with HookCard during opening hook; keep scenes[0] clean and place step callouts on scenes[1+]",
    );
  }

  // Subject consistency lock (single-car / single-subject rule)
  const subjectScope: SubjectScope =
    effectiveSpec.subjectScope ?? visualPolicy?.defaultSubjectScope ?? "single";
  const clustersFound = new Map<string, string[]>();
  const recordCluster = (label: string, src?: string, explicit?: string) => {
    const cl = inferSubjectCluster(src, explicit);
    if (!cl) return;
    const list = clustersFound.get(cl) ?? [];
    list.push(label);
    clustersFound.set(cl, list);
  };

  for (const [i, sc] of scenes.entries()) {
    if (sc.type === "blender-3d" && !sc.subjectCluster) continue;
    recordCluster(`scenes[${i}].mediaSrc`, sc.mediaSrc, sc.subjectCluster);
    recordCluster(`scenes[${i}].secondarySrc`, sc.secondarySrc, sc.subjectCluster);
  }
  if (effectiveSpec.outro.bgImage.trim().length > 0) {
    recordCluster("outro.bgImage", effectiveSpec.outro.bgImage, effectiveSpec.outro.subjectCluster);
  } else {
    const canExtractHeroFrame =
      subjectScope === "single" &&
      scenes.some((s) => s.type !== "blender-3d" && Boolean(s.mediaSrc && s.mediaSrc.trim()));
    if (!canExtractHeroFrame) {
      errors.push(
        "outro.bgImage requires a real client visual (or single-subject camera footage/photo scene for automatic hero-frame extraction)",
      );
    }
  }

  if (subjectScope === "single" && clustersFound.size > 1) {
    const summary = [...clustersFound.entries()]
      .map(([cl, locs]) => `"${cl}" (${locs.join(", ")})`)
      .join(" vs ");
    errors.push(
      `Cross-subject asset mixing forbidden when subjectScope="single": found ${clustersFound.size} different subjects (${summary}). Keep 1 subject and condense VO duration, or set subjectScope="compilation" for multi-subject videos.`,
    );
  }

  const copyFields: Array<[string, string | undefined]> = [
    ["hook.text", effectiveSpec.hook.text],
    ["outro.headline", effectiveSpec.outro.headline],
    ["outro.ctaText", effectiveSpec.outro.ctaText],
    ["vo.text", effectiveSpec.vo.text],
    ["captionText", effectiveSpec.captionText],
    ["beforeAfter.beforeLabel", effectiveSpec.beforeAfter?.beforeLabel],
    ["beforeAfter.afterLabel", effectiveSpec.beforeAfter?.afterLabel],
    ...(effectiveSpec.listItems?.map((item, i): [string, string] => [`listItems[${i}].title`, item.title]) ?? []),
    ...scenes.flatMap((sc, i): Array<[string, string | undefined]> => [
      [`scenes[${i}].voText`, sc.voText],
      [`scenes[${i}].headline`, sc.headline],
      [`scenes[${i}].body`, sc.body],
      [`scenes[${i}].badge`, sc.badge],
    ]),
    ...effectiveSpec.overlays.flatMap((ov, i): Array<[string, string | undefined]> => [
      [`overlays[${i}].title`, ov.title],
      [`overlays[${i}].subtitle`, ov.subtitle],
    ]),
  ];

  errors.push(...validateCopyAndFactFields(copyFields, brand));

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

  for (const [i, ov] of effectiveSpec.overlays.entries()) {
    if (ov.kind === "pip-3d" && !ov.mediaSrc && !ov.blender) {
      errors.push(`overlays[${i}] (pip-3d) requires either blender config or pre-rendered mediaSrc`);
    }
  }

  if (effectiveSpec.template === "ReelsListicle" && (!effectiveSpec.listItems || effectiveSpec.listItems.length === 0)) {
    errors.push("ReelsListicle template requires non-empty listItems");
  }
  if (effectiveSpec.template === "ReelsBeforeAfter" && !effectiveSpec.beforeAfter) {
    errors.push("ReelsBeforeAfter template requires beforeAfter configuration");
  }

  return { spec: effectiveSpec, brand, scenes, errors };
}

/**
 * Shared BrandKit validator for static designs (Feed, Carousel, Story Graphic, Static Meta Ads).
 */
export function validateStaticDesignSpecObject(
  spec: StaticDesignSpec,
  brand: BrandKit,
): { spec: StaticDesignSpec; brand: BrandKit; errors: string[] } {
  const errors: string[] = [];
  const subjectScope: SubjectScope =
    spec.subjectScope ?? brand.visualPolicy?.defaultSubjectScope ?? "single";
  const clustersFound = new Map<string, string[]>();

  const copyFields: Array<[string, string | undefined]> = [["captionText", spec.captionText]];

  for (const [i, slide] of spec.slides.entries()) {
    if (slide.eyebrow && slide.eyebrow.trim().length > 0) {
      errors.push(`slides[${i}].eyebrow is forbidden (no eyebrow/kicker above headlines)`);
    }
    if ((brand.visualPolicy?.forbidOverlaySubtitle ?? true) && slide.subtitle && slide.subtitle.trim().length > 0) {
      errors.push(`slides[${i}].subtitle descriptive lead text is forbidden`);
    }
    if (slide.ctaText && /whatsapp|\bwa\b/i.test(slide.ctaText) && slide.hasWhatsappLogo === false) {
      errors.push(`slides[${i}].ctaText mentions WhatsApp without official WhatsApp logo (#25D366)`);
    }
    const cl = inferSubjectCluster(slide.mediaSrc, slide.subjectCluster);
    if (cl) {
      const list = clustersFound.get(cl) ?? [];
      list.push(`slides[${i}].mediaSrc`);
      clustersFound.set(cl, list);
    }

    copyFields.push(
      [`slides[${i}].headline`, slide.headline],
      [`slides[${i}].eyebrow`, slide.eyebrow],
      [`slides[${i}].subtitle`, slide.subtitle],
      [`slides[${i}].body`, slide.body],
      [`slides[${i}].ctaText`, slide.ctaText],
    );
  }

  if (subjectScope === "single" && clustersFound.size > 1) {
    const summary = [...clustersFound.entries()]
      .map(([cl, locs]) => `"${cl}" (${locs.join(", ")})`)
      .join(" vs ");
    errors.push(
      `Cross-subject asset mixing forbidden in static design when subjectScope="single": ${summary}`,
    );
  }

  errors.push(...validateCopyAndFactFields(copyFields, brand));
  return { spec, brand, errors };
}
