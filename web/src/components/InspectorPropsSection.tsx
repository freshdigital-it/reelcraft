import React from "react";
import { Trash2 } from "lucide-react";
import type { Keyframe, OverlayLayer, SceneSpec } from "../../../src/types";
import { pickStudioText, type StudioUiLang } from "../host-context";
import { BezierEditor } from "./BezierEditor";

interface InspectorPropsSectionProps {
  lang: StudioUiLang;
  selectedScene: SceneSpec | null;
  selectedOverlay: OverlayLayer | null;
  onUpdateScene: (scene: SceneSpec) => void;
  onDeleteScene: (id: string) => void;
  onUpdateOverlay: (overlay: OverlayLayer) => void;
  onDeleteOverlay: (id: string) => void;
}

export const InspectorPropsSection: React.FC<InspectorPropsSectionProps> = ({
  lang,
  selectedScene,
  selectedOverlay,
  onUpdateScene,
  onDeleteScene,
  onUpdateOverlay,
  onDeleteOverlay,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  const activeBezier: [number, number, number, number] =
    selectedOverlay?.keyframes?.[1]?.bezier ??
    selectedScene?.keyframes?.[1]?.bezier ??
    [0.25, 0.1, 0.25, 1];

  const updateBezier = (bezier: [number, number, number, number]) => {
    const buildKfs = (existing?: Keyframe[]): Keyframe[] => {
      const k0: Keyframe = existing?.[0] ?? {
        atProgress: 0,
        x: 0,
        y: 24,
        scale: 0.94,
        rotation: 0,
        opacity: 0,
        easing: "ease-in-out",
      };
      const k1: Keyframe = existing?.[1] ?? {
        atProgress: 1,
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        opacity: 1,
        easing: "ease-in-out",
      };
      return [k0, { ...k1, bezier }];
    };

    if (selectedOverlay) {
      onUpdateOverlay({ ...selectedOverlay, keyframes: buildKfs(selectedOverlay.keyframes) });
    } else if (selectedScene) {
      onUpdateScene({ ...selectedScene, keyframes: buildKfs(selectedScene.keyframes) });
    }
  };

  return (
    <>
      {selectedScene ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontWeight: 700 }}>Scene: {selectedScene.id}</span>
            <button
              type="button"
              className="btn btn-danger"
              style={{ height: 26 }}
              aria-label={`Hapus scene ${selectedScene.id}`}
              onClick={() => onDeleteScene(selectedScene.id)}
            >
              <Trash2 size={12} aria-hidden="true" />
            </button>
          </div>
          <div className="row-2">
            <div>
              <label className="field-label">{t("Tipe Scene", "Scene Type")}</label>
              <select
                className="select"
                value={selectedScene.type}
                onChange={(e) =>
                  onUpdateScene({ ...selectedScene, type: e.target.value as SceneSpec["type"] })
                }
              >
                <option value="footage">Footage</option>
                <option value="motion-card">Motion Card</option>
                <option value="kinetic-text">Kinetic Text</option>
                <option value="image-pan">Image Pan</option>
                <option value="split-screen">Split Screen</option>
                <option value="before-after">Before / After</option>
                <option value="blender-3d">Blender 3D</option>
              </select>
            </div>
            <div>
              <label className="field-label">{t("Durasi (detik)", "Duration (sec)")}</label>
              <input
                type="number"
                step="0.1"
                min="0.5"
                className="input tabular"
                value={selectedScene.durationSec}
                onChange={(e) =>
                  onUpdateScene({ ...selectedScene, durationSec: Math.max(0.5, Number(e.target.value)) })
                }
              />
            </div>
          </div>
          <div className="row-2">
            <div>
              <label className="field-label">{t("Transisi", "Transition")}</label>
              <select
                className="select"
                value={selectedScene.transition}
                onChange={(e) =>
                  onUpdateScene({
                    ...selectedScene,
                    transition: e.target.value as SceneSpec["transition"],
                  })
                }
              >
                <option value="fade">Fade</option>
                <option value="slide-left">Slide Left</option>
                <option value="zoom">Zoom</option>
                <option value="none">None</option>
              </select>
            </div>
            <div>
              <label className="field-label">Badge</label>
              <input
                className="input"
                value={selectedScene.badge ?? ""}
                onChange={(e) => onUpdateScene({ ...selectedScene, badge: e.target.value || undefined })}
              />
            </div>
          </div>
          <div>
            <label className="field-label">Headline</label>
            <input
              className="input"
              value={selectedScene.headline ?? ""}
              onChange={(e) => onUpdateScene({ ...selectedScene, headline: e.target.value || undefined })}
            />
          </div>
          <div>
            <label className="field-label">Body</label>
            <textarea
              className="textarea"
              value={selectedScene.body ?? ""}
              onChange={(e) => onUpdateScene({ ...selectedScene, body: e.target.value || undefined })}
            />
          </div>
          <div>
            <label className="field-label">Keyframe Easing Curve</label>
            <BezierEditor value={activeBezier} onChange={updateBezier} />
          </div>
        </div>
      ) : null}

      {selectedOverlay ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontWeight: 700 }}>Overlay: {selectedOverlay.kind}</span>
            <button
              type="button"
              className="btn btn-danger"
              style={{ height: 26 }}
              aria-label={`Hapus overlay ${selectedOverlay.id}`}
              onClick={() => onDeleteOverlay(selectedOverlay.id)}
            >
              <Trash2 size={12} aria-hidden="true" />
            </button>
          </div>
          <div className="row-2">
            <div>
              <label className="field-label">Start (s)</label>
              <input
                type="number"
                step="0.1"
                className="input tabular"
                value={selectedOverlay.startSec}
                onChange={(e) =>
                  onUpdateOverlay({ ...selectedOverlay, startSec: Math.max(0, Number(e.target.value)) })
                }
              />
            </div>
            <div>
              <label className="field-label">Durasi (s)</label>
              <input
                type="number"
                step="0.1"
                className="input tabular"
                value={selectedOverlay.durationSec}
                onChange={(e) =>
                  onUpdateOverlay({ ...selectedOverlay, durationSec: Math.max(0.5, Number(e.target.value)) })
                }
              />
            </div>
          </div>
          <div className="row-2">
            <div>
              <label className="field-label">Posisi X</label>
              <input
                type="number"
                className="input tabular"
                value={selectedOverlay.x}
                onChange={(e) => onUpdateOverlay({ ...selectedOverlay, x: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className="field-label">Posisi Y</label>
              <input
                type="number"
                className="input tabular"
                value={selectedOverlay.y}
                onChange={(e) => onUpdateOverlay({ ...selectedOverlay, y: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="row-2">
            <div>
              <label className="field-label">Scale</label>
              <input
                type="number"
                step="0.05"
                min="0.2"
                className="input tabular"
                value={selectedOverlay.scale}
                onChange={(e) =>
                  onUpdateOverlay({ ...selectedOverlay, scale: Math.max(0.2, Number(e.target.value)) })
                }
              />
            </div>
            <div>
              <label className="field-label">Rotasi (deg)</label>
              <input
                type="number"
                className="input tabular"
                value={selectedOverlay.rotation}
                onChange={(e) => onUpdateOverlay({ ...selectedOverlay, rotation: Number(e.target.value) })}
              />
            </div>
          </div>
          <div>
            <label className="field-label">Judul Overlay</label>
            <input
              className="input"
              value={selectedOverlay.title ?? ""}
              onChange={(e) => onUpdateOverlay({ ...selectedOverlay, title: e.target.value || undefined })}
            />
          </div>
          <div>
            <label className="field-label">Keyframe Easing Curve</label>
            <BezierEditor value={activeBezier} onChange={updateBezier} />
          </div>
        </div>
      ) : null}

      {!selectedScene && !selectedOverlay ? (
        <div style={{ color: "var(--muted)", fontSize: 12 }}>
          {t(
            "Pilih Scene atau Overlay di Timeline untuk mengedit properti dan keyframe.",
            "Select a Scene or Overlay on the Timeline to edit properties and keyframes.",
          )}
        </div>
      ) : null}
    </>
  );
};
