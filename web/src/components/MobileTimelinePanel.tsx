import React from "react";
import { ArrowDown, ArrowUp, Layers, Plus, Sliders } from "lucide-react";
import type { OverlayLayer, SceneSpec } from "../../../src/types";
import { pickStudioText, type StudioUiLang } from "../host-context";

export interface MobileTimelinePanelProps {
  lang: StudioUiLang;
  scenes: SceneSpec[];
  overlays: OverlayLayer[];
  outroDurationSec: number;
  fps: number;
  currentFrame: number;
  selectedSceneId: string | null;
  selectedOverlayId: string | null;
  onSelectScene: (id: string) => void;
  onSelectOverlay: (id: string) => void;
  onSeekFrame: (frame: number) => void;
  onReorderScenes: (fromIdx: number, toIdx: number) => void;
  onResizeScene: (id: string, durationSec: number) => void;
  onAddQuickScene: () => void;
  onEditInInspector: () => void;
}

export const MobileTimelinePanel: React.FC<MobileTimelinePanelProps> = ({
  lang,
  scenes,
  overlays,
  outroDurationSec,
  fps,
  currentFrame,
  selectedSceneId,
  selectedOverlayId,
  onSelectScene,
  onSelectOverlay,
  onSeekFrame,
  onReorderScenes,
  onResizeScene,
  onAddQuickScene,
  onEditInInspector,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const scenesSec = scenes.reduce((acc, sc) => acc + sc.durationSec, 0);
  const totalSec = Math.max(1, scenesSec + outroDurationSec);
  const totalFrames = Math.max(1, Math.round(totalSec * fps));
  const currentSec = currentFrame / fps;

  let runningStartSec = 0;

  return (
    <section className="mobile-timeline-panel" aria-label="Timeline">
      <div className="mobile-scrubber-box">
        <div className="mobile-scrubber-head">
          <span className="tabular" style={{ fontWeight: 700 }}>
            {currentSec.toFixed(2)}s / {totalSec.toFixed(1)}s
          </span>
          <button
            type="button"
            className="btn btn-primary mobile-touch-btn"
            onClick={onAddQuickScene}
          >
            <Plus size={14} aria-hidden="true" /> {t("Tambah Scene", "Add Scene")}
          </button>
        </div>
        <input
          type="range"
          className="mobile-scrubber"
          min={0}
          max={totalFrames}
          value={Math.min(totalFrames, currentFrame)}
          aria-label={t("Geser waktu video", "Scrub playhead")}
          onChange={(e) => onSeekFrame(Number(e.target.value))}
        />
      </div>

      <div className="mobile-scene-list">
        {scenes.map((sc, idx) => {
          const startSec = runningStartSec;
          runningStartSec += sc.durationSec;
          const isSelected = selectedSceneId === sc.id;
          return (
            <div
              key={sc.id}
              className={`mobile-scene-card ${isSelected ? "selected" : ""}`}
            >
              <button
                type="button"
                className="mobile-scene-select"
                onClick={() => {
                  onSelectScene(sc.id);
                  onSeekFrame(Math.round(startSec * fps));
                }}
              >
                <span className="pill tabular">#{idx + 1}</span>
                <span className="mobile-scene-title">
                  {sc.headline || sc.type}
                </span>
                <span className="pill tabular">{sc.durationSec.toFixed(1)}s</span>
              </button>

              <div className="mobile-scene-actions">
                <button
                  type="button"
                  className="btn mobile-step-btn"
                  disabled={idx === 0}
                  aria-label={t(`Naikkan scene ${idx + 1}`, `Move scene ${idx + 1} up`)}
                  onClick={() => onReorderScenes(idx, idx - 1)}
                >
                  <ArrowUp size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn mobile-step-btn"
                  disabled={idx === scenes.length - 1}
                  aria-label={t(`Turunkan scene ${idx + 1}`, `Move scene ${idx + 1} down`)}
                  onClick={() => onReorderScenes(idx, idx + 1)}
                >
                  <ArrowDown size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn mobile-step-btn tabular"
                  aria-label={t("Kurangi durasi 0.5 detik", "Decrease duration 0.5s")}
                  onClick={() =>
                    onResizeScene(sc.id, Math.max(0.8, Number((sc.durationSec - 0.5).toFixed(1))))
                  }
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  className="btn mobile-step-btn tabular"
                  aria-label={t("Tambah durasi 0.5 detik", "Increase duration 0.5s")}
                  onClick={() =>
                    onResizeScene(sc.id, Number((sc.durationSec + 0.5).toFixed(1)))
                  }
                >
                  +0.5s
                </button>
                <button
                  type="button"
                  className="btn mobile-step-btn"
                  onClick={() => {
                    onSelectScene(sc.id);
                    onEditInInspector();
                  }}
                >
                  <Sliders size={13} aria-hidden="true" /> {t("Edit", "Edit")}
                </button>
              </div>
            </div>
          );
        })}

        <div className="mobile-scene-card is-outro">
          <div className="mobile-scene-select">
            <span className="pill">Outro</span>
            <span className="mobile-scene-title">
              {t("Visual Penutup Brand", "Brand Outro Frame")}
            </span>
            <span className="pill tabular">{outroDurationSec.toFixed(1)}s</span>
          </div>
        </div>
      </div>

      {overlays.length > 0 ? (
        <div className="mobile-overlay-section">
          <div className="field-label">{t("Layer Overlay", "Overlay Layers")}</div>
          <div className="chip-row">
            {overlays.map((ov) => (
              <button
                key={ov.id}
                type="button"
                className={`chip mobile-overlay-chip ${selectedOverlayId === ov.id ? "active" : ""}`}
                onClick={() => {
                  onSelectOverlay(ov.id);
                  onSeekFrame(Math.round(ov.startSec * fps));
                  onEditInInspector();
                }}
              >
                <Layers size={12} aria-hidden="true" /> {ov.title || ov.kind} ({ov.startSec}s)
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
};
