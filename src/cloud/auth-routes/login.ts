import { z } from "zod";
import { verifyCsrfForCookieMutation, type AuthMode } from "../auth.js";
import type { CloudEnv } from "../env.js";
import {
  buildSessionCookie,
  clearAuthRateLimit,
  constantTimeEqual,
  createUserSession,
  hashPassword,
  isAuthRateLimited,
  randomTokenHex,
  recordAuthFailure,
  revokeSessionByRequest,
  verifyPassword,
  type UserRow,
} from "../standalone-auth.js";
import {
  allocateUniqueWorkspaceSlug,
  createNewWorkspaceForUser,
  isJsonContentType,
  json,
} from "./session.js";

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

/**
 * Handles public config, admin bootstrap, email/password register/login, and logout.
 */
export async function handlePublicLoginRoutes(
  request: Request,
  env: CloudEnv,
  normalizedPath: string,
  origin: string,
  modes: Set<AuthMode>,
): Promise<Response | null> {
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

  return null;
}
