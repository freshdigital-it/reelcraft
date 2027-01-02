import type { AuthContext } from "../auth.js";
import type { CloudEnv } from "../env.js";
import { handleAsset3dRoutes } from "./assets-3d.js";
import { handleBlenderPresetRoutes } from "./blender-presets.js";
import { handleContactSheetGenerateRoute } from "./contact-sheet-generate.js";
import { handleGateRoutes } from "./gates.js";
import { handleLexiconRoutes } from "./lexicon.js";
import { handleVoGenerateRoute } from "./vo-generate.js";

export { handleClientRoutes } from "./clients.js";
export { handleInsightsRoutes } from "./insights.js";
export { handleJobRoutes } from "./jobs.js";
export { handleMediaRoutes, validateStockDownloadUrl } from "./media.js";
export { handleRunnerRoutes } from "./runners.js";
export { canAccessR2Key, forbiddenResponse, jsonResponse, serveR2WithRange } from "./shared.js";

/**
 * Modular domain routes for v4 Studio features:
 * - Gate 1 (VO), Gate 2 (3D Contact Sheet), Final QC
 * - Gate artifact generation (VO preview & 2x2 Contact Sheet)
 * - Workspace Pronunciation Lexicon
 * - Built-in & Workspace Blender 3D Presets
 */
export async function handleStudioDomainRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
  origin = "",
): Promise<Response | null> {
  const voGenResp = await handleVoGenerateRoute(request, env, pathname, auth);
  if (voGenResp) return voGenResp;

  const csGenResp = await handleContactSheetGenerateRoute(request, env, pathname, auth, origin);
  if (csGenResp) return csGenResp;

  const gateResp = await handleGateRoutes(request, env, pathname, auth);
  if (gateResp) return gateResp;

  const lexiconResp = await handleLexiconRoutes(request, env, pathname, auth);
  if (lexiconResp) return lexiconResp;

  const asset3dResp = await handleAsset3dRoutes(request, env, pathname, url, auth);
  if (asset3dResp) return asset3dResp;

  const presetResp = await handleBlenderPresetRoutes(request, env, pathname, url, auth);
  if (presetResp) return presetResp;

  return null;
}
