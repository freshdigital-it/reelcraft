import React, { useMemo } from "react";
import { CheckCircle2 } from "lucide-react";
import { Badge, Card, ErrorState, Skeleton } from "../../design-system/primitives";
import { pickStudioText, readStudioHostContext, type StudioUiLang } from "../../host-context";
import { useClientsQuery } from "../../queries/studio-queries";

export interface BrandSettingsTabProps {
  clientSlug: string;
  lang: StudioUiLang;
}

export const BrandSettingsTab: React.FC<BrandSettingsTabProps> = ({
  clientSlug,
  lang,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const clientsQuery = useClientsQuery(true);
  const hostCtx = useMemo(() => readStudioHostContext(), []);
  const hasHostTokenStyle = useMemo(() => {
    if (typeof document === "undefined") return false;
    return Boolean(document.getElementById("studio-host-tokens"));
  }, []);
  const workspaceMeta = useMemo(
    () => (clientsQuery.data ?? []).find((c) => c.slug === clientSlug) ?? null,
    [clientsQuery.data, clientSlug],
  );

  return (
    <div className="flex flex-col gap-4" role="tabpanel">
      {clientsQuery.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : clientsQuery.isError ? (
        <ErrorState
          message={t("Gagal memuat metadata workspace.", "Failed to load workspace metadata.")}
          onRetry={() => void clientsQuery.refetch()}
          retryLabel={t("Coba lagi", "Retry")}
        />
      ) : (
        <Card className="p-5">
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <h2 className="text-sm font-bold text-text">
                {t("Ringkasan Brand Kit", "Brand Kit Summary")}
              </h2>
              <Badge tone={hasHostTokenStyle || hostCtx.isHosted ? "success" : "neutral"}>
                <CheckCircle2 size={11} aria-hidden="true" />
                <span>
                  {hasHostTokenStyle
                    ? t("Host Tokens Tersinkron", "Host Tokens Synced")
                    : hostCtx.isHosted
                      ? t("Hosted Mode", "Hosted Mode")
                      : t("Standalone Tokens", "Standalone Tokens")}
                </span>
              </Badge>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  {t("Nama Workspace", "Workspace Name")}
                </span>
                <span className="text-sm font-bold text-text">
                  {workspaceMeta?.name || hostCtx.workspaceName || clientSlug || "-"}
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  {t("Workspace Slug", "Workspace Slug")}
                </span>
                <span className="text-sm font-semibold text-text tabular-nums">
                  {clientSlug || "-"}
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  {t("Sinkronisasi Tema Host", "Host Theme Sync")}
                </span>
                <span className="text-sm font-medium text-text">
                  {hasHostTokenStyle
                    ? t("Aktif (#studio-host-tokens)", "Active (#studio-host-tokens)")
                    : t("Menggunakan default ReelCraft", "Using ReelCraft defaults")}
                </span>
              </div>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
};
