import type { JobSummary } from "../../types";

export type PipelineStageKey =
  | "all"
  | "draft"
  | "vo_review"
  | "contact_sheet"
  | "rendering"
  | "qc_ready"
  | "approved"
  | "error";

export function classifyJobPipelineStage(job: JobSummary): Exclude<PipelineStageKey, "all"> {
  if (job.approved) return "approved";
  if (job.renderState.status === "error") return "error";
  if (job.renderState.status === "rendering" || job.renderState.status === "queued") {
    return "rendering";
  }
  if (job.qcReport?.passed && job.hasMp4) return "qc_ready";
  const hasBlender = Boolean(job.spec?.scenes?.some((s) => s.type === "blender-3d" || s.blender));
  if (hasBlender && !job.hasContactSheet) return "contact_sheet";
  if (job.spec?.vo?.text && !job.spec.vo.audioSrc) return "vo_review";
  return "draft";
}

export function getPipelineStageLabel(
  stage: Exclude<PipelineStageKey, "all">,
  lang: "id" | "en",
): string {
  switch (stage) {
    case "draft":
      return "Draft";
    case "vo_review":
      return lang === "en" ? "VO Review" : "Review VO";
    case "contact_sheet":
      return "3D Sheet";
    case "rendering":
      return "Rendering";
    case "qc_ready":
      return "QC Ready";
    case "approved":
      return "Approved";
    case "error":
      return "Error";
  }
}

export function getPipelineStageTone(
  stage: Exclude<PipelineStageKey, "all">,
): "neutral" | "primary" | "success" | "warn" | "danger" {
  switch (stage) {
    case "approved":
      return "success";
    case "qc_ready":
      return "primary";
    case "rendering":
    case "vo_review":
    case "contact_sheet":
      return "warn";
    case "error":
      return "danger";
    default:
      return "neutral";
  }
}

export function formatJobDurationSec(job: JobSummary): string {
  const scenes = job.spec?.scenes ?? [];
  const total = scenes.reduce((acc, s) => acc + (s.durationSec || 0), 0) + (job.spec?.outro?.durationSec ?? 0);
  if (total <= 0) return "-";
  return `${total.toFixed(1)}s`;
}
