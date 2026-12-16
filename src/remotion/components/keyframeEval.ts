import { Easing, interpolate } from "remotion";
import type { Keyframe } from "../../types";

export interface EvaluatedTransform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

function getEasingFn(kf: Keyframe): (t: number) => number {
  if (kf.bezier) {
    const [x1, y1, x2, y2] = kf.bezier;
    return Easing.bezier(x1, y1, x2, y2);
  }
  if (kf.easing === "linear") return (t) => t;
  return Easing.inOut(Easing.cubic);
}

export function evaluateKeyframes(
  keyframes: Keyframe[] | undefined,
  progress: number,
  fallback: Partial<EvaluatedTransform> = {},
): EvaluatedTransform {
  const base: EvaluatedTransform = {
    x: fallback.x ?? 0,
    y: fallback.y ?? 0,
    scale: fallback.scale ?? 1,
    rotation: fallback.rotation ?? 0,
    opacity: fallback.opacity ?? 1,
  };
  if (!keyframes || keyframes.length === 0) return base;

  const sorted = [...keyframes].sort((a, b) => a.atProgress - b.atProgress);
  const clamped = Math.max(0, Math.min(1, progress));

  if (sorted.length === 1 || clamped <= sorted[0].atProgress) {
    const k = sorted[0];
    return { x: k.x, y: k.y, scale: k.scale, rotation: k.rotation, opacity: k.opacity };
  }
  const last = sorted[sorted.length - 1];
  if (clamped >= last.atProgress) {
    return { x: last.x, y: last.y, scale: last.scale, rotation: last.rotation, opacity: last.opacity };
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (clamped >= a.atProgress && clamped <= b.atProgress) {
      const span = Math.max(0.0001, b.atProgress - a.atProgress);
      const localT = (clamped - a.atProgress) / span;
      const eased = getEasingFn(b)(localT);
      return {
        x: interpolate(eased, [0, 1], [a.x, b.x]),
        y: interpolate(eased, [0, 1], [a.y, b.y]),
        scale: interpolate(eased, [0, 1], [a.scale, b.scale]),
        rotation: interpolate(eased, [0, 1], [a.rotation, b.rotation]),
        opacity: interpolate(eased, [0, 1], [a.opacity, b.opacity]),
      };
    }
  }
  return base;
}
