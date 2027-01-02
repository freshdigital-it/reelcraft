import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { probeDuration } from "./ffmpeg.js";
import type { BrandKit, SceneSpec, VideoSpec } from "./types.js";
import type { VoAsrReport } from "./vo-normalizer.js";

export interface VisionCriticFinding {
  ruleId: string;
  severity: "critical" | "warning";
  description: string;
  frameHint?: string;
}

export interface VisionCriticReport {
  status: "PASS" | "FAIL" | "HOLD" | "NOT_RUN";
  provider: string;
  contactSheetSha256?: string;
  summary: string;
  findings: VisionCriticFinding[];
}

export interface FrameHygieneReport {
  flashFramesCount: number;
  blackDropoutFramesCount: number;
  passed: boolean;
}

export interface QcReport {
  file: string;
  durationSec: number;
  sizeMiB: number;
  integratedLufs: number;
  truePeakDb: number;
  voSpokenEndSec?: number;
  baseDurSec?: number;
  voAsrReport?: VoAsrReport;
  frameHygiene?: FrameHygieneReport;
  visionCritic?: VisionCriticReport;
  passed: boolean;
  reasons: string[];
}

export interface VisionAttestationPayload {
  contactSheetSha256: string;
  inspector: string;
  inspectedAt: string;
  status: "PASS" | "FAIL";
  summary: string;
  findings?: VisionCriticFinding[];
}

export interface VerifyFinalOutputOptions {
  contactSheetPath?: string;
  brand?: BrandKit;
  spec?: VideoSpec;
  scenes?: SceneSpec[];
  baseDurSec?: number;
  voSpokenEndSec?: number;
  voAsrReport?: VoAsrReport;
  visionCriticFn?: (args: {
    contactSheetPath: string;
    contactSheetBase64: string;
    contactSheetSha256: string;
    prompt: string;
  }) => Promise<Omit<VisionCriticReport, "contactSheetSha256">>;
  visionAttestationPath?: string;
}

export function computeFileSha256(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

/**
 * Scans rendered MP4 for accidental blown-out flash frames (YAVG > 226) or pure black dropouts (YAVG < 9).
 */
export function verifyRenderedFrameHygiene(mp4Path: string): FrameHygieneReport {
  const res = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      mp4Path,
      "-vf",
      "fps=5,scale=160:-2,signalstats,metadata=print:file=-",
      "-an",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );
  if (res.error || res.status !== 0) {
    throw new Error(`Rendered frame hygiene scan failed for ${mp4Path}: ${res.error?.message ?? res.stderr ?? res.status}`);
  }
  const out = `${res.stdout || ""}\n${res.stderr || ""}`;
  let flashFramesCount = 0;
  let blackDropoutFramesCount = 0;
  let sampledFrames = 0;

  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/lavfi\.signalstats\.YAVG=([0-9.]+)/);
    if (!m) continue;
    sampledFrames += 1;
    const yavg = Number.parseFloat(m[1]);
    if (yavg > 226) flashFramesCount += 1;
    if (yavg < 9) blackDropoutFramesCount += 1;
  }

  if (sampledFrames === 0) {
    throw new Error(`Rendered frame hygiene decoded 0 frames for ${mp4Path}`);
  }

  return {
    flashFramesCount,
    blackDropoutFramesCount,
    passed: flashFramesCount === 0 && blackDropoutFramesCount === 0,
  };
}

function buildVisionCriticPrompt(brand?: BrandKit, spec?: VideoSpec, scenes?: SceneSpec[]): string {
  const rulesText = (brand?.auditRules ?? [])
    .map((r) => `- ${r.id} [${r.severity}]: ${r.description}`)
    .join("\n");
  const sceneSummary = (scenes ?? [])
    .map(
      (s, i) =>
        `Scene ${i + 1} (${s.durationSec}s): headline="${s.headline ?? "-"}" | vo="${s.voText ?? "-"}"`,
    )
    .join("\n");

  return [
    `You are a strict Visual Quality Control Critic for short-form 9:16 vertical video (${brand?.name ?? "ReelCraft"}).`,
    "Inspect this 1-fps contact sheet grid of the final rendered video from top-left (second 0) to bottom-right (outro).",
    spec ? `Opening Hook: "${spec.hook.text}" | Outro Headline: "${spec.outro.headline}"` : "",
    sceneSummary ? `Scene Breakdown:\n${sceneSummary}` : "",
    "Mandatory visual checks:",
    "- text_overlap [critical]: Hook card, callout badge, subtitle box, or outro CTA must never collide or clip out of frame.",
    "- plain_black_outro [critical]: Final outro frames must show a real visual background with readable headline and green WhatsApp icon button, never a plain black screen.",
    "- flash_or_corrupt_frame [critical]: No blown-out yellow/white flash transitions, black dropout frames, or third-party watermark logos.",
    "- narrative_visual_mismatch [warning]: Visual progression across frames should match the described scene breakdown and single-subject consistency.",
    rulesText ? `Client-specific audit rules:\n${rulesText}` : "",
    'Respond ONLY with valid JSON: {"status":"PASS"|"FAIL","summary":"concise Indonesian summary","findings":[{"ruleId":"id","severity":"critical"|"warning","description":"detail","frameHint":"row/sec"}]}',
  ]
    .filter(Boolean)
    .join("\n");
}

