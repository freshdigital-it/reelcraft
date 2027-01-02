import type { AuthContext } from "../../auth.js";
import type { CloudEnv } from "../../env.js";
import { handleJobApprovalRoutes } from "./cancel.js";
import { handleJobCreateRoutes } from "./create.js";
import { handleJobDispatchRoutes } from "./dispatch.js";
import { handleJobStatusRoutes } from "./status.js";

/**
 * Render Jobs, Auto-Draft, Spec persistence, Render dispatch, GPU override, Batch render, and Approve routes.
 */
export async function handleJobRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
  origin: string,
): Promise<Response | null> {
  const createRes = await handleJobCreateRoutes(request, env, pathname, auth, origin);
  if (createRes) return createRes;

  const dispatchRes = await handleJobDispatchRoutes(request, env, pathname, auth, origin);
  if (dispatchRes) return dispatchRes;

  const statusRes = await handleJobStatusRoutes(request, env, pathname, url, auth);
  if (statusRes) return statusRes;

  return handleJobApprovalRoutes(request, env, pathname, auth, origin);
}
