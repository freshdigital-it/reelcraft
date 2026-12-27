import React, { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  BookOpen,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Volume2,
  XCircle,
} from "lucide-react";
import type { JobGateRecord, SceneSpec, VideoSpec } from "../../../../src/types";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  GateBadge,
  Input,
  Skeleton,
  Textarea,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  useGenerateVoMutation,
  useLexiconQuery,
  useUpdateGateMutation,
  type GenerateVoResult,
} from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";
import type { JobDetail, StudioCapabilities } from "../../types";

export interface VoGateStageProps {
  lang: StudioUiLang;
  clientSlug: string;
  job: JobDetail;
  gate: JobGateRecord | null;
  capabilities: StudioCapabilities;
  onUpdateSpec: (next: VideoSpec) => void;
  onUpdateScene: (scene: SceneSpec) => void;
}

export const VoGateStage: React.FC<VoGateStageProps> = ({
  lang,
  clientSlug,
  job,
  gate,
  capabilities,
  onUpdateSpec,
  onUpdateScene,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const pushNotice = useEditorStore((s) => s.pushNotice);
  const lexiconQuery = useLexiconQuery(clientSlug);
  const updateGateMutation = useUpdateGateMutation(job.jobId);
  const generateVoMutation = useGenerateVoMutation(job.jobId);

  const [note, setNote] = useState(gate?.note ?? "");
  const [lastGenResult, setLastGenResult] = useState<GenerateVoResult | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [voSourceMode, setVoSourceMode] = useState<"primary" | "scenes">(() =>
    (job.spec.vo?.text ?? "").trim().length > 0 ? "primary" : "scenes",
  );
  useEffect(() => {
    setNote(gate?.note ?? "");
  }, [job.jobId, gate?.note]);
  useEffect(() => {
    setLastGenResult(null);
    setGenError(null);
    setVoSourceMode((job.spec.vo?.text ?? "").trim().length > 0 ? "primary" : "scenes");
  }, [job.jobId]);

  const gateStatus = gate?.status ?? "pending";
  const vo = job.spec.vo ?? { text: "" };
  const lexiconEntries = lexiconQuery.data ?? [];
  const wordCount = (vo.text || "").trim().split(/\s+/).filter(Boolean).length;
  const estDurationSec = wordCount > 0 ? Math.max(1, wordCount / 2.4) : 0;

  const updateVoField = (patch: Partial<VideoSpec["vo"]>) => {
    if ("text" in patch) setVoSourceMode("primary");
    onUpdateSpec({
      ...job.spec,
      vo: {
        ...vo,
        ...patch,
      },
    });
  };

  const handleGenerateVo = async () => {
    setGenError(null);
    const sceneBeats = job.scenes
      .filter((s) => typeof s.voText === "string" && s.voText.trim().length > 0)
      .map((s) => ({ sceneId: s.id, voText: s.voText!.trim() }));
    const trimmedText = (vo.text ?? "").trim();
    const useScenes = voSourceMode === "scenes" && sceneBeats.length > 0;
    if (!useScenes && !trimmedText) {
      if (sceneBeats.length > 0) {
        // Fallback deterministically to scenes when primary text is empty.
        setVoSourceMode("scenes");
      } else {
        setGenError(t("Isi teks VO utama atau VO per scene terlebih dahulu.", "Enter primary VO text or per-scene VO first."));
        return;
      }
    }
    const payload =
      (useScenes || !trimmedText) && sceneBeats.length > 0
        ? {
            voiceId: vo.voiceId?.trim() || undefined,
            languageCode: vo.languageCode?.trim() || undefined,
            modelId: vo.modelId?.trim() || undefined,
            sceneBeats,
          }
        : {
            text: trimmedText,
            voiceId: vo.voiceId?.trim() || undefined,
            languageCode: vo.languageCode?.trim() || undefined,
            modelId: vo.modelId?.trim() || undefined,
          };
    try {
      const result = await generateVoMutation.mutateAsync(payload);
      setLastGenResult(result);
      pushNotice(
        result.cached
          ? result.gate.status === "approved"
            ? t(
                `Preview VO dari cache (${result.appliedLexiconCount} lexicon, Gate 1 tetap Approved).`,
                `VO preview from cache (${result.appliedLexiconCount} lexicon, Gate 1 stays Approved).`,
              )
            : t(
                `Preview VO dari cache (${result.appliedLexiconCount} lexicon diterapkan).`,
                `VO preview served from cache (${result.appliedLexiconCount} lexicon applied).`,
              )
          : t(
              `VO selesai dibuat (${result.appliedLexiconCount} lexicon diterapkan). Gate 1 di-reset ke In Review.`,
              `VO generated (${result.appliedLexiconCount} lexicon applied). Gate 1 reset to In Review.`,
            ),
        "success",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : t("Gagal membuat preview VO.", "Failed to generate VO preview.");
      setGenError(msg);
      pushNotice(msg, "danger");
    }
  };

  const activeAudioSrc = lastGenResult?.voAudioSrc || job.voAudioSrc;
  const activeAudioKey = lastGenResult?.artifactHash || gate?.artifactHash || activeAudioSrc || "none";

  const handleGateDecision = async (status: "approved" | "rejected") => {
    try {
      await updateGateMutation.mutateAsync({
        gateKey: "vo",
        input: {
          status,
          note: note.trim() || undefined,
        },
      });
      pushNotice(
        status === "approved"
          ? t("Gate 1 (VO) disetujui.", "Gate 1 (VO) approved.")
          : t("Gate 1 (VO) ditolak.", "Gate 1 (VO) rejected."),
        status === "approved" ? "success" : "warn",
      );
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal memperbarui Gate 1.", "Failed to update Gate 1."),
        "danger",
      );
    }
  };

  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-4 p-4 lg:grid-cols-3">
      {/* Left 2 columns: Script & VO editors */}
      <div className="flex flex-col gap-4 lg:col-span-2">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-text">{t("Naskah Voice-Over", "Voice-Over Script")}</h2>
            <div className="flex items-center gap-2">
              <Badge tone="neutral" className="tabular-nums">
                {wordCount} {t("kata", "words")}
              </Badge>
              <Badge tone="neutral" className="tabular-nums">
                ~{estDurationSec.toFixed(1)}s
              </Badge>
            </div>
          </div>

          <Textarea
            id="vo-full-text"
            label={t("Teks VO Utama", "Primary VO Text")}
            rows={5}
            value={vo.text ?? ""}
            onChange={(e) => updateVoField({ text: e.target.value })}
            placeholder={t("Tulis naskah voice-over di sini...", "Write voice-over script here...")}
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              id="vo-voice-id"
              label="Voice ID"
              value={vo.voiceId ?? ""}
              onChange={(e) => updateVoField({ voiceId: e.target.value || undefined })}
              placeholder="e.g. eleven_voice_id"
            />
            <Input
              id="vo-language-code"
              label={t("Kode Bahasa", "Language Code")}
              value={vo.languageCode ?? "id"}
              onChange={(e) => updateVoField({ languageCode: e.target.value || undefined })}
              placeholder="id / en"
            />
          </div>
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-text">{t("VO per Scene", "Per-Scene VO")}</h2>
            <Badge tone="neutral" className="tabular-nums">
              {job.scenes.length} {t("scene", "scenes")}
            </Badge>
          </div>

          {job.scenes.length === 0 ? (
            <EmptyState title={t("Belum ada scene pada project ini.", "No scenes in this project yet.")} />
          ) : (
            <div className="flex flex-col gap-2.5">
              {job.scenes.map((scene, idx) => (
                <div
                  key={scene.id}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-surface-2 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone="primary" className="tabular-nums">
                        #{idx + 1}
                      </Badge>
                      <span className="truncate text-xs font-semibold text-text">
                        {scene.headline || scene.id}
                      </span>
                      <Badge tone="neutral">{scene.type}</Badge>
                    </div>
                    <span className="text-[11px] font-semibold text-muted tabular-nums">
                      {scene.durationSec.toFixed(1)}s
                    </span>
                  </div>
                  <Textarea
                    aria-label={`${t("Teks VO scene", "Scene VO text")} ${idx + 1}`}
                    rows={2}
                    value={scene.voText ?? ""}
                    onChange={(e) => {
                      setVoSourceMode("scenes");
                      onUpdateScene({
                        ...scene,
                        voText: e.target.value || undefined,
                      });
                    }}
                    placeholder={t("Teks narasi untuk scene ini...", "Narration text for this scene...")}
                  />
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Right column: Audio preview, Gate 1 decision, Pronunciation Lexicon */}
      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Volume2 size={15} className="text-primary" aria-hidden="true" />
              <h2 className="text-sm font-bold text-text">{t("Preview Audio VO", "VO Audio Preview")}</h2>
            </div>
            {lastGenResult ? (
              <Badge tone={lastGenResult.cached ? "neutral" : "success"} className="tabular-nums">
                {lastGenResult.cached ? "cache hit" : "generated"}
              </Badge>
            ) : null}
          </div>

          <Button
            variant="primary"
            disabled={!capabilities.canUseReelcraftStudio || generateVoMutation.isPending}
            onClick={() => void handleGenerateVo()}
          >
            {generateVoMutation.isPending ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <Volume2 size={14} aria-hidden="true" />
            )}
            <span>
              {generateVoMutation.isPending
                ? t("Generating VO...", "Generating VO...")
                : t("Generate / Preview VO", "Generate / Preview VO")}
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

          {lastGenResult ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-2 px-3 py-2 text-[11px] text-muted tabular-nums">
              <span>
                {t("Lexicon diterapkan:", "Lexicon applied:")}{" "}
                <strong className="text-text">{lastGenResult.appliedLexiconCount}</strong>
              </span>
              <span className="truncate font-mono text-[10px]">
                {lastGenResult.artifactHash.slice(0, 12)}
              </span>
            </div>
          ) : null}

          {activeAudioSrc ? (
            <div className="flex flex-col gap-2">
              <audio key={activeAudioKey} controls src={activeAudioSrc} className="w-full" />
              <div className="text-[11px] text-muted truncate">{activeAudioSrc}</div>
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-border-strong bg-surface-2 px-3 py-5 text-center text-xs text-muted">
              {t(
                "Audio VO belum tersedia. Klik Generate / Preview VO sebelum mengunci durasi scene.",
                "VO audio is not available yet. Click Generate / Preview VO before locking scene timings.",
              )}
            </div>
          )}
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-text">{t("Keputusan Gate 1 (VO)", "Gate 1 Decision (VO)")}</h2>
            <GateBadge status={gateStatus} />
          </div>

          <Textarea
            id="gate-vo-note"
            label={t("Catatan Review", "Review Note")}
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("Catatan pelafalan, tempo, atau revisi...", "Pronunciation, pacing, or revision notes...")}
          />

          {gate?.decidedAt ? (
            <div className="text-[11px] text-muted tabular-nums">
              {t("Diperbarui:", "Updated:")} {new Date(gate.decidedAt).toLocaleString()}
              {gate.reviewerEmail ? ` (${gate.reviewerEmail})` : ""}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="approve"
              disabled={!capabilities.canApproveMedia || updateGateMutation.isPending}
              onClick={() => void handleGateDecision("approved")}
            >
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>{t("Approve VO", "Approve VO")}</span>
            </Button>
            <Button
              variant="danger"
              disabled={!capabilities.canApproveMedia || updateGateMutation.isPending}
              onClick={() => void handleGateDecision("rejected")}
            >
              <XCircle size={14} aria-hidden="true" />
              <span>{t("Reject", "Reject")}</span>
            </Button>
          </div>

          {!capabilities.canApproveMedia ? (
            <p className="text-[11px] text-muted">
              {t(
                "Akun Anda tidak memiliki izin untuk menyetujui Gate 1.",
                "Your account does not have permission to approve Gate 1.",
              )}
            </p>
          ) : null}
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen size={15} className="text-primary" aria-hidden="true" />
              <h2 className="text-sm font-bold text-text">{t("Pronunciation Lexicon", "Pronunciation Lexicon")}</h2>
            </div>
            <Link
              to={`/w/${encodeURIComponent(clientSlug)}/settings`}
              className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
            >
              <span>{t("Kelola", "Manage")}</span>
              <ExternalLink size={11} aria-hidden="true" />
            </Link>
          </div>

          {lexiconQuery.isLoading ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : lexiconQuery.isError ? (
            <ErrorState
              message={t("Gagal memuat Pronunciation Lexicon.", "Failed to load Pronunciation Lexicon.")}
              onRetry={() => void lexiconQuery.refetch()}
            />
          ) : lexiconEntries.length === 0 ? (
            <div className="rounded-md border border-dashed border-border-strong bg-surface-2 px-3 py-4 text-center text-xs text-muted">
              {t("Belum ada entri lexicon untuk workspace ini.", "No lexicon entries for this workspace yet.")}
            </div>
          ) : (
            <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto">
              {lexiconEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-2 px-2.5 py-1.5 text-xs"
                >
                  <span className="font-semibold text-text truncate">{entry.term}</span>
                  <span className="text-muted truncate">{entry.spoken}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};
