import { z } from "zod";
import {
  authenticateRequest,
  canAccessTenant,
  getEnabledAuthModes,
  isInternalSuperAdmin,
  isWorkspaceOwner,
  verifyCsrfForCookieMutation,
  type AuthContext,
} from "./auth.js";
import type { CloudEnv } from "./env.js";
import {
  buildOtpAuthUri,
  buildSessionCookie,
  clearAuthRateLimit,
  constantTimeEqual,
  createGoogleOAuthStartUrl,
  createUserSession,
  createWorkspaceApiKey,
  decryptTotpSecret,
  encryptTotpSecret,
  exchangeGoogleOAuthCallback,
  generateRecoveryCodes,
  generateTotpSecret,
  hashPassword,
  isAuthRateLimited,
  randomTokenHex,
  recordAuthFailure,
  revokeSessionByRequest,
  sanitizeRelativeRedirect,
  sha256Hex,
  verifyPassword,
  verifyTotpCode,
  type UserRow,
} from "./standalone-auth.js";

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

const VALID_API_KEY_SCOPES = new Set(["studio", "media", "render", "insights", "approve", "cloud_gpu"]);

const RegisterSchema = z.object({
  email: z.string().trim().email().max(180),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(120),
  workspaceName: z.string().trim().min(1).max(120).optional(),
  workspaceSlug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/)
    .min(2)
    .max(64)
    .optional(),
});

const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

const WorkspaceCreateSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/)
    .min(2)
    .max(64),
  name: z.string().trim().min(1).max(120),
});

const ApiKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  workspaceSlug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/)
    .nullable()
    .optional(),
  scopes: z.array(z.string().trim().min(1)).min(1).default(["studio", "media", "render", "insights"]),
});

function slugifyName(name: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return clean || "workspace";
}

async function allocateUniqueWorkspaceSlug(env: CloudEnv, baseName: string): Promise<string> {
  const base = slugifyName(baseName);
  const firstCheck = await env.REELCRAFT_DB.prepare(`SELECT slug FROM brand_kits WHERE slug = ?`)
    .bind(base)
    .first<{ slug: string }>();
  if (!firstCheck) return base;
  for (let i = 0; i < 6; i++) {
    const candidate = `${base}-${randomTokenHex(3)}`;
    const exists = await env.REELCRAFT_DB.prepare(`SELECT slug FROM brand_kits WHERE slug = ?`)
      .bind(candidate)
      .first<{ slug: string }>();
    if (!exists) return candidate;
  }
  return `ws-${randomTokenHex(6)}`;
}

/**
 * Creates a brand-new workspace and assigns the creator as `owner`.
 * Refuses to claim or overwrite an existing workspace slug (anti-takeover & anti-escalation).
 */
async function createNewWorkspaceForUser(
  env: CloudEnv,
  params: { slug: string; name: string; userId: string },
): Promise<{ created: boolean }> {
  const existingBrand = await env.REELCRAFT_DB.prepare(`SELECT slug FROM brand_kits WHERE slug = ?`)
    .bind(params.slug)
    .first<{ slug: string }>();
  if (existingBrand) {
    return { created: false };
  }

  const now = new Date().toISOString();
  const defaultBrand = {
    slug: params.slug,
    name: params.name,
    primaryColor: "#0F172A",
    accentColor: "#2563EB",
    backgroundColor: "#111113",
    textColor: "#FFFFFF",
    fontFamily: "Inter, Arial, sans-serif",
    logoSrc: "assets/logo.png",
    whatsappCtaLabel: "Contact via WhatsApp",
  };
  await env.REELCRAFT_DB.prepare(
    `INSERT INTO brand_kits (slug, name, google_drive_folder_id, brand_json, audit_rules_json, updated_at)
     VALUES (?, ?, NULL, ?, '[]', ?)`,
  )
    .bind(params.slug, params.name, JSON.stringify(defaultBrand), now)
    .run();

  await env.REELCRAFT_DB.prepare(
    `INSERT OR IGNORE INTO workspace_members (
      workspace_slug, user_id, role, can_use_studio, can_manage_media_library,
      can_override_cloud_gpu, can_approve_media, created_at
    ) VALUES (?, ?, 'owner', 1, 1, 1, 1, ?)`,
  )
    .bind(params.slug, params.userId, now)
    .run();

  return { created: true };
}

