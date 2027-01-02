import React from "react";
import { useParams } from "react-router";
import { InsightsView } from "../../components/InsightsView";
import type { StudioUiLang } from "../../host-context";
import { useEditorStore } from "../../stores/editor-store";
import type { StudioCapabilities } from "../../types";

export interface InsightsPageProps {
  lang: StudioUiLang;
  capabilities: StudioCapabilities;
  isSuperAdmin: boolean;
}

export const InsightsPage: React.FC<InsightsPageProps> = ({
  lang,
  capabilities,
  isSuperAdmin,
}) => {
  const { clientSlug = "" } = useParams<{ clientSlug: string }>();
  const pushNotice = useEditorStore((s) => s.pushNotice);

  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 py-4 md:px-6 md:py-5">
      <InsightsView
        lang={lang}
        clientSlug={clientSlug}
        isSuperAdmin={isSuperAdmin}
        capabilities={capabilities}
        onNotify={(msg, tone) => pushNotice(msg, tone)}
      />
    </div>
  );
};
