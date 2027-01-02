import React, { useEffect, useRef, useState } from "react";
import { Player, type PlayerRef } from "@remotion/player";
import { FileVideo, Grid, Move, Pause, Play } from "lucide-react";
import { SceneComposer } from "../../../src/remotion/compositions/SceneComposer";
import type { OverlayLayer } from "../../../src/types";
import type { JobDetail } from "../types";

interface InteractiveStageProps {
  job: JobDetail;
  currentFrame: number;
  onFrameChange: (frame: number) => void;
  selectedOverlay: OverlayLayer | null;
  onMoveOverlay: (id: string, x: number, y: number) => void;
}

export const InteractiveStage: React.FC<InteractiveStageProps> = ({
  job,
  currentFrame,
  onFrameChange,
  selectedOverlay,
  onMoveOverlay,
}) => {
  const playerRef = useRef<PlayerRef | null>(null);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const frameBoxRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<"live" | "mp4" | "sheet">("live");
  const [playing, setPlaying] = useState(false);
  const [draggingCanvas, setDraggingCanvas] = useState(false);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 280, h: 498 });

  useEffect(() => {
    const el = stageWrapRef.current;
    if (!el) return;
    const update = () => {
      const pad = el.clientHeight < 300 ? 12 : 24;
      const availH = Math.max(136, el.clientHeight - pad);
      const availW = Math.max(110, el.clientWidth - pad);
      const h = Math.min(availH, availW * (16 / 9));
      const w = h * (9 / 16);
      setBoxSize({ w: Math.floor(w), h: Math.floor(h) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fps = job.spec.fps || 30;
  const scenesSec = job.scenes.reduce((acc, s) => acc + s.durationSec, 0);
  const totalFrames = Math.max(1, Math.round((scenesSec + job.spec.outro.durationSec) * fps));

  useEffect(() => {
    const p = playerRef.current;
    if (!p) return;
    const onFrame = (e: { detail: { frame: number } }) => onFrameChange(e.detail.frame);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    p.addEventListener("frameupdate", onFrame as never);
    p.addEventListener("play", onPlay as never);
    p.addEventListener("pause", onPause as never);
    return () => {
      p.removeEventListener("frameupdate", onFrame as never);
      p.removeEventListener("play", onPlay as never);
      p.removeEventListener("pause", onPause as never);
    };
  }, [onFrameChange, viewMode]);

  useEffect(() => {
    const p = playerRef.current;
    if (!p || playing) return;
    if (Math.abs(p.getCurrentFrame() - currentFrame) > 1) {
      p.seekTo(currentFrame);
    }
  }, [currentFrame, playing]);

  const togglePlay = () => {
    const p = playerRef.current;
    if (!p) return;
    if (playing) p.pause();
    else p.play();
  };

  const handleStageDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingCanvas || !selectedOverlay || !frameBoxRef.current) return;
    const rect = frameBoxRef.current.getBoundingClientRect();
    const scaleX = 1080 / rect.width;
    const scaleY = 1920 / rect.height;
    const nx = Math.round((e.clientX - rect.left) * scaleX - 240);
    const ny = Math.round((e.clientY - rect.top) * scaleY - 520);
    onMoveOverlay(selectedOverlay.id, nx, ny);
  };

  return (
    <main className="stage-wrap">
      <div className="stage-toolbar">
        <div className="stage-mode-group">
          <button
            type="button"
            className={`btn stage-mode-btn ${viewMode === "live" ? "btn-primary" : ""}`}
            onClick={() => setViewMode("live")}
          >
            <Play size={13} aria-hidden="true" /> <span className="stage-btn-lbl">Canvas</span>
          </button>
          <button
            type="button"
            className={`btn stage-mode-btn ${viewMode === "mp4" ? "btn-primary" : ""}`}
            disabled={!job.mp4Url}
            onClick={() => setViewMode("mp4")}
          >
            <FileVideo size={13} aria-hidden="true" /> <span className="stage-btn-lbl">MP4</span>
          </button>
          <button
            type="button"
            className={`btn stage-mode-btn ${viewMode === "sheet" ? "btn-primary" : ""}`}
            disabled={!job.contactSheetUrl}
            onClick={() => setViewMode("sheet")}
          >
            <Grid size={13} aria-hidden="true" /> <span className="stage-btn-lbl">Sheet</span>
          </button>
        </div>

        {viewMode === "live" ? (
          <div className="stage-play-group">
            <button type="button" className="btn stage-play-btn" onClick={togglePlay} aria-label="Play or Pause">
              {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
            </button>
            <span className="pill tabular">
              {(currentFrame / fps).toFixed(2)}s / {(totalFrames / fps).toFixed(2)}s
            </span>
          </div>
        ) : null}
      </div>

      <div ref={stageWrapRef} className="stage-well">
        {viewMode === "live" ? (
          <div
            ref={frameBoxRef}
            className="player-frame"
            style={{ width: boxSize.w, height: boxSize.h }}
            onPointerMove={handleStageDrag}
            onPointerUp={() => setDraggingCanvas(false)}
            onPointerLeave={() => setDraggingCanvas(false)}
          >
            <Player
              ref={playerRef}
              component={SceneComposer as unknown as React.FC<Record<string, unknown>>}
              inputProps={{
                scenes: job.scenes,
                sceneMediaMap: job.sceneMediaMap,
                overlayMediaMap: job.overlayMediaMap,
                outroBgSrc: job.outroBgSrc,
                logoSrc: job.logoSrc,
                voAudioSrc: job.voAudioSrc,
                brand: job.brand,
                spec: job.spec,
                chunks: job.chunks,
              }}
              durationInFrames={totalFrames}
              fps={fps}
              compositionWidth={job.spec.width || 1080}
              compositionHeight={job.spec.height || 1920}
              style={{ width: boxSize.w, height: boxSize.h }}
              controls={false}
            />
            {selectedOverlay ? (
              <button
                type="button"
                title="Drag overlay X/Y on canvas"
                onPointerDown={() => setDraggingCanvas(true)}
                style={{
                  position: "absolute",
                  right: 10,
                  bottom: 10,
                  background: "rgba(37,99,235,0.92)",
                  color: "var(--on-solid)",
                  padding: "6px 10px",
                  borderRadius: 8,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: "grab",
                }}
              >
                <Move size={13} /> Drag Overlay ({selectedOverlay.x}, {selectedOverlay.y})
              </button>
            ) : null}
          </div>
        ) : null}

        {viewMode === "mp4" && job.mp4Url ? (
          <div className="player-frame" style={{ width: boxSize.w, height: boxSize.h }}>
            <video src={job.mp4Url} controls style={{ width: "100%", height: "100%", objectFit: "contain" }} />
          </div>
        ) : null}

        {viewMode === "sheet" && job.contactSheetUrl ? (
          <div
            style={{
              width: "100%",
              height: "100%",
              overflow: "auto",
              background: "var(--surface-media)",
              borderRadius: 10,
              padding: 12,
            }}
          >
            <img src={job.contactSheetUrl} alt="1 fps Contact Sheet" style={{ width: "100%", borderRadius: 8 }} />
          </div>
        ) : null}
      </div>
    </main>
  );
};
