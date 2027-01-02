import React from "react";
import { AbsoluteFill, Audio, Sequence, useVideoConfig } from "remotion";
import type { BrandKit, SceneSpec, SubtitleChunk, VideoSpec } from "../../types";
import { DynamicSubtitle } from "../components/DynamicSubtitle";
import { HookCard } from "../components/HookCard";
import { LogoBadge } from "../components/LogoBadge";
import { resolveMediaSrc } from "../components/mediaSrc";
import { OutroCard } from "../components/OutroCard";
import { OverlayLayerBlock } from "../components/OverlayLayerBlock";
import { SceneBlock } from "../components/SceneBlock";

export interface SceneComposerProps {
  scenes: SceneSpec[];
  sceneMediaMap: Record<string, { primary?: string; secondary?: string }>;
  overlayMediaMap: Record<string, string>;
  outroBgSrc: string;
  logoSrc: string;
  voAudioSrc?: string;
  brand: BrandKit;
  spec: VideoSpec;
  chunks: SubtitleChunk[];
}

export const SceneComposer: React.FC<SceneComposerProps> = ({
  scenes,
  sceneMediaMap,
  overlayMediaMap,
  outroBgSrc,
  logoSrc,
  voAudioSrc,
  brand,
  spec,
  chunks,
}) => {
  const { fps } = useVideoConfig();

  let cursorFrames = 0;
  const scheduledScenes = scenes.map((sc) => {
    const from = cursorFrames;
    const durFrames = Math.max(1, Math.round(sc.durationSec * fps));
    cursorFrames += durFrames;
    return { scene: sc, from, durFrames };
  });

  const baseDurSec = cursorFrames / fps;
  const outroFrames = Math.max(1, Math.round(spec.outro.durationSec * fps));
  const hasOpeningHook = Boolean(spec.hook.text && spec.hook.text.trim().length > 0);
  const hookEndFrame = hasOpeningHook ? Math.round(spec.hook.durationSec * fps) : 0;

  return (
    <AbsoluteFill style={{ backgroundColor: brand.backgroundColor }}>
      {voAudioSrc ? <Audio src={resolveMediaSrc(voAudioSrc)} /> : null}

      {scheduledScenes.map(({ scene, from, durFrames }, idx) => (
        <Sequence key={scene.id} from={from} durationInFrames={durFrames}>
          <SceneBlock
            scene={scene}
            resolvedMedia={sceneMediaMap[scene.id]?.primary}
            resolvedSecondary={sceneMediaMap[scene.id]?.secondary}
            brand={brand}
            isFirstScene={idx === 0}
            hasOpeningHook={hasOpeningHook}
            sceneStartFrame={from}
            hookEndFrame={hookEndFrame}
          />
        </Sequence>
      ))}

      <Sequence from={0} durationInFrames={cursorFrames}>
        <LogoBadge logoSrc={logoSrc} />
        {hasOpeningHook ? (
          <HookCard
            text={spec.hook.text}
            durationSec={spec.hook.durationSec}
            accentColor={brand.accentColor}
            fontFamily={brand.fontFamily}
          />
        ) : null}
      </Sequence>

      {(spec.overlays ?? []).map((layer) => {
        const from = Math.max(0, Math.round(layer.startSec * fps));
        const durFrames = Math.max(1, Math.round(layer.durationSec * fps));
        return (
          <Sequence key={layer.id} from={from} durationInFrames={durFrames}>
            <OverlayLayerBlock
              layer={layer}
              resolvedMedia={overlayMediaMap[layer.id]}
              brand={brand}
            />
          </Sequence>
        );
      })}

      <Sequence from={cursorFrames} durationInFrames={outroFrames}>
        <OutroCard
          bgImageSrc={outroBgSrc}
          logoSrc={logoSrc}
          headline={spec.outro.headline}
          ctaText={spec.outro.ctaText ?? brand.whatsappCtaLabel}
          locationFooter={brand.locationFooter}
          primaryColor={brand.primaryColor}
          fontFamily={brand.fontFamily}
          cropAnchor={spec.outro.cropAnchor}
          safeZoom={spec.outro.safeZoom}
        />
      </Sequence>

      <DynamicSubtitle
        chunks={chunks}
        accentColor={spec.subtitle.highlightColor ?? brand.accentColor}
        fontFamily={brand.fontFamily}
        outroStartSec={baseDurSec}
        yOffset={spec.subtitle.yOffset}
      />
    </AbsoluteFill>
  );
};
