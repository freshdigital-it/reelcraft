import React, { useEffect, useState } from "react";
import { Grid2x2, Loader2 } from "lucide-react";
import type { JobGateRecord } from "../../../../src/types";
import { Badge, Button, Card, EmptyState } from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import { useGenerateContactSheetMutation } from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";
import type { StudioCapabilities } from "../../types";

export interface ContactSheetPanelProps {
  lang: StudioUiLang;
  jobId: string;
  contactSheetUrl: string | null;
  gate: JobGateRecord | null;
  activeSceneId: string | null;
  has3dScene: boolean;
  capabilities: StudioCapabilities;
  onJumpToRender: () => void;
}

export const ContactSheetPanel: React.FC<ContactSheetPanelProps> = ({
  lang,
  jobId,
  contactSheetUrl,
  gate,
  activeSceneId,
  has3dScene,
  capabilities,
  onJumpToRender,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const pushNotice = useEditorStore((s) => s.pushNotice);
  const generateMutation = useGenerateContactSheetMutation(jobId);

  const [genError, setGenError] = useState<string | null>(null);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [generatedHash, setGeneratedHash] = useState<string | null>(null);

  useEffect(() => {
    setGenError(null);
    setGeneratedUrl(null);
    setGeneratedHash(null);
  }, [jobId]);

  const handleGenerate = async () => {
    setGenError(null);
    try {
      const res = await generateMutation.mutateAsync({
        sceneId: activeSceneId ?? undefined,
        cellWidth: 512,
      });
      setGeneratedUrl(res.contactSheetUrl);
      setGeneratedHash(res.artifactHash);
      pushNotice(
        t(
          "Contact sheet 2x2 selesai dibuat. Gate 2 di-reset ke In Review.",
          "2x2 contact sheet generated. Gate 2 reset to In Review.",
        ),
        "success",
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : t("Gagal membuat contact sheet 2x2.", "Failed to generate 2x2 contact sheet.");
      setGenError(msg);
      pushNotice(msg, "danger");
    }
  };

  const baseSrc = generatedUrl || contactSheetUrl;
  const cacheBust = generatedHash || gate?.artifactHash;
  const previewSrc = baseSrc
    ? `${baseSrc}${cacheBust ? `${baseSrc.includes("?") ? "&" : "?"}v=${encodeURIComponent(cacheBust)}` : ""}`
    : null;

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Grid2x2 size={15} className="text-primary" aria-hidden="true" />
          <h2 className="text-sm font-bold text-text">{t("Contact Sheet (2x2)", "Contact Sheet (2x2)")}</h2>
        </div>
        {cacheBust ? (
          <Badge tone="neutral" className="font-mono text-[10px] tabular-nums">
            {cacheBust.slice(0, 8)}
          </Badge>
        ) : null}
      </div>

      <Button
        variant="primary"
        disabled={!has3dScene || !capabilities.canUseReelcraftStudio || generateMutation.isPending}
        onClick={() => void handleGenerate()}
      >
        {generateMutation.isPending ? (
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
        ) : (
          <Grid2x2 size={14} aria-hidden="true" />
        )}
        <span>
          {generateMutation.isPending
            ? t("Rendering 2x2...", "Rendering 2x2...")
            : t("Generate Contact Sheet 2x2", "Generate Contact Sheet 2x2")}
        </span>
      </Button>

      {genError ? (
        <div
          role="alert"
          className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
        >
          {genError}
        </div>
      ) : null}

      {previewSrc ? (
        <div className="overflow-hidden rounded-lg border border-border bg-surface-2">
          <img
            src={previewSrc}
            alt={t("Contact Sheet keyframe 3D", "3D keyframe contact sheet")}
            className="h-auto w-full object-contain"
          />
        </div>
      ) : (
        <EmptyState
          title={t("Contact sheet belum dirender.", "Contact sheet not rendered yet.")}
          action={
            <Button variant="default" size="sm" onClick={onJumpToRender}>
              {t("Lanjut ke Render / QC", "Go to Render / QC")}
            </Button>
          }
        />
      )}
    </Card>
  );
};
