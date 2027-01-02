import type { AuditRule, BrandKit } from "../../types.js";
import type { CloudEnv, DeepIndexContainerResponse } from "../env.js";
import type { DriveTreeFile } from "../gdrive.js";
import type { VisionAssetAnalysis } from "./scan.js";

const VISION_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";
const EMBEDDING_MODEL = "@cf/baai/bge-m3";

function buildVisionPrompt(
  file: DriveTreeFile,
  brand: BrandKit,
  durationSec: number,
  blackIntervals: Array<{ startSec: number; endSec: number }>,
  transcript: string,
): string {
  const customRulesText = (brand.auditRules ?? [])
    .map((r: AuditRule) => `- ${r.id} (${r.severity}): ${r.description}`)
    .join("\n");

  return [
    `Analyze this client ${file.mediaKind} asset for social media production (${brand.name}).`,
    `Folder/Project context: "${file.folderPath}" (file: "${file.name}", duration: ${durationSec}s).`,
    transcript ? `Detected speech transcript: "${transcript.slice(0, 400)}"` : "No speech detected.",
    blackIntervals.length > 0
      ? `FFmpeg detected dark/black frames at: ${JSON.stringify(blackIntervals)}`
      : "No black frames detected.",
    "Built-in defect codes: dark_intro, dark_outro, blur, shaky, low_light, cluttered_bg.",
    customRulesText ? `Client-specific audit defect rules:\n${customRulesText}` : "",
    "Respond ONLY with valid JSON matching this shape:",
    `{"summary":"concise 1-2 sentence Indonesian description","tags":["subject","action","angle"],"defects":["code"],"usableForOutro":true,"usableForFormats":["reels","story","carousel","feed","ads"],"audioType":"asmr|speech|music|ambient|silent","segments":[{"startSec":0,"endSec":3.5,"shotType":"close-up|wide|detail|before-after|reveal|action","description":"Indonesian shot summary","qualityScore":0.85,"defects":[],"usable":true}]}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function safeParseVisionJson(rawText: string, durationSec: number, mediaKind: string): VisionAssetAnalysis {
  const fallback: VisionAssetAnalysis = {
    summary: `Aset ${mediaKind} siap review visual`,
    tags: [mediaKind],
    defects: [],
    usableForOutro: mediaKind === "photo",
    usableForFormats: mediaKind === "photo" ? ["carousel", "feed", "story"] : ["reels", "story"],
    audioType: "silent",
    segments:
      mediaKind === "video" && durationSec > 0
        ? [
            {
              startSec: 0,
              endSec: Math.min(durationSec, 4),
              shotType: "action",
              description: "Segmen pembuka video",
              qualityScore: 0.7,
              defects: [],
              usable: true,
            },
          ]
        : [],
  };

  try {
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return fallback;
    const parsed = JSON.parse(jsonMatch[0]) as Partial<VisionAssetAnalysis>;
    return {
      summary: typeof parsed.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : fallback.summary,
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).slice(0, 16) : fallback.tags,
      defects: Array.isArray(parsed.defects) ? parsed.defects.map(String) : [],
      usableForOutro: Boolean(parsed.usableForOutro),
      usableForFormats: Array.isArray(parsed.usableForFormats)
        ? parsed.usableForFormats.map(String)
        : fallback.usableForFormats,
      audioType:
        parsed.audioType && ["speech", "asmr", "music", "ambient", "silent"].includes(parsed.audioType)
          ? parsed.audioType
          : fallback.audioType,
      segments: Array.isArray(parsed.segments) && parsed.segments.length > 0
        ? parsed.segments.map((s) => ({
            startSec: Math.max(0, Number(s.startSec ?? 0)),
            endSec: Math.max(0.5, Number(s.endSec ?? Math.min(durationSec || 4, 4))),
            shotType: String(s.shotType || "action"),
            description: String(s.description || fallback.summary),
            audioNotes: s.audioNotes ? String(s.audioNotes) : undefined,
            qualityScore: Math.min(1, Math.max(0, Number(s.qualityScore ?? 0.75))),
            defects: Array.isArray(s.defects) ? s.defects.map(String) : [],
            usable: s.usable !== false,
          }))
        : fallback.segments,
    };
  } catch {
    return fallback;
  }
}

export async function embedTextBgeM3(env: CloudEnv, text: string): Promise<number[] | null> {
  if (!env.AI) return null;
  const ai = env.AI as { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  const res = (await ai.run(EMBEDDING_MODEL, { text: [text.slice(0, 3500)] })) as {
    data?: number[][];
  };
  return res?.data?.[0] ?? null;
}

export async function runWorkersAiAnalysis(
  env: CloudEnv,
  file: DriveTreeFile,
  brand: BrandKit,
  containerData: DeepIndexContainerResponse,
): Promise<{ transcript: string; analysis: VisionAssetAnalysis }> {
  const ai = env.AI as
    | { run(model: string, input: Record<string, unknown>): Promise<unknown> }
    | undefined;

  let transcript = "";
  if (ai && containerData.audioSampleBase64) {
    try {
      const whisperRes = (await ai.run(WHISPER_MODEL, {
        audio: containerData.audioSampleBase64,
      })) as { text?: string };
      transcript = (whisperRes?.text ?? "").trim();
    } catch {
      transcript = "";
    }
  }

  let rawVision = "";
  if (ai && containerData.keyframeBase64List.length > 0) {
    try {
      const prompt = buildVisionPrompt(
        file,
        brand,
        containerData.durationSec,
        containerData.blackIntervals,
        transcript,
      );
      const imageContent = containerData.keyframeBase64List.slice(0, 4).map((kf) => ({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${kf.base64}` },
      }));
      const visionRes = (await ai.run(VISION_MODEL, {
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: prompt }, ...imageContent],
          },
        ],
        max_tokens: 700,
      })) as { response?: string; choices?: Array<{ message?: { content?: string } }> };
      rawVision = visionRes?.response ?? visionRes?.choices?.[0]?.message?.content ?? "";
    } catch {
      rawVision = "";
    }
  }

  const analysis = safeParseVisionJson(rawVision, containerData.durationSec, file.mediaKind || "video");

  // Merge objective FFmpeg blackdetect & audio facts into AI analysis
  const defects = new Set(analysis.defects);
  for (const iv of containerData.blackIntervals) {
    if (iv.startSec < 1.0) defects.add("dark_intro");
    if (containerData.durationSec > 2 && iv.endSec >= containerData.durationSec - 1.0) {
      defects.add("dark_outro");
    }
  }
  analysis.defects = [...defects];

  if (!containerData.hasAudio || (containerData.audioRmsDb !== null && containerData.audioRmsDb < -52)) {
    analysis.audioType = "silent";
  } else if (transcript.split(/\s+/).filter(Boolean).length >= 5) {
    analysis.audioType = "speech";
  } else if (analysis.audioType === "silent") {
    analysis.audioType = "asmr";
  }

  return { transcript, analysis };
}
