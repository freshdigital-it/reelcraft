import React, { useEffect, useState } from "react";
import { KeyRound, Save, Trash2, Webhook } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  ErrorState,
  Input,
  Skeleton,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  useUpdateWorkspaceIntegrationMutation,
  useWorkspaceIntegrationQuery,
  type WorkspaceIntegrationPatch,
} from "../../queries/brand-queries";

export interface WorkspaceIntegrationCardProps {
  clientSlug: string;
  lang: StudioUiLang;
}

function isValidOptionalHttpsUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export const WorkspaceIntegrationCard: React.FC<WorkspaceIntegrationCardProps> = ({
  clientSlug,
  lang,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const query = useWorkspaceIntegrationQuery(clientSlug, Boolean(clientSlug));
  const mutation = useUpdateWorkspaceIntegrationMutation(clientSlug);

  const [webhookUrl, setWebhookUrl] = useState("");
  const [metricsPullUrl, setMetricsPullUrl] = useState("");
  const [urlsDirty, setUrlsDirty] = useState(false);
  const [webhookSecretInput, setWebhookSecretInput] = useState("");
  const [metricsTokenInput, setMetricsTokenInput] = useState("");
  const [clearWebhookSecret, setClearWebhookSecret] = useState(false);
  const [clearMetricsToken, setClearMetricsToken] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    setWebhookUrl("");
    setMetricsPullUrl("");
    setUrlsDirty(false);
    setWebhookSecretInput("");
    setMetricsTokenInput("");
    setClearWebhookSecret(false);
    setClearMetricsToken(false);
    setFormError(null);
    setSaveNotice(null);
    mutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientSlug]);

  useEffect(() => {
    if (query.data === undefined || urlsDirty) return;
    setWebhookUrl(query.data?.webhookUrl ?? "");
    setMetricsPullUrl(query.data?.metricsPullUrl ?? "");
  }, [query.data, urlsDirty]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setSaveNotice(null);

    if (!isValidOptionalHttpsUrl(webhookUrl)) {
      setFormError(
        t("Webhook URL harus memakai skema https:// yang valid.", "Webhook URL must use a valid https:// scheme."),
      );
      return;
    }
    if (!isValidOptionalHttpsUrl(metricsPullUrl)) {
      setFormError(
        t("Metrics Pull URL harus memakai skema https:// yang valid.", "Metrics Pull URL must use a valid https:// scheme."),
      );
      return;
    }

    const patch: WorkspaceIntegrationPatch = {};
    const prevWebhookUrl = query.data?.webhookUrl ?? "";
    const prevMetricsUrl = query.data?.metricsPullUrl ?? "";
    const nextWebhookUrl = webhookUrl.trim();
    const nextMetricsUrl = metricsPullUrl.trim();

    if (nextWebhookUrl !== prevWebhookUrl) {
      patch.webhookUrl = nextWebhookUrl ? nextWebhookUrl : null;
    }
    if (nextMetricsUrl !== prevMetricsUrl) {
      patch.metricsPullUrl = nextMetricsUrl ? nextMetricsUrl : null;
    }
    if (clearWebhookSecret) {
      patch.webhookSecret = null;
    } else if (webhookSecretInput.trim()) {
      patch.webhookSecret = webhookSecretInput.trim();
    }
    if (clearMetricsToken) {
      patch.metricsPullToken = null;
    } else if (metricsTokenInput.trim()) {
      patch.metricsPullToken = metricsTokenInput.trim();
    }

    if (Object.keys(patch).length === 0) {
      setSaveNotice(t("Tidak ada perubahan untuk disimpan.", "No changes to save."));
      return;
    }

    try {
      await mutation.mutateAsync(patch);
      setUrlsDirty(false);
      setWebhookSecretInput("");
      setMetricsTokenInput("");
      setClearWebhookSecret(false);
      setClearMetricsToken(false);
      setSaveNotice(t("Integrasi workspace berhasil disimpan.", "Workspace integration saved."));
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : t("Gagal menyimpan integrasi.", "Failed to save integration."),
      );
    } finally {
      mutation.reset();
    }
  };

  if (query.isLoading) {
    return <Skeleton className="h-48 w-full" />;
  }

  if (query.isError) {
    return (
      <ErrorState
        message={t("Gagal memuat konfigurasi integrasi workspace.", "Failed to load workspace integration settings.")}
        onRetry={() => void query.refetch()}
        retryLabel={t("Coba lagi", "Retry")}
      />
    );
  }

  const integration = query.data;
  const hasWebhookSecret = Boolean(integration?.hasWebhookSecret);
  const hasMetricsToken = Boolean(integration?.hasMetricsToken);

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void handleSave(e)} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Webhook size={15} className="text-primary" aria-hidden="true" />
            <h2 className="text-sm font-bold text-text">
              {t("Integrasi Workspace", "Workspace Integration")}
            </h2>
          </div>
          <Badge tone={integration ? "success" : "neutral"}>
            {integration ? t("Terkonfigurasi", "Configured") : t("Belum Diatur", "Unconfigured")}
          </Badge>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Input
            id="integ-webhook-url"
            label="Webhook URL (HTTPS)"
            type="url"
            value={webhookUrl}
            onChange={(e) => {
              setUrlsDirty(true);
              setWebhookUrl(e.target.value);
            }}
            placeholder="https://example.com/webhooks/reelcraft"
          />
          <Input
            id="integ-metrics-url"
            label="Metrics Pull URL (HTTPS)"
            type="url"
            value={metricsPullUrl}
            onChange={(e) => {
              setUrlsDirty(true);
              setMetricsPullUrl(e.target.value);
            }}
            placeholder="https://example.com/api/creative-metrics"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-2 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                <KeyRound size={12} aria-hidden="true" />
                <span>Webhook Secret</span>
              </span>
              <Badge tone={clearWebhookSecret ? "danger" : hasWebhookSecret ? "success" : "neutral"}>
                {clearWebhookSecret
                  ? t("Akan Dihapus", "Pending Clear")
                  : hasWebhookSecret
                    ? t("Tersimpan", "Configured")
                    : t("Belum Diatur", "Not set")}
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="password"
                autoComplete="new-password"
                value={webhookSecretInput}
                disabled={clearWebhookSecret}
                onChange={(e) => {
                  setWebhookSecretInput(e.target.value);
                  setClearWebhookSecret(false);
                }}
                placeholder={t("Masukkan secret baru untuk rotasi", "Enter new secret to rotate")}
                aria-label={t("Secret webhook baru", "New webhook secret")}
                className="h-8 min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text placeholder:text-muted/70 disabled:opacity-50"
              />
              {hasWebhookSecret ? (
                <Button
                  variant={clearWebhookSecret ? "default" : "danger"}
                  size="sm"
                  onClick={() => {
                    setClearWebhookSecret((prev) => !prev);
                    setWebhookSecretInput("");
                  }}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  <span>{clearWebhookSecret ? t("Batal", "Undo") : t("Hapus", "Clear")}</span>
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-2 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                <KeyRound size={12} aria-hidden="true" />
                <span>Metrics Pull Token</span>
              </span>
              <Badge tone={clearMetricsToken ? "danger" : hasMetricsToken ? "success" : "neutral"}>
                {clearMetricsToken
                  ? t("Akan Dihapus", "Pending Clear")
                  : hasMetricsToken
                    ? t("Tersimpan", "Configured")
                    : t("Belum Diatur", "Not set")}
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="password"
                autoComplete="new-password"
                value={metricsTokenInput}
                disabled={clearMetricsToken}
                onChange={(e) => {
                  setMetricsTokenInput(e.target.value);
                  setClearMetricsToken(false);
                }}
                placeholder={t("Masukkan token baru untuk rotasi", "Enter new token to rotate")}
                aria-label={t("Token metrics pull baru", "New metrics pull token")}
                className="h-8 min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text placeholder:text-muted/70 disabled:opacity-50"
              />
              {hasMetricsToken ? (
                <Button
                  variant={clearMetricsToken ? "default" : "danger"}
                  size="sm"
                  onClick={() => {
                    setClearMetricsToken((prev) => !prev);
                    setMetricsTokenInput("");
                  }}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  <span>{clearMetricsToken ? t("Batal", "Undo") : t("Hapus", "Clear")}</span>
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        {formError ? (
          <p role="alert" className="text-xs font-medium text-danger">
            {formError}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className="text-[11px] text-muted tabular-nums">
            {saveNotice ??
              (integration?.updatedAt
                ? `${t("Diperbarui", "Updated")}: ${integration.updatedAt.slice(0, 16).replace("T", " ")} UTC`
                : t("Secret dienkripsi write-only di server.", "Secrets are encrypted write-only on the server."))}
          </span>
          <Button type="submit" variant="primary" size="md" disabled={mutation.isPending}>
            <Save size={13} aria-hidden="true" />
            <span>
              {mutation.isPending ? t("Menyimpan...", "Saving...") : t("Simpan Integrasi", "Save Integration")}
            </span>
          </Button>
        </div>
      </form>
    </Card>
  );
};
