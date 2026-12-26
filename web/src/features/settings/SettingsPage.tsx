import React from "react";
import { useParams, useSearchParams } from "react-router";
import { BookOpen, Box, Palette } from "lucide-react";
import { Badge, cn } from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import type { StudioCapabilities } from "../../types";
import { BlenderPresetsSettingsTab } from "./BlenderPresetsSettingsTab";
import { BrandSettingsTab } from "./BrandSettingsTab";
import { LexiconSettingsTab } from "./LexiconSettingsTab";

export interface SettingsPageProps {
  lang: StudioUiLang;
  capabilities: StudioCapabilities;
}

type SettingsTab = "lexicon" | "presets" | "brand";

export const SettingsPage: React.FC<SettingsPageProps> = ({ lang, capabilities }) => {
  const { clientSlug = "" } = useParams<{ clientSlug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  const rawTab = searchParams.get("tab");
  const activeTab: SettingsTab =
    rawTab === "presets" || rawTab === "brand" ? rawTab : "lexicon";

  const setActiveTab = (tab: SettingsTab) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    setSearchParams(next, { replace: true });
  };

  const canEdit = capabilities.canUseReelcraftStudio;

  const tabs: Array<{ key: SettingsTab; label: string; icon: React.ReactNode }> = [
    {
      key: "lexicon",
      label: t("Pronunciation Lexicon", "Pronunciation Lexicon"),
      icon: <BookOpen size={14} aria-hidden="true" />,
    },
    {
      key: "presets",
      label: t("Blender Presets", "Blender Presets"),
      icon: <Box size={14} aria-hidden="true" />,
    },
    {
      key: "brand",
      label: t("Brand Kit", "Brand Kit"),
      icon: <Palette size={14} aria-hidden="true" />,
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 py-4 md:px-6 md:py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-bold tracking-tight text-text">Settings</h1>
        <Badge tone="neutral">{clientSlug || "-"}</Badge>
      </div>

      <div
        className="flex flex-wrap items-center gap-1 border-b border-border"
        role="tablist"
        aria-label={t("Tab pengaturan workspace", "Workspace settings tabs")}
      >
        {tabs.map((tab) => {
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.key)}
              className={cn(
                "inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition-colors cursor-pointer",
                isActive
                  ? "border-primary text-text"
                  : "border-transparent text-muted hover:text-text",
              )}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeTab === "lexicon" ? (
        <LexiconSettingsTab clientSlug={clientSlug} lang={lang} canEdit={canEdit} />
      ) : null}

      {activeTab === "presets" ? (
        <BlenderPresetsSettingsTab clientSlug={clientSlug} lang={lang} canEdit={canEdit} />
      ) : null}

      {activeTab === "brand" ? (
        <BrandSettingsTab clientSlug={clientSlug} lang={lang} />
      ) : null}
    </div>
  );
};
