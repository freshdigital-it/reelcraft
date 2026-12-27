import React, { useState } from "react";
import { GripVertical, ZoomIn } from "lucide-react";
import type { OverlayLayer, SceneSpec, SubtitleChunk } from "../../../src/types";

interface TimelineDockProps {
  scenes: SceneSpec[];
  overlays: OverlayLayer[];
  chunks: SubtitleChunk[];
  outroDurationSec: number;
  hasBgm: boolean;
  sfxCount: number;
  fps: number;
  currentFrame: number;
  selectedSceneId: string | null;
  selectedOverlayId: string | null;
  onSelectScene: (id: string) => void;
  onSelectOverlay: (id: string) => void;
  onSeekFrame: (frame: number) => void;
  onReorderScenes: (fromIdx: number, toIdx: number) => void;
  onResizeScene: (id: string, durationSec: number) => void;
  onMoveOverlayTime: (id: string, startSec: number, durationSec: number) => void;
}

export const TimelineDock: React.FC<TimelineDockProps> = ({
  scenes,
  overlays,
  chunks,
  outroDurationSec,
  hasBgm,
  sfxCount,
  fps,
  currentFrame,
  selectedSceneId,
  selectedOverlayId,
  onSelectScene,
  onSelectOverlay,
  onSeekFrame,
  onReorderScenes,
  onResizeScene,
  onMoveOverlayTime,
}) => {
  const [pxPerSec, setPxPerSec] = useState(44);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const scenesSec = scenes.reduce((acc, s) => acc + s.durationSec, 0);
  const totalSec = Math.max(4, scenesSec + outroDurationSec);
  const laneWidth = Math.max(700, totalSec * pxPerSec);
  const playheadX = (currentFrame / fps) * pxPerSec;

  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    const sec = x / pxPerSec;
    onSeekFrame(Math.round(sec * fps));
  };

  let sceneCursor = 0;

  return (
    <section className="timeline-dock">
      <div className="timeline-header">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontWeight: 700, fontSize: 12 }}>Timeline</span>
          <span className="pill tabular">{totalSec.toFixed(1)}s</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <ZoomIn size={13} color="var(--muted)" />
          <input
            type="range"
            min={24}
            max={96}
            value={pxPerSec}
            onChange={(e) => setPxPerSec(Number(e.target.value))}
            aria-label="Timeline zoom"
          />
        </div>
      </div>

      <div className="timeline-tracks">
        {/* Time Ruler */}
        <div className="track-row" style={{ height: 24, marginBottom: 4 }}>
          <div className="track-label tabular">{(currentFrame / fps).toFixed(2)}s</div>
            <div
              onClick={handleRulerClick}
              style={{
                width: laneWidth,
                height: 20,
                position: "relative",
                cursor: "pointer",
                borderBottom: "1px solid var(--border-strong)",
              }}
            >
              {Array.from({ length: Math.ceil(totalSec) + 1 }).map((_, sec) => (
                <span
                  key={sec}
                  className="tabular"
                  style={{
                    position: "absolute",
                    left: sec * pxPerSec,
                    fontSize: 10,
                    color: "var(--muted)",
                  }}
                >
                  {sec}s
                </span>
              ))}
              <div
                style={{
                  position: "absolute",
                  left: playheadX,
                  top: 0,
                  height: 156,
                  width: 2,
                  background: "var(--clip-playhead)",
                  zIndex: 20,
                  pointerEvents: "none",
                }}
              />
            </div>
        </div>

        {/* Track 1: Visual Scenes */}
        <div className="track-row">
          <div className="track-label">Scenes</div>
          <div className="track-lane" style={{ width: laneWidth }}>
            {scenes.map((sc, idx) => {
              const left = sceneCursor * pxPerSec;
              const width = Math.max(36, sc.durationSec * pxPerSec);
              sceneCursor += sc.durationSec;
              return (
                <div
                  key={sc.id}
                  draggable
                  onDragStart={() => setDragIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragIdx !== null && dragIdx !== idx) onReorderScenes(dragIdx, idx);
                    setDragIdx(null);
                  }}
                  onClick={() => onSelectScene(sc.id)}
                  className={`clip-block ${selectedSceneId === sc.id ? "selected" : ""}`}
                  style={{
                    left,
                    width: width - 2,
                    background:
                      sc.type === "motion-card" || sc.type === "kinetic-text"
                        ? "var(--clip-motion)"
                        : "var(--clip-footage)",
                  }}
                >
                  <span className="tabular-nums" style={{ display: "inline-flex", alignItems: "center", gap: 4, overflow: "hidden" }}>
                    <GripVertical size={11} />
                    {sc.headline || sc.type} ({sc.durationSec.toFixed(1)}s)
                  </span>
                  <div
                    className="trim-handle"
                    title="Resize duration"
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      const startX = e.clientX;
                      const origDur = sc.durationSec;
                      const onMove = (ev: MouseEvent) => {
                        const deltaSec = (ev.clientX - startX) / pxPerSec;
                        onResizeScene(sc.id, Math.max(0.8, Number((origDur + deltaSec).toFixed(1))));
                      };
                      const onUp = () => {
                        window.removeEventListener("mousemove", onMove);
                        window.removeEventListener("mouseup", onUp);
                      };
                      window.addEventListener("mousemove", onMove);
                      window.addEventListener("mouseup", onUp);
                    }}
                  />
                </div>
              );
            })}
            <div
              className="clip-block tabular-nums"
              style={{
                left: sceneCursor * pxPerSec,
                width: Math.max(36, outroDurationSec * pxPerSec - 2),
                background: "var(--clip-outro)",
                cursor: "default",
              }}
            >
              Outro ({outroDurationSec.toFixed(1)}s)
            </div>
          </div>
        </div>

        {/* Track 2: Motion Overlays */}
        <div className="track-row">
          <div className="track-label">Overlays</div>
          <div className="track-lane" style={{ width: laneWidth }}>
            {overlays.map((ov) => (
              <div
                key={ov.id}
                onClick={() => onSelectOverlay(ov.id)}
                className={`clip-block ${selectedOverlayId === ov.id ? "selected" : ""}`}
                style={{
                  left: ov.startSec * pxPerSec,
                  width: Math.max(36, ov.durationSec * pxPerSec),
                  background: "var(--clip-overlay)",
                }}
                onMouseDown={(e) => {
                  const startX = e.clientX;
                  const origStart = ov.startSec;
                  const onMove = (ev: MouseEvent) => {
                    const deltaSec = (ev.clientX - startX) / pxPerSec;
                    onMoveOverlayTime(ov.id, Math.max(0, Number((origStart + deltaSec).toFixed(2))), ov.durationSec);
                  };
                  const onUp = () => {
                    window.removeEventListener("mousemove", onMove);
                    window.removeEventListener("mouseup", onUp);
                  };
                  window.addEventListener("mousemove", onMove);
                  window.addEventListener("mouseup", onUp);
                }}
              >
                <span>{ov.title || ov.kind}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Track 3: Subtitles */}
        <div className="track-row">
          <div className="track-label">Subtitles</div>
          <div className="track-lane" style={{ width: laneWidth }}>
            {chunks.map((c, idx) => (
              <div
                key={idx}
                className="clip-block"
                style={{
                  left: c.startSec * pxPerSec,
                  width: Math.max(24, (c.endSec - c.startSec) * pxPerSec - 2),
                  background: "var(--clip-vo)",
                  cursor: "pointer",
                }}
                onClick={() => onSeekFrame(Math.round(c.startSec * fps))}
              >
                {c.text}
              </div>
            ))}
          </div>
        </div>

        {/* Track 4: Audio */}
        <div className="track-row">
          <div className="track-label">Audio Mix</div>
          <div className="track-lane" style={{ width: laneWidth }}>
            <div
              className="clip-block"
              style={{ left: 0, width: scenesSec * pxPerSec, background: "var(--clip-bgm)", cursor: "default" }}
            >
              VO + {hasBgm ? "BGM (Auto-Duck)" : "No BGM"} · {sfxCount} SFX
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
