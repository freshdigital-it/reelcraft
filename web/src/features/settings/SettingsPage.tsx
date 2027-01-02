import React from "react";
import { useParams, useSearchParams } from "react-router";
import { BookOpen, Palette } from "lucide-react";
import { Badge, cn } from "../../design-system/primitives";

const BlenderBrandMark: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#EA7600"
      d="M12.51 13.214c.046-.8.438-1.506 1.03-1.999a3.226 3.226 0 0 1 2.092-.73c.823 0 1.564.316 2.104.828.545.517.878 1.24.878 2.037 0 .805-.346 1.53-.902 2.038a3.133 3.133 0 0 1-2.14.812 3.11 3.11 0 0 1-2.104-.844 2.86 2.86 0 0 1-.958-2.142zm-6.494 1.652c.006.31.106.912.256 1.38.308.962.838 1.853 1.566 2.616.75.786 1.67 1.404 2.712 1.816 1.095.432 2.288.65 3.495.643 1.2-.007 2.382-.243 3.462-.69 1.028-.425 1.933-1.055 2.668-1.852a7.95 7.95 0 0 0 1.53-2.633 7.36 7.36 0 0 0 .25-2.765 7.45 7.45 0 0 0-.897-2.642 7.87 7.87 0 0 0-1.9-2.208l.003-.003-7.684-5.9a.94.94 0 0 0-.627-.194c-.265.008-.526.107-.717.274a.82.82 0 0 0-.25.605c.008.227.116.453.307.605l3.208 2.608-9.78.01a1.01 1.01 0 0 0-.707.29.93.93 0 0 0-.273.688c.002.26.106.512.292.694.186.183.44.287.707.287l4.96-.01-8.842 6.79a1.02 1.02 0 0 0-.378.674.98.98 0 0 0 .222.742c.172.212.426.342.7.359.276.017.552-.076.762-.258l4.832-3.956a7.3 7.3 0 0 0-.143 1.374zm12.927 1.622c-.925.942-2.204 1.466-3.543 1.45-1.337-.016-2.605-.569-3.51-1.532a4.69 4.69 0 0 1-1.158-2.067 4.42 4.42 0 0 1 .027-2.317 4.64 4.64 0 0 1 1.158-1.964c.905-.922 2.164-1.44 3.479-1.43 1.318.01 2.573.547 3.475 1.484a4.62 4.62 0 0 1 1.186 2.012 4.44 4.44 0 0 1-.005 2.337 4.67 4.67 0 0 1-1.109 2.027z"
    />
    <circle cx="15.56" cy="13.34" r="1.78" fill="#265787" />
  </svg>
);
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
      icon: <BlenderBrandMark />,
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
        <BrandSettingsTab clientSlug={clientSlug} lang={lang} capabilities={capabilities} />
      ) : null}
    </div>
  );
};
