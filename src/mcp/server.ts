import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { ReelCraftCloudClient } from "../client/cloud-client.js";
import {
  AssetCurationPatchSchema,
  AutoDraftRequestSchema,
  CreativeDnaSchema,
  RenderTargetSchema,
  VideoSpecSchema,
} from "../types.js";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export const MCP_TOOLS = [
  {
    name: "reelcraft_list_assets",
    description: "List raw client assets from the client's mapped Google Drive folder.",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
        folderId: { type: "string" },
      },
      required: ["client"],
    },
  },
  {
    name: "reelcraft_inspect_asset",
    description:
      "Pull a Google Drive asset into R2 cache, probe duration/resolution via ffprobe, and generate a contact-sheet PNG for visual QC.",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
        fileId: { type: "string" },
        outSheetPath: { type: "string" },
        force: { type: "boolean" },
      },
      required: ["client", "fileId"],
    },
  },
  {
    name: "reelcraft_sync_drive",
    description:
      "Trigger incremental 100% cloud Google Drive indexing (recursive video + photo scan, proxy 480p, Workers AI Vision/Whisper/BGE-M3 embedding).",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
        maxFiles: { type: "number" },
        force: { type: "boolean" },
      },
      required: ["client"],
    },
  },
  {
    name: "reelcraft_search_assets",
    description:
      "Semantically search and filter a client's indexed media catalog (video + photo) with usage count, defects, outro suitability, and Approved Ads flags.",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
        q: { type: "string" },
        mediaKind: { type: "string", enum: ["video", "photo", "audio"] },
        unusedOnly: { type: "boolean" },
        approvedForAds: { type: "boolean" },
        usableForOutro: { type: "boolean" },
        excludeDefects: { type: "boolean" },
        curationStatus: { type: "string", enum: ["active", "favorite", "rejected", "archived", "all"] },
        limit: { type: "number" },
      },
      required: ["client"],
    },
  },
  {
    name: "reelcraft_view_asset",
    description:
      "Fetch full metadata, segment-level timestamp map, usage history, and proxy URL for a cataloged asset.",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
        fileId: { type: "string" },
      },
      required: ["client", "fileId"],
    },
  },
  {
    name: "reelcraft_curate_asset",
    description:
      "Update curation & rights flags on a client asset (approvedForAds, sensitiveFlag, embargoUntil, curationStatus, usableForOutro).",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
        fileId: { type: "string" },
        approvedForAds: { type: "boolean" },
        sensitiveFlag: { type: ["string", "null"], enum: ["license_plate", "face_unconsented", "competitor_logo", null] },
        embargoUntil: { type: ["string", "null"] },
        curationStatus: { type: "string", enum: ["active", "favorite", "rejected", "archived"] },
        usableForOutro: { type: "boolean" },
      },
      required: ["client", "fileId"],
    },
  },
  {
    name: "reelcraft_upsert_creative_dna",
    description:
      "Register Creative DNA metadata (hook, format, audio style, asset IDs) for static Carousel/Feed/Story/Meta Ads creatives so they join the Attribution Engine.",
    inputSchema: {
      type: "object",
      properties: {
        creative: { type: "object" },
      },
      required: ["creative"],
    },
  },
  {
    name: "reelcraft_coverage_gaps",
    description:
      "Analyze fresh unused footage/photo inventory against monthly targets and generate a prioritized Shot-List for the client's next shoot.",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
      },
      required: ["client"],
    },
  },
  {
    name: "reelcraft_creative_insights",
    description:
      "Get rolling 90-day client-relative creative attribution insights (winning hook patterns, visual hooks, formats, top assets, and unused Approved Ads assets).",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
        days: { type: "number" },
        syncFirst: { type: "boolean" },
      },
      required: ["client"],
    },
  },
  {
    name: "reelcraft_agency_playbook",
    description:
      "Super-admin only: retrieve anonymized cross-client winning creative patterns (zero client names, zero filenames, zero copy).",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "number" },
      },
    },
  },
  {
    name: "reelcraft_auto_draft_storyboard",
    description:
      "Auto-generate a draft ReelCraft VideoSpec from a brief using indexed semantic assets, usage history, defect filters, and 90-day winning hook patterns.",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string" },
        brief: { type: "string" },
        pillar: { type: "string" },
        format: { type: "string", enum: ["reels", "story_video", "meta_ad"] },
        targetDurationSec: { type: "number" },
        preferUnused: { type: "boolean" },
        forAds: { type: "boolean" },
        save: { type: "boolean" },
      },
      required: ["client", "brief"],
    },
  },
  {
    name: "reelcraft_upsert_spec",
    description: "Validate and save a ReelCraft v2.1 video-spec.json to Cloudflare D1.",
    inputSchema: {
      type: "object",
      properties: {
        spec: { type: "object" },
      },
      required: ["spec"],
    },
  },
  {
    name: "reelcraft_render_job",
    description:
      "Dispatch a ReelCraft job using 3-tier routing (cloudflare light, local-mac heavy if online, else HOLD waiting_for_runner).",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
        target: { type: "string", enum: ["auto", "cloudflare", "local-mac", "cloud-gpu"] },
      },
      required: ["jobId"],
    },
  },
  {
    name: "reelcraft_batch_render",
    description: "Dispatch multiple ReelCraft jobs in parallel across Cloudflare Containers.",
    inputSchema: {
      type: "object",
      properties: {
        jobIds: { type: "array", items: { type: "string" } },
        target: { type: "string", enum: ["auto", "cloudflare", "local-mac", "cloud-gpu"] },
      },
      required: ["jobIds"],
    },
  },
  {
    name: "reelcraft_pull_qc",
    description:
      "Fetch render status, QC loudness report (-16 LUFS / <= -2.0 dBTP), and download the 1 fps contact-sheet PNG locally for visual inspection.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
        outDir: { type: "string" },
      },
      required: ["jobId"],
    },
  },
  {
    name: "reelcraft_approve_job",
    description:
      "Approve a QC-passed ReelCraft job and optionally deliver the MP4 to the configured workspace webhook or upload ticket.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
        note: { type: "string" },
        pushToReporting: { type: "boolean" },
      },
      required: ["jobId"],
    },
  },
  {
    name: "reelcraft_override_gpu",
    description:
      "Explicitly override a HOLD heavy job to run on RunPod Serverless GPU (manual cost confirmation).",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
      },
      required: ["jobId"],
    },
  },
] as const;