function isJsonContentType(request: Request): boolean {
  const ct = (request.headers.get("Content-Type") ?? "").toLowerCase();
  return ct.includes("application/json");
}

/**
 * Handles `/api/auth/*` (and `/api/v1/auth/*`) routes for standalone authentication:
 * Email/Password, Google OAuth 2.0 PKCE, RFC 6238 TOTP 2FA, workspaces, and API keys.
 * Returns null if pathname is not an auth route.
 */
export async function handleAuthRoutes(
  request: Request,
  env: CloudEnv,
  normalizedPath: string,
  origin: string,
): Promise<Response | null> {
  if (!normalizedPath.startsWith("/api/auth/")) return null;

  const modes = getEnabledAuthModes(env);
  if (!modes.has("standalone")) {
    return json({ error: "Standalone auth is disabled on this deployment" }, 403);
  }

  // --- Public Auth Config ---
  if (request.method === "GET" && normalizedPath === "/api/auth/config") {
    return json({
      standaloneEnabled: true,
      trustedProxyEnabled: modes.has("trusted_proxy") && Boolean(env.STUDIO_PROXY_SECRET),
      googleOAuthEnabled: Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET),
      totpSupported: Boolean(env.TOTP_ENCRYPTION_KEY && env.TOTP_ENCRYPTION_KEY.trim().length >= 16),
      publicSignupEnabled: env.ALLOW_PUBLIC_SIGNUP !== "false",
    });
  }

  // --- Bootstrap Initial Platform Admin (requires dedicated ADMIN_BOOTSTRAP_SECRET) ---
  if (request.method === "POST" && normalizedPath === "/api/auth/bootstrap-admin") {
    if (!isJsonContentType(request)) {
      return json({ error: "Content-Type must be application/json" }, 415);
    }
    const configuredSecret = env.ADMIN_BOOTSTRAP_SECRET?.trim() ?? "";
    if (configuredSecret.length < 16) {
      return json({ error: "Admin bootstrap is not configured on this deployment" }, 503);
    }
    const providedSecret = request.headers.get("X-Admin-Bootstrap-Secret")?.trim() ?? "";
    if (!providedSecret || !(await constantTimeEqual(providedSecret, configuredSecret))) {
      return json({ error: "Invalid admin bootstrap secret" }, 403);
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const parsed = RegisterSchema.safeParse(rawBody);
    if (!parsed.success) {
      return json({ error: "Invalid bootstrap admin input", issues: parsed.error.issues }, 400);
    }

    const existingAdmin = await env.REELCRAFT_DB.prepare(
      `SELECT user_id FROM users WHERE is_platform_admin = 1 LIMIT 1`,
    ).first<{ user_id: string }>();
    if (existingAdmin) {
      return json({ error: "A platform admin already exists" }, 409);
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await env.REELCRAFT_DB.prepare(`SELECT user_id FROM users WHERE email = ?`)
      .bind(email)
      .first<{ user_id: string }>();
    if (existing) {
      return json({ error: "An account with this email already exists" }, 409);
    }

    const wsName = parsed.data.workspaceName || `${parsed.data.displayName} Studio`;
    let wsSlug: string;
    if (parsed.data.workspaceSlug) {
      const existingBrand = await env.REELCRAFT_DB.prepare(`SELECT slug FROM brand_kits WHERE slug = ?`)
        .bind(parsed.data.workspaceSlug)
        .first<{ slug: string }>();
      if (existingBrand) {
        return json({ error: "Workspace slug is already taken" }, 409);
      }
      wsSlug = parsed.data.workspaceSlug;
    } else {
      wsSlug = await allocateUniqueWorkspaceSlug(env, wsName);
    }

    const { hash, salt } = await hashPassword(parsed.data.password);
    const userId = `usr_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `INSERT INTO users (
        user_id, email, display_name, password_hash, password_salt, is_platform_admin, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
      .bind(userId, email, parsed.data.displayName, hash, salt, now, now)
      .run();

    const wsRes = await createNewWorkspaceForUser(env, { slug: wsSlug, name: wsName, userId });
    if (!wsRes.created) {
      wsSlug = await allocateUniqueWorkspaceSlug(env, `${wsName}-${randomTokenHex(2)}`);
      await createNewWorkspaceForUser(env, { slug: wsSlug, name: wsName, userId });
    }

    const session = await createUserSession(env, {
      userId,
      activeWorkspaceSlug: wsSlug,
      totpVerified: true,
    });

    return json(
      {
        ok: true,
        user: {
          userId,
          email,
          displayName: parsed.data.displayName,
          isPlatformAdmin: true,
          totpEnabled: false,
        },
        activeWorkspaceSlug: wsSlug,
      },
      201,
      { "Set-Cookie": buildSessionCookie(session.rawToken, request.url) },
    );
  }

  // --- Register (Email + Password) ---
  if (request.method === "POST" && normalizedPath === "/api/auth/register") {
    if (!isJsonContentType(request)) {
      return json({ error: "Content-Type must be application/json" }, 415);
    }
    if (env.ALLOW_PUBLIC_SIGNUP === "false") {
      return json({ error: "Public registration is disabled on this deployment" }, 403);
    }
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const parsed = RegisterSchema.safeParse(rawBody);
    if (!parsed.success) {
      return json({ error: "Invalid registration input", issues: parsed.error.issues }, 400);
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await env.REELCRAFT_DB.prepare(`SELECT user_id FROM users WHERE email = ?`)
      .bind(email)
      .first<{ user_id: string }>();
    if (existing) {
      return json({ error: "An account with this email already exists" }, 409);
    }

    // Check explicit workspaceSlug availability BEFORE creating user (anti-takeover)
    const wsName = parsed.data.workspaceName || `${parsed.data.displayName} Studio`;
    let wsSlug: string;
    if (parsed.data.workspaceSlug) {
      const existingBrand = await env.REELCRAFT_DB.prepare(`SELECT slug FROM brand_kits WHERE slug = ?`)
        .bind(parsed.data.workspaceSlug)
        .first<{ slug: string }>();
      if (existingBrand) {
        return json({ error: "Workspace slug is already taken" }, 409);
      }
      wsSlug = parsed.data.workspaceSlug;
    } else {
      wsSlug = await allocateUniqueWorkspaceSlug(env, wsName);
    }

    const { hash, salt } = await hashPassword(parsed.data.password);
    const userId = `usr_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `INSERT INTO users (
        user_id, email, display_name, password_hash, password_salt, is_platform_admin, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    )
      .bind(userId, email, parsed.data.displayName, hash, salt, now, now)
      .run();

    const wsRes = await createNewWorkspaceForUser(env, { slug: wsSlug, name: wsName, userId });
    if (!wsRes.created) {
      // Fallback if a concurrent registration grabbed the auto-allocated slug
      wsSlug = await allocateUniqueWorkspaceSlug(env, `${wsName}-${randomTokenHex(2)}`);
      await createNewWorkspaceForUser(env, { slug: wsSlug, name: wsName, userId });
    }

    const session = await createUserSession(env, {
      userId,
      activeWorkspaceSlug: wsSlug,
      totpVerified: true,
    });

    return json(
      {
        ok: true,
        user: {
          userId,
          email,
          displayName: parsed.data.displayName,
          isPlatformAdmin: false,
          totpEnabled: false,
        },
        activeWorkspaceSlug: wsSlug,
      },
      201,
      { "Set-Cookie": buildSessionCookie(session.rawToken, request.url) },
    );
  }

  // --- Login (Email + Password) ---
  if (request.method === "POST" && normalizedPath === "/api/auth/login") {
    if (!isJsonContentType(request)) {
      return json({ error: "Content-Type must be application/json" }, 415);
    }
    const parsed = LoginSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return json({ error: "Invalid email or password format" }, 400);
    }
    const email = parsed.data.email.toLowerCase();
    const rateKey = `login:${email}`;
    if (await isAuthRateLimited(env, rateKey)) {
      return json({ error: "Too many failed login attempts. Try again later." }, 429);
    }

    const user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE email = ?`)
      .bind(email)
      .first<UserRow>();
    if (!user || !user.password_hash || !user.password_salt) {
      await recordAuthFailure(env, rateKey);
      return json({ error: "Invalid email or password" }, 401);
    }
    const validPw = await verifyPassword(parsed.data.password, user.password_hash, user.password_salt);
    if (!validPw) {
      await recordAuthFailure(env, rateKey);
      return json({ error: "Invalid email or password" }, 401);
    }
    await clearAuthRateLimit(env, rateKey);

    const membership = await env.REELCRAFT_DB.prepare(
      `SELECT workspace_slug FROM workspace_members WHERE user_id = ? ORDER BY created_at ASC LIMIT 1`,
    )
      .bind(user.user_id)
      .first<{ workspace_slug: string }>();

    const requires2fa = Boolean(user.totp_enabled);
    const session = await createUserSession(env, {
      userId: user.user_id,
      activeWorkspaceSlug: membership?.workspace_slug ?? null,
      totpVerified: !requires2fa,
    });

    return json(
      {
        ok: true,
        requires2fa,
        user: {
          userId: user.user_id,
          email: user.email,
          displayName: user.display_name,
          isPlatformAdmin: Boolean(user.is_platform_admin),
          totpEnabled: Boolean(user.totp_enabled),
        },
        activeWorkspaceSlug: membership?.workspace_slug ?? null,
      },
      200,
      { "Set-Cookie": buildSessionCookie(session.rawToken, request.url) },
    );
  }

  // --- Logout (cookie mutation: CSRF enforced) ---
  if (request.method === "POST" && normalizedPath === "/api/auth/logout") {
    const csrf = verifyCsrfForCookieMutation(request, origin);
    if (!csrf.valid) {
      return json({ error: "CSRF validation failed", reason: csrf.reason }, 403);
    }
    await revokeSessionByRequest(request, env);
    return json({ ok: true }, 200, { "Set-Cookie": buildSessionCookie("", request.url, true) });
  }

  // --- Google OAuth 2.0 Start ---
  if (request.method === "GET" && normalizedPath === "/api/auth/google/start") {
    if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) {
      return json({ error: "Google OAuth is not configured on this deployment" }, 501);
    }
    const url = new URL(request.url);
    const redirectTo = sanitizeRelativeRedirect(url.searchParams.get("next"));
    const { authUrl } = await createGoogleOAuthStartUrl(env, origin, redirectTo);
    return Response.redirect(authUrl, 302);
  }

  // --- Google OAuth 2.0 Callback ---
  if (request.method === "GET" && normalizedPath === "/api/auth/google/callback") {
    const url = new URL(request.url);
    const code = url.searchParams.get("code")?.trim();
    const state = url.searchParams.get("state")?.trim();
    if (!code || !state) {
      return json({ error: "Missing code or state parameter" }, 400);
    }
    try {
      const { user, redirectTo, activeWorkspaceSlug } = await exchangeGoogleOAuthCallback(
        env,
        origin,
        code,
        state,
      );
      let wsSlug = activeWorkspaceSlug;
      if (!wsSlug) {
        wsSlug = await allocateUniqueWorkspaceSlug(env, `${user.display_name}-studio`);
        await createNewWorkspaceForUser(env, {
          slug: wsSlug,
          name: `${user.display_name} Studio`,
          userId: user.user_id,
        });
      }
      const requires2fa = Boolean(user.totp_enabled);
      const session = await createUserSession(env, {
        userId: user.user_id,
        activeWorkspaceSlug: wsSlug,
        totpVerified: !requires2fa,
      });
      const safePath = sanitizeRelativeRedirect(redirectTo);
      const dest = `${origin.replace(/\/+$/, "")}${safePath}`;
      return new Response(null, {
        status: 302,
        headers: {
          Location: dest,
          "Set-Cookie": buildSessionCookie(session.rawToken, request.url),
        },
      });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Google OAuth callback failed" }, 400);
    }
  }

  // --- Authenticated Standalone Session Routes below ---
  const auth: AuthContext = await authenticateRequest(request, env);
  if (!auth.authenticated || auth.kind !== "session" || !auth.userId || !auth.sessionId) {
    return json({ error: "Standalone session authentication required" }, 401);
  }

  // Enforce CSRF on all state-changing standalone session auth routes
  const csrf = verifyCsrfForCookieMutation(request, origin);
  if (!csrf.valid) {
    return json({ error: "CSRF validation failed", reason: csrf.reason }, 403);
  }

  // --- Verify Pending 2FA Session ---
  if (request.method === "POST" && normalizedPath === "/api/auth/2fa/verify") {
    const rateKey = `2fa:${auth.userId}`;
    if (await isAuthRateLimited(env, rateKey)) {
      return json({ error: "Too many failed 2FA attempts. Try again later." }, 429);
    }
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const code = (body.code ?? "").trim();
    if (!code) return json({ error: "Verification code is required" }, 400);

    const user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
      .bind(auth.userId)
      .first<UserRow>();
    if (!user || !user.totp_enabled || !user.totp_secret_enc) {
      return json({ error: "2FA is not enabled for this account" }, 400);
    }

    const secret = await decryptTotpSecret(user.totp_secret_enc, env);
    const totpCheck = await verifyTotpCode(secret, code, Date.now(), 1, user.last_totp_step);
    let verified = totpCheck.valid;
    let matchedStep = totpCheck.matchedStep ?? null;

    // Fallback: single-use recovery code
    if (!verified) {
      const recoveryHashes: string[] = JSON.parse(user.totp_recovery_hashes_json || "[]");
      const providedHash = await sha256Hex(code.toUpperCase());
      const matchIdx = recoveryHashes.indexOf(providedHash);
      if (matchIdx !== -1) {
        verified = true;
        recoveryHashes.splice(matchIdx, 1);
        await env.REELCRAFT_DB.prepare(
          `UPDATE users SET totp_recovery_hashes_json = ?, updated_at = ? WHERE user_id = ?`,
        )
          .bind(JSON.stringify(recoveryHashes), new Date().toISOString(), user.user_id)
          .run();
      }
    }

    if (!verified) {
      await recordAuthFailure(env, rateKey);
      return json({ error: "Invalid 2FA or recovery code" }, 401);
    }
    await clearAuthRateLimit(env, rateKey);

    const now = new Date().toISOString();
    if (matchedStep !== null) {
      await env.REELCRAFT_DB.prepare(
        `UPDATE users SET last_totp_step = ?, updated_at = ? WHERE user_id = ?`,
      )
        .bind(matchedStep, now, user.user_id)
        .run();
    }
    await env.REELCRAFT_DB.prepare(
      `UPDATE user_sessions SET totp_verified = 1, last_seen_at = ? WHERE session_id = ?`,
    )
      .bind(now, auth.sessionId)
      .run();

    return json({ ok: true, totpVerified: true });
  }

  // All routes below require a fully 2FA-verified session
  if (auth.requires2fa) {
    return json({ error: "2FA verification required", requires2fa: true }, 403);
  }

  // --- 2FA Setup (writes ONLY to pending columns; refuses if 2FA already active) ---
  if (request.method === "POST" && normalizedPath === "/api/auth/2fa/setup") {
    const user = await env.REELCRAFT_DB.prepare(`SELECT totp_enabled FROM users WHERE user_id = ?`)
      .bind(auth.userId)
      .first<{ totp_enabled: number }>();
    if (user?.totp_enabled) {
      return json({ error: "Disable existing 2FA before configuring a new authenticator" }, 409);
    }

    const secret = generateTotpSecret();
    const recovery = await generateRecoveryCodes(8);
    let encSecret: string;
    try {
      encSecret = await encryptTotpSecret(secret, env);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "2FA encryption key not configured" }, 503);
    }
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `UPDATE users
       SET totp_pending_secret_enc = ?, totp_pending_recovery_hashes_json = ?, updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(encSecret, JSON.stringify(recovery.hashes), now, auth.userId)
      .run();

    const otpauthUri = buildOtpAuthUri({
      issuer: "ReelCraft Studio",
      email: auth.identity || auth.userId,
      secret,
    });
    return json({
      ok: true,
      secret,
      otpauthUri,
      recoveryCodes: recovery.plain,
    });
  }

  // --- 2FA Enable (verifies first TOTP code against pending secret, then promotes to active) ---
  if (request.method === "POST" && normalizedPath === "/api/auth/2fa/enable") {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const code = (body.code ?? "").trim();
    const user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
      .bind(auth.userId)
      .first<UserRow>();
    if (!user || !user.totp_pending_secret_enc) {
      return json({ error: "Run /api/auth/2fa/setup first" }, 400);
    }
    if (user.totp_enabled) {
      return json({ error: "2FA is already enabled" }, 409);
    }
    const secret = await decryptTotpSecret(user.totp_pending_secret_enc, env);
    const check = await verifyTotpCode(secret, code);
    if (!check.valid) {
      return json({ error: "Invalid 6-digit TOTP code" }, 400);
    }
    const now = new Date().toISOString();
    await env.REELCRAFT_DB.prepare(
      `UPDATE users
       SET totp_enabled = 1,
           totp_secret_enc = totp_pending_secret_enc,
           totp_recovery_hashes_json = totp_pending_recovery_hashes_json,
           totp_pending_secret_enc = NULL,
           totp_pending_recovery_hashes_json = '[]',
           last_totp_step = ?,
           updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(check.matchedStep ?? null, now, auth.userId)
      .run();
    await env.REELCRAFT_DB.prepare(
      `UPDATE user_sessions SET totp_verified = 1, last_seen_at = ? WHERE session_id = ?`,
    )
      .bind(now, auth.sessionId)
      .run();
    return json({ ok: true, totpEnabled: true });
  }

  // --- 2FA Disable ---
  if (request.method === "POST" && normalizedPath === "/api/auth/2fa/disable") {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const code = (body.code ?? "").trim();
    const user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
      .bind(auth.userId)
      .first<UserRow>();
    if (!user || !user.totp_enabled || !user.totp_secret_enc) {
      return json({ error: "2FA is not currently enabled" }, 400);
    }
    const secret = await decryptTotpSecret(user.totp_secret_enc, env);
    const check = await verifyTotpCode(secret, code, Date.now(), 1, user.last_totp_step);
    if (!check.valid) {
      return json({ error: "Invalid 6-digit TOTP code" }, 401);
    }
    await env.REELCRAFT_DB.prepare(
      `UPDATE users
       SET totp_enabled = 0,
           totp_secret_enc = NULL,
           totp_recovery_hashes_json = '[]',
           totp_pending_secret_enc = NULL,
           totp_pending_recovery_hashes_json = '[]',
           last_totp_step = NULL,
           updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(new Date().toISOString(), auth.userId)
      .run();
    return json({ ok: true, totpEnabled: false });
  }

  // --- Workspaces List / Create / Switch ---
  if (request.method === "GET" && normalizedPath === "/api/auth/workspaces") {
    const memberships = auth.memberships ?? [];
    return json({
      activeWorkspaceSlug: auth.activeWorkspaceSlug ?? null,
      workspaces: memberships.map((m) => ({
        slug: m.workspace_slug,
        role: m.role,
        capabilities: {
          useStudio: Boolean(m.can_use_studio),
          manageMediaLibrary: Boolean(m.can_manage_media_library),
          overrideCloudGpu: Boolean(m.can_override_cloud_gpu),
          approveMedia: Boolean(m.can_approve_media),
        },
      })),
    });
  }

  if (request.method === "POST" && normalizedPath === "/api/auth/workspaces") {
    const parsed = WorkspaceCreateSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return json({ error: "Invalid workspace payload", issues: parsed.error.issues }, 400);
    }
    const created = await createNewWorkspaceForUser(env, {
      slug: parsed.data.slug,
      name: parsed.data.name,
      userId: auth.userId,
    });
    if (!created.created) {
      return json({ error: "Workspace slug already exists" }, 409);
    }
    await env.REELCRAFT_DB.prepare(
      `UPDATE user_sessions SET active_workspace_slug = ?, last_seen_at = ? WHERE session_id = ?`,
    )
      .bind(parsed.data.slug, new Date().toISOString(), auth.sessionId)
      .run();
    return json({ ok: true, workspace: parsed.data }, 201);
  }

  if (request.method === "POST" && normalizedPath === "/api/auth/workspaces/switch") {
    const body = (await request.json().catch(() => ({}))) as { workspaceSlug?: string };
    const slug = (body.workspaceSlug ?? "").trim();
    if (!slug || !canAccessTenant(auth, slug)) {
      return json({ error: "Workspace access denied" }, 403);
    }
    await env.REELCRAFT_DB.prepare(
      `UPDATE user_sessions SET active_workspace_slug = ?, last_seen_at = ? WHERE session_id = ?`,
    )
      .bind(slug, new Date().toISOString(), auth.sessionId)
      .run();
    return json({ ok: true, activeWorkspaceSlug: slug });
  }

  // --- Workspace API Keys Management (owner or platform admin only) ---
  if (request.method === "GET" && normalizedPath === "/api/auth/api-keys") {
    const targetSlug = auth.activeWorkspaceSlug;
    if (!isInternalSuperAdmin(auth) && (!targetSlug || !isWorkspaceOwner(auth, targetSlug))) {
      return json({ error: "Only workspace owners can manage API keys" }, 403);
    }
    const rows = isInternalSuperAdmin(auth)
      ? await env.REELCRAFT_DB.prepare(
          `SELECT key_id, workspace_slug, name, key_prefix, scopes_json, last_used_at, revoked_at, created_at
           FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 100`,
        ).all()
      : targetSlug
        ? await env.REELCRAFT_DB.prepare(
            `SELECT key_id, workspace_slug, name, key_prefix, scopes_json, last_used_at, revoked_at, created_at
             FROM api_keys WHERE workspace_slug = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 100`,
          )
            .bind(targetSlug)
            .all()
        : { results: [] };
    return json({ apiKeys: rows.results ?? [] });
  }

  if (request.method === "POST" && normalizedPath === "/api/auth/api-keys") {
    const parsed = ApiKeyCreateSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return json({ error: "Invalid API key request", issues: parsed.error.issues }, 400);
    }
    const wsSlug =
      parsed.data.workspaceSlug === undefined ? (auth.activeWorkspaceSlug ?? null) : parsed.data.workspaceSlug;
    if (wsSlug === null) {
      if (!isInternalSuperAdmin(auth)) {
        return json({ error: "Only platform admins can create global API keys" }, 403);
      }
    } else if (!isWorkspaceOwner(auth, wsSlug)) {
      return json({ error: "Only workspace owners can create workspace API keys" }, 403);
    }

    const sanitizedScopes = parsed.data.scopes.filter((s) => VALID_API_KEY_SCOPES.has(s));
    if (sanitizedScopes.length !== parsed.data.scopes.length || sanitizedScopes.length === 0) {
      return json(
        { error: "Invalid scope requested. Allowed scopes: studio, media, render, insights, approve, cloud_gpu" },
        400,
      );
    }

    const created = await createWorkspaceApiKey(env, {
      workspaceSlug: wsSlug,
      name: parsed.data.name,
      scopes: sanitizedScopes,
      createdByUserId: auth.userId,
    });
    return json({ ok: true, ...created, workspaceSlug: wsSlug, name: parsed.data.name, scopes: sanitizedScopes }, 201);
  }

  const revokeKeyMatch = normalizedPath.match(/^\/api\/auth\/api-keys\/([a-zA-Z0-9_-]+)$/);
  if (request.method === "DELETE" && revokeKeyMatch) {
    const keyId = revokeKeyMatch[1];
    const row = await env.REELCRAFT_DB.prepare(
      `SELECT workspace_slug FROM api_keys WHERE key_id = ?`,
    )
      .bind(keyId)
      .first<{ workspace_slug: string | null }>();
    if (!row) return json({ error: "API key not found" }, 404);
    if (row.workspace_slug === null && !isInternalSuperAdmin(auth)) {
      return json({ error: "Forbidden" }, 403);
    }
    if (row.workspace_slug !== null && !isWorkspaceOwner(auth, row.workspace_slug)) {
      return json({ error: "Only workspace owners can revoke workspace API keys" }, 403);
    }
    await env.REELCRAFT_DB.prepare(`UPDATE api_keys SET revoked_at = ? WHERE key_id = ?`)
      .bind(new Date().toISOString(), keyId)
      .run();
    return json({ ok: true, revoked: true });
  }

  return null;
}