function parseVisionModelJson(
  rawText: string,
  provider: string,
  sha256: string,
): VisionCriticReport {
  const match = rawText.match(/\{[\s\S]*\}/);
  if (!match) {
    return {
      status: "HOLD",
      provider,
      contactSheetSha256: sha256,
      summary: "Vision model returned unparseable response",
      findings: [],
    };
  }
  try {
    const parsed = JSON.parse(match[0]) as {
      status?: string;
      summary?: string;
      findings?: VisionCriticFinding[];
    };
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings.map((f) => ({
          ruleId: String(f.ruleId || "visual_issue"),
          severity: (f.severity === "critical" ? "critical" : "warning") as "critical" | "warning",
          description: String(f.description || ""),
          frameHint: f.frameHint ? String(f.frameHint) : undefined,
        }))
      : [];
    const hasCritical = findings.some((f) => f.severity === "critical");
    const status = hasCritical || parsed.status === "FAIL" ? "FAIL" : "PASS";
    return {
      status,
      provider,
      contactSheetSha256: sha256,
      summary: String(parsed.summary || (status === "PASS" ? "Visual QC lulus" : "Visual QC menemukan masalah")),
      findings,
    };
  } catch {
    return {
      status: "HOLD",
      provider,
      contactSheetSha256: sha256,
      summary: "Failed parsing Vision Critic JSON output",
      findings: [],
    };
  }
}

