import type { AuthContext, StudioCapabilities } from "./headers.js";

export function canAccessTenant(auth: AuthContext, workspaceSlug: string): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind === "bearer" || auth.kind === "dev-bypass" || auth.kind === "cf-access") return true;
  if (auth.isPlatformAdmin) return true;
  if (auth.kind === "trusted-proxy") {
    return auth.activeWorkspaceSlug === workspaceSlug;
  }
  if (auth.kind === "api-key") {
    return auth.apiKeyWorkspaceSlug === null || auth.apiKeyWorkspaceSlug === workspaceSlug;
  }
  if (auth.kind === "session") {
    return Boolean(auth.memberships?.some((m) => m.workspace_slug === workspaceSlug));
  }
  return false;
}

export function isInternalSuperAdmin(auth: AuthContext): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind === "bearer" || auth.kind === "dev-bypass" || auth.kind === "cf-access") return true;
  if (auth.kind === "api-key") return auth.apiKeyWorkspaceSlug === null;
  return Boolean(auth.isPlatformAdmin);
}

export function getAccessibleWorkspaceSlugs(auth: AuthContext): string[] | null {
  if (!auth.authenticated || auth.requires2fa) return [];
  if (isInternalSuperAdmin(auth)) return null; // null = unrestricted (all workspaces)
  if (auth.kind === "trusted-proxy") {
    return auth.activeWorkspaceSlug ? [auth.activeWorkspaceSlug] : [];
  }
  if (auth.kind === "api-key") {
    return auth.apiKeyWorkspaceSlug ? [auth.apiKeyWorkspaceSlug] : null;
  }
  if (auth.kind === "session") {
    return (auth.memberships ?? []).map((m) => m.workspace_slug);
  }
  return [];
}

export type CapabilityName =
  | "canUseReelcraftStudio"
  | "canManageMediaLibrary"
  | "canOverrideCloudGpu"
  | "canApproveMedia";

function mapCapabilityFlag(caps: StudioCapabilities, cap: CapabilityName): boolean {
  switch (cap) {
    case "canUseReelcraftStudio":
      return caps.useStudio;
    case "canManageMediaLibrary":
      return caps.manageMediaLibrary;
    case "canOverrideCloudGpu":
      return caps.overrideCloudGpu;
    case "canApproveMedia":
      return caps.approveMedia;
  }
}

export function isWorkspaceOwner(auth: AuthContext, workspaceSlug: string): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind === "bearer" || auth.kind === "dev-bypass" || auth.kind === "cf-access") return true;
  if (auth.kind === "session" && auth.isPlatformAdmin) return true;
  if (auth.kind === "trusted-proxy" && auth.isPlatformAdmin) return true;
  if (auth.kind === "session") {
    return Boolean(auth.memberships?.some((m) => m.workspace_slug === workspaceSlug && m.role === "owner"));
  }
  return false;
}

export function hasApiKeyReadScope(
  auth: AuthContext,
  scope: "studio" | "media" | "render" | "insights",
  workspaceSlug?: string,
): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind !== "api-key") return true;
  if (workspaceSlug && auth.apiKeyWorkspaceSlug && auth.apiKeyWorkspaceSlug !== workspaceSlug) {
    return false;
  }
  const scopes = new Set(auth.apiKeyScopes ?? []);
  if (scopes.has("*") || scopes.has("admin")) return true;
  if (scope === "insights") return scopes.has("insights") || scopes.has("studio");
  if (scope === "media") return scopes.has("media") || scopes.has("studio");
  if (scope === "render") return scopes.has("render") || scopes.has("studio");
  return scopes.has("studio") || scopes.has("render");
}

export function hasCapability(auth: AuthContext, cap: CapabilityName, workspaceSlug?: string): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind === "bearer" || auth.kind === "dev-bypass" || auth.kind === "cf-access") return true;
  // IMPORTANT: Check API key scopes BEFORE any isPlatformAdmin shortcut so global API keys still obey scopes!
  if (auth.kind === "api-key") {
    if (workspaceSlug && auth.apiKeyWorkspaceSlug && auth.apiKeyWorkspaceSlug !== workspaceSlug) {
      return false;
    }
    const scopes = new Set(auth.apiKeyScopes ?? []);
    if (scopes.has("*") || scopes.has("admin")) return true;
    if (cap === "canUseReelcraftStudio") return scopes.has("studio") || scopes.has("render");
    if (cap === "canManageMediaLibrary") return scopes.has("media") || scopes.has("studio");
    if (cap === "canOverrideCloudGpu") return scopes.has("cloud_gpu");
    if (cap === "canApproveMedia") return scopes.has("approve") || scopes.has("render");
    return false;
  }
  if (auth.isPlatformAdmin) return true;
  if (auth.kind === "trusted-proxy" && auth.capabilities) {
    if (workspaceSlug && auth.activeWorkspaceSlug !== workspaceSlug) return false;
    return mapCapabilityFlag(auth.capabilities, cap);
  }
  if (auth.kind === "session") {
    const targetSlug = workspaceSlug ?? auth.activeWorkspaceSlug;
    if (!targetSlug) return false;
    const member = auth.memberships?.find((m) => m.workspace_slug === targetSlug);
    if (!member) return false;
    if (member.role === "owner") return true;
    switch (cap) {
      case "canUseReelcraftStudio":
        return Boolean(member.can_use_studio);
      case "canManageMediaLibrary":
        return Boolean(member.can_manage_media_library);
      case "canOverrideCloudGpu":
        return Boolean(member.can_override_cloud_gpu);
      case "canApproveMedia":
        return Boolean(member.can_approve_media);
    }
  }
  return false;
}