export async function dispatchMcpTool(
  client: ReelCraftCloudClient,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (name) {
    case "reelcraft_list_assets":
      return client.listClientAssets(String(args.client), args.folderId ? String(args.folderId) : undefined);
    case "reelcraft_inspect_asset": {
      const outSheet =
        typeof args.outSheetPath === "string"
          ? args.outSheetPath
          : resolve(tmpdir(), `reelcraft-inspect-${String(args.fileId)}.png`);
      return client.inspectAsset(String(args.client), String(args.fileId), outSheet, Boolean(args.force));
    }
    case "reelcraft_sync_drive":
      return client.syncDrive(String(args.client), {
        maxFiles: typeof args.maxFiles === "number" ? args.maxFiles : undefined,
        force: Boolean(args.force),
      });
    case "reelcraft_search_assets":
      return client.searchCatalog(String(args.client), {
        q: typeof args.q === "string" ? args.q : undefined,
        mediaKind:
          args.mediaKind === "video" || args.mediaKind === "photo" || args.mediaKind === "audio"
            ? args.mediaKind
            : undefined,
        unusedOnly: Boolean(args.unusedOnly),
        approvedForAds: Boolean(args.approvedForAds),
        usableForOutro: Boolean(args.usableForOutro),
        excludeDefects: Boolean(args.excludeDefects),
        curationStatus: typeof args.curationStatus === "string" ? args.curationStatus : undefined,
        limit: typeof args.limit === "number" ? args.limit : undefined,
      });
    case "reelcraft_view_asset":
      return client.getCatalogAsset(String(args.client), String(args.fileId));
    case "reelcraft_curate_asset": {
      const patch = AssetCurationPatchSchema.parse({
        approvedForAds: args.approvedForAds,
        sensitiveFlag: args.sensitiveFlag,
        embargoUntil: args.embargoUntil,
        curationStatus: args.curationStatus,
        usableForOutro: args.usableForOutro,
      });
      return client.curateAsset(String(args.client), String(args.fileId), patch);
    }
    case "reelcraft_upsert_creative_dna": {
      const creative = CreativeDnaSchema.parse(args.creative);
      return client.upsertCreativeDna(creative);
    }
    case "reelcraft_coverage_gaps":
      return client.getCoverageGaps(String(args.client));
    case "reelcraft_creative_insights": {
      const days = typeof args.days === "number" ? args.days : 90;
      if (args.syncFirst) {
        await client.syncPerformance(String(args.client), days);
      }
      return client.getCreativeInsights(String(args.client), days);
    }
    case "reelcraft_agency_playbook":
      return client.getAgencyPlaybook(typeof args.days === "number" ? args.days : 90);
    case "reelcraft_auto_draft_storyboard": {
      const req = AutoDraftRequestSchema.parse(args);
      return client.autoDraftStoryboard({ ...req, save: Boolean(args.save) });
    }
    case "reelcraft_upsert_spec": {
      const spec = VideoSpecSchema.parse(args.spec);
      return client.upsertSpec(spec);
    }
    case "reelcraft_render_job": {
      const target = args.target ? RenderTargetSchema.parse(args.target) : undefined;
      return client.renderJob(String(args.jobId), target);
    }
    case "reelcraft_batch_render": {
      const jobIds = Array.isArray(args.jobIds) ? args.jobIds.map(String) : [];
      const target = args.target ? RenderTargetSchema.parse(args.target) : undefined;
      return client.batchRender(jobIds, target);
    }
    case "reelcraft_pull_qc": {
      const outDir =
        typeof args.outDir === "string" ? args.outDir : resolve(tmpdir(), "reelcraft-qc");
      return client.pullQc(String(args.jobId), outDir);
    }
    case "reelcraft_approve_job":
      return client.approveJob(String(args.jobId), {
        note: typeof args.note === "string" ? args.note : undefined,
        pushToReporting: typeof args.pushToReporting === "boolean" ? args.pushToReporting : true,
      });
    case "reelcraft_override_gpu":
      return client.overrideGpu(String(args.jobId));
    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

export async function handleJsonRpc(
  req: JsonRpcRequest,
  client: ReelCraftCloudClient,
): Promise<Record<string, unknown> | null> {
  if (req.method === "notifications/initialized") {
    return null;
  }
  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "reelcraft-cloud", version: "0.3.0" },
      },
    };
  }
  if (req.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: { tools: MCP_TOOLS },
    };
  }
  if (req.method === "tools/call") {
    const params = req.params ?? {};
    const toolName = String(params.name ?? "");
    const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
    try {
      const output = await dispatchMcpTool(client, toolName, toolArgs);
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
        },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }
  return {
    jsonrpc: "2.0",
    id: req.id ?? null,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

function startStdioServer(): void {
  const baseUrl = process.env.REELCRAFT_CLOUD_URL || "http://127.0.0.1:8787";
  const apiToken = process.env.REELCRAFT_API_TOKEN || "";
  const client = new ReelCraftCloudClient({ baseUrl, apiToken });

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const resp = await handleJsonRpc(req, client);
      if (resp) {
        process.stdout.write(`${JSON.stringify(resp)}\n`);
      }
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: err instanceof Error ? err.message : "Parse error" },
        })}\n`,
      );
    }
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  startStdioServer();
}