export async function runVisionCritic(
  contactSheetPath: string,
  opts: VerifyFinalOutputOptions,
): Promise<VisionCriticReport> {
  const sha256 = computeFileSha256(contactSheetPath);
  const prompt = buildVisionCriticPrompt(opts.brand, opts.spec, opts.scenes);

  // 1. Custom injected critic (unit tests / SDK embedders)
  if (opts.visionCriticFn) {
    const base64 = readFileSync(contactSheetPath).toString("base64");
    const res = await opts.visionCriticFn({
      contactSheetPath,
      contactSheetBase64: base64,
      contactSheetSha256: sha256,
      prompt,
    });
    return { ...res, contactSheetSha256: sha256 };
  }

  // 2. SHA-256 bound multimodal attestation file (verified against exact contactSheetPath bytes)
  const attPath = opts.visionAttestationPath || process.env.REELCRAFT_VISION_ATTESTATION;
  if (attPath && existsSync(attPath)) {
    const att = JSON.parse(readFileSync(attPath, "utf8")) as VisionAttestationPayload;
    if (att.contactSheetSha256 === sha256) {
      const findings = att.findings ?? [];
      const hasCritical = findings.some((f) => f.severity === "critical");
      return {
        status: hasCritical || att.status === "FAIL" ? "FAIL" : "PASS",
        provider: `attestation:${att.inspector}`,
        contactSheetSha256: sha256,
        summary: att.summary,
        findings,
      };
    }
  }

  // 3. Gemini Vision API (GEMINI_API_KEY / GOOGLE_API_KEY)
  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (geminiKey) {
    const model = process.env.REELCRAFT_VISION_MODEL || "gemini-3.5-flash-lite";
    const base64 = readFileSync(contactSheetPath).toString("base64");
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inline_data: { mime_type: "image/png", data: base64 } },
              ],
            },
          ],
          generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!resp.ok) {
      return {
        status: "HOLD",
        provider: `gemini:${model}`,
        contactSheetSha256: sha256,
        summary: `Gemini Vision API error (${resp.status})`,
        findings: [],
      };
    }
    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    return parseVisionModelJson(rawText, `gemini:${model}`, sha256);
  }

  // 4. Cloudflare Workers AI REST API (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN)
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfToken = process.env.CLOUDFLARE_API_TOKEN;
  if (cfAccount && cfToken) {
    const base64 = readFileSync(contactSheetPath).toString("base64");
    const resp = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/ai/run/@cf/meta/llama-4-scout-17b-16e-instruct`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
              ],
            },
          ],
          max_tokens: 700,
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!resp.ok) {
      return {
        status: "HOLD",
        provider: "workers-ai:llama-4-scout",
        contactSheetSha256: sha256,
        summary: `Cloudflare Workers AI error (${resp.status})`,
        findings: [],
      };
    }
    const data = (await resp.json()) as { result?: { response?: string } };
    return parseVisionModelJson(data.result?.response ?? "", "workers-ai:llama-4-scout", sha256);
  }

  // 5. OpenAI-compatible Vision API (VISION_API_URL / OPENAI_API_KEY)
  const openAiKey = process.env.VISION_API_KEY || process.env.OPENAI_API_KEY;
  if (openAiKey) {
    const url = process.env.VISION_API_URL || "https://api.openai.com/v1/chat/completions";
    const model = process.env.REELCRAFT_VISION_MODEL || "gpt-4o-mini";
    const base64 = readFileSync(contactSheetPath).toString("base64");
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openAiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) {
      return {
        status: "HOLD",
        provider: `openai:${model}`,
        contactSheetSha256: sha256,
        summary: `Vision API error (${resp.status})`,
        findings: [],
      };
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return parseVisionModelJson(data.choices?.[0]?.message?.content ?? "", `openai:${model}`, sha256);
  }

  const requireVision = opts.brand?.visualPolicy?.requireVisionCritic ?? false;
  return {
    status: requireVision ? "HOLD" : "NOT_RUN",
    provider: "none",
    contactSheetSha256: sha256,
    summary: requireVision
      ? "Vision Critic HOLD: set GEMINI_API_KEY, CLOUDFLARE_ACCOUNT_ID+CLOUDFLARE_API_TOKEN, OPENAI_API_KEY, or supply a SHA-256 contact-sheet vision attestation"
      : "No Vision API key configured; Vision Critic not run",
    findings: [],
  };
}

export async function verifyFinalOutput(
  mp4Path: string,
  opts: VerifyFinalOutputOptions = {},
): Promise<QcReport> {
  const sizeMiB = Number((statSync(mp4Path).size / (1024 * 1024)).toFixed(2));
  const durationSec = Number(probeDuration(mp4Path).toFixed(2));

  const res = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      mp4Path,
      "-af",
      "loudnorm=I=-16.0:TP=-2.0:LRA=7:print_format=json",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );

  const stderr = res.stderr || "";
  const jsonMatch = stderr.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error(`Unable to parse loudnorm QC output for ${mp4Path}`);
  }
  const metrics = JSON.parse(jsonMatch[0]) as { input_i: string; input_tp: string };
  const integratedLufs = Number.parseFloat(metrics.input_i);
  const truePeakDb = Number.parseFloat(metrics.input_tp);

  const reasons: string[] = [];
  if (sizeMiB >= 150) reasons.push(`File size ${sizeMiB} MiB >= 150 MiB`);
  if (integratedLufs < -16.8 || integratedLufs > -15.5) {
    reasons.push(`Loudness ${integratedLufs} LUFS outside [-16.8, -15.5]`);
  }
  if (truePeakDb > -2.0) {
    reasons.push(`True Peak ${truePeakDb} dBTP > -2.0 dBTP`);
  }

  if (
    opts.voSpokenEndSec !== undefined &&
    opts.baseDurSec !== undefined &&
    opts.voSpokenEndSec > opts.baseDurSec + 0.15
  ) {
    reasons.push(
      `VO speech (${opts.voSpokenEndSec.toFixed(2)}s) overflows scene footage (${opts.baseDurSec.toFixed(2)}s) into Outro`,
    );
  }

  if (opts.voAsrReport && !opts.voAsrReport.passed) {
    reasons.push(
      `VO ASR Gate failed (similarity=${opts.voAsrReport.similarity}, traps=[${opts.voAsrReport.trapsTriggered.join(", ")}])`,
    );
  }

  const frameHygiene = verifyRenderedFrameHygiene(mp4Path);
  if (!frameHygiene.passed) {
    reasons.push(
      `Rendered video contains frame defects (flashFrames=${frameHygiene.flashFramesCount}, blackDropouts=${frameHygiene.blackDropoutFramesCount})`,
    );
  }

  let visionCritic: VisionCriticReport | undefined;
  if (opts.contactSheetPath && existsSync(opts.contactSheetPath)) {
    visionCritic = await runVisionCritic(opts.contactSheetPath, opts);
    const requireVision = opts.brand?.visualPolicy?.requireVisionCritic ?? false;
    if (visionCritic.status === "FAIL") {
      const critSummary = visionCritic.findings
        .filter((f) => f.severity === "critical")
        .map((f) => `${f.ruleId}: ${f.description}`)
        .join(" | ");
      reasons.push(`Vision Critic FAIL: ${critSummary || visionCritic.summary}`);
    } else if (visionCritic.status === "HOLD" || (requireVision && visionCritic.status !== "PASS")) {
      reasons.push(visionCritic.summary);
    }
  } else if (opts.brand?.visualPolicy?.requireVisionCritic) {
    reasons.push("Vision Critic required by BrandKit, but contact-sheet.png is missing");
  }

  return {
    file: mp4Path,
    durationSec,
    sizeMiB,
    integratedLufs,
    truePeakDb,
    voSpokenEndSec: opts.voSpokenEndSec,
    baseDurSec: opts.baseDurSec,
    voAsrReport: opts.voAsrReport,
    frameHygiene,
    visionCritic,
    passed: reasons.length === 0,
    reasons,
  };
}
