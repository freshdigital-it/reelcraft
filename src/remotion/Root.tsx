import React from "react";
import { Composition } from "remotion";
import type { BrandKit, VideoSpec } from "../types";
import { ReelsBeforeAfter } from "./compositions/ReelsBeforeAfter";
import { ReelsListicle } from "./compositions/ReelsListicle";
import { ReelsShowcase, type ReelCompositionProps } from "./compositions/ReelsShowcase";
import { SceneComposer, type SceneComposerProps } from "./compositions/SceneComposer";

const defaultBrand: BrandKit = {
  slug: "demo-studio",
  name: "ReelCraft Demo Studio",
  locale: "id",
  primaryColor: "#0F172A",
  accentColor: "#2563EB",
  backgroundColor: "#111113",
  textColor: "#FFFFFF",
  fontFamily: "Inter, Arial, sans-serif",
  logoSrc: "",
  whatsappCtaLabel: "Contact via WhatsApp",
};

const defaultSpec: VideoSpec = {
  jobId: "preview",
  client: "demo-studio",
  template: "SceneComposer",
  fps: 30,
  width: 1080,
  height: 1920,
  overlays: [],
  hook: { text: "Preview Hook", durationSec: 2.5 },
  outro: {
    bgImage: "outro.jpg",
    cropAnchor: "center",
    safeZoom: 1,
    headline: "Preview Outro",
    durationSec: 3.5,
  },
  vo: { text: "Preview VO" },
  subtitle: { maxWordsPerChunk: 4, yOffset: 0 },
};

const defaultProps: ReelCompositionProps = {
  baseVideoSrc: "",
  outroBgSrc: "",
  logoSrc: "",
  brand: defaultBrand,
  spec: defaultSpec,
  chunks: [],
  baseDurSec: 10,
};

const defaultSceneProps: SceneComposerProps = {
  scenes: [
    {
      id: "scene-1",
      type: "kinetic-text",
      durationSec: 4,
      clipStartSec: 0,
      secondaryClipStartSec: 0,
      cropAnchor: "center",
      safeZoom: 1,
      calloutDurationSec: 2.2,
      headline: "Preview Scene",
      transition: "fade",
      panDirection: "in",
    },
  ],
  sceneMediaMap: {},
  overlayMediaMap: {},
  outroBgSrc: "",
  logoSrc: "",
  brand: defaultBrand,
  spec: defaultSpec,
  chunks: [],
};

const calculateMetadata = ({ props }: { props: ReelCompositionProps }) => {
  const fps = props.spec.fps || 30;
  const totalSec = props.baseDurSec + props.spec.outro.durationSec;
  return {
    durationInFrames: Math.max(1, Math.round(totalSec * fps)),
    fps,
    width: props.spec.width || 1080,
    height: props.spec.height || 1920,
  };
};

const calculateSceneMetadata = ({ props }: { props: SceneComposerProps }) => {
  const fps = props.spec.fps || 30;
  const scenesSec = props.scenes.reduce((acc, s) => acc + s.durationSec, 0);
  const totalSec = scenesSec + props.spec.outro.durationSec;
  return {
    durationInFrames: Math.max(1, Math.round(totalSec * fps)),
    fps,
    width: props.spec.width || 1080,
    height: props.spec.height || 1920,
  };
};

export const RemotionRoot: React.FC = () => (
  <>
    <Composition
      id="SceneComposer"
      component={SceneComposer as unknown as React.FC<Record<string, unknown>>}
      durationInFrames={225}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={defaultSceneProps as unknown as Record<string, unknown>}
      calculateMetadata={calculateSceneMetadata as never}
    />
    <Composition
      id="ReelsShowcase"
      component={ReelsShowcase as unknown as React.FC<Record<string, unknown>>}
      durationInFrames={405}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={defaultProps as unknown as Record<string, unknown>}
      calculateMetadata={calculateMetadata as never}
    />
    <Composition
      id="ReelsBeforeAfter"
      component={ReelsBeforeAfter as unknown as React.FC<Record<string, unknown>>}
      durationInFrames={405}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={defaultProps as unknown as Record<string, unknown>}
      calculateMetadata={calculateMetadata as never}
    />
    <Composition
      id="ReelsListicle"
      component={ReelsListicle as unknown as React.FC<Record<string, unknown>>}
      durationInFrames={405}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={defaultProps as unknown as Record<string, unknown>}
      calculateMetadata={calculateMetadata as never}
    />
  </>
);
