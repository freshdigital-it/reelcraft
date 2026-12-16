import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeVoCacheKey, prepareVoiceover } from "../src/elevenlabs.js";
import { VideoSpecSchema } from "../src/types.js";

const tmpDirs: string[] = [];

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("VO Cache Reuse (saves ElevenLabs calls on re-renders)", () => {
  it("reuses existing vo.mp3 and vo-alignment.json without ELEVENLABS_API_KEY when hash matches", async () => {
    const dir = resolve(tmpdir(), `reelcraft-vo-cache-${Date.now()}`);
    tmpDirs.push(dir);
    mkdirSync(dir, { recursive: true });

    const spec = VideoSpecSchema.parse({
      jobId: "vo-cache-test",
      client: "demo-studio",
      scenes: [{ id: "sc-1", type: "motion-card", durationSec: 4, headline: "Test" }],
      hook: { text: "Halo dunia", durationSec: 2 },
      outro: { bgImage: "https://example.com/outro.jpg", headline: "Booking", durationSec: 3 },
      vo: { text: "Tes cache suara agar tidak hit ElevenLabs ulang.", voiceId: "voice-abc" },
    });

    const voAudioPath = resolve(dir, "vo.mp3");
    const alignmentPath = resolve(dir, "vo-alignment.json");
    const metaPath = resolve(dir, "vo-meta.json");

    // Generate 1-second silent MP3 via local ffmpeg
    execFileSync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1", "-c:a", "libmp3lame", voAudioPath],
      { stdio: "pipe" },
    );
    writeFileSync(
      alignmentPath,
      JSON.stringify({
        words: [
          { word: "Tes", startSec: 0, endSec: 0.4 },
          { word: "cache", startSec: 0.4, endSec: 0.8 },
        ],
      }),
    );
    const hash = computeVoCacheKey(spec);
    writeFileSync(metaPath, JSON.stringify({ voHash: hash }));

    const prevKey = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    try {
      const res = await prepareVoiceover(spec, voAudioPath, alignmentPath);
      expect(res.cacheHit).toBe(true);
      expect(res.voHash).toBe(hash);
      expect(res.chunks.length).toBe(1);
      expect(res.durationSec).toBeGreaterThan(0.8);
    } finally {
      if (prevKey !== undefined) process.env.ELEVENLABS_API_KEY = prevKey;
    }
  });
});
