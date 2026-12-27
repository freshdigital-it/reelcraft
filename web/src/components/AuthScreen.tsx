import React, { useEffect, useState } from "react";
import { Clapperboard, KeyRound, LogOut, ShieldCheck } from "lucide-react";
import { apiUrl, studioFetch } from "../api-base";
import type { StudioAuthConfig } from "../types";

interface AuthScreenProps {
  mode: "login" | "2fa";
  identityEmail?: string;
  onAuthenticated: () => void;
}

const GoogleBrandMark: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.51 5.51 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.57-5.15 3.57-8.65z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.87-3c-1.07.72-2.45 1.15-4.08 1.15-3.14 0-5.8-2.12-6.75-4.97H1.25v3.1A12 12 0 0 0 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.25 14.27a7.2 7.2 0 0 1 0-4.54v-3.1H1.25a12 12 0 0 0 0 10.74l4-3.1z"
    />
    <path
      fill="#EA4335"
      d="M12 4.76c1.76 0 3.35.61 4.6 1.8l3.45-3.45C17.95 1.19 15.23 0 12 0A12 12 0 0 0 1.25 6.63l4 3.1C6.2 6.88 8.86 4.76 12 4.76z"
    />
  </svg>
);

export const AuthScreen: React.FC<AuthScreenProps> = ({ mode, identityEmail, onAuthenticated }) => {
  const [tab, setTab] = useState<"login" | "register">("login");
  const [authConfig, setAuthConfig] = useState<StudioAuthConfig | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await studioFetch("/api/auth/config");
        if (res.ok) {
          setAuthConfig((await res.json()) as StudioAuthConfig);
        }
      } catch {
        // Ignore offline config fetch
      }
    })();
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await studioFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error || "Sign in failed. Check your email and password.");
        return;
      }
      onAuthenticated();
    } finally {
      setSubmitting(false);
    }
  };

  const signupDisabled = authConfig?.publicSignupEnabled === false;

  useEffect(() => {
    if (signupDisabled && tab === "register") {
      setTab("login");
    }
  }, [signupDisabled, tab]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signupDisabled) {
      setError("Public registration is disabled on this deployment. Contact your workspace administrator.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await studioFetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          displayName,
          workspaceName: workspaceName.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error || "Registration failed. Verify all fields.");
        return;
      }
      onAuthenticated();
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await studioFetch("/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: totpCode }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error || "Verification code rejected. Enter a valid 6-digit code or recovery code.");
        return;
      }
      onAuthenticated();
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    await studioFetch("/api/auth/logout", { method: "POST" });
    onAuthenticated();
  };

  const handleTabKeyDown = (e: React.KeyboardEvent) => {
    if (signupDisabled) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      setTab((prev) => (prev === "login" ? "register" : "login"));
      setError(null);
    }
  };

  return (
    <main className="auth-shell">
      <section className="auth-card" aria-labelledby="auth-main-heading">
        <div className="auth-header">
          <div className="brand-mark">
            <Clapperboard size={20} color="var(--primary)" aria-hidden="true" />
            <span>ReelCraft Studio</span>
          </div>
        </div>

        {mode === "2fa" ? (
          <form className="auth-form" onSubmit={handleVerify2fa}>
            <h1 id="auth-main-heading" className="auth-title">
              <ShieldCheck size={18} color="var(--primary)" aria-hidden="true" /> Two-Factor Verification
            </h1>
            {identityEmail ? <div className="auth-meta">{identityEmail}</div> : null}

            <div className="auth-field">
              <label htmlFor="auth-totp-code">Authenticator or recovery code</label>
              <input
                id="auth-totp-code"
                className="input auth-input tabular"
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                placeholder="123456 or ABCD-1234"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                required
              />
            </div>

            {error ? (
              <div role="alert" className="auth-error">
                {error}
              </div>
            ) : null}

            <button type="submit" className="btn btn-primary auth-submit" disabled={submitting}>
              <KeyRound size={14} aria-hidden="true" />
              {submitting ? "Verifying..." : "Verify"}
            </button>

            <button type="button" className="btn auth-submit" onClick={() => void handleLogout()}>
              <LogOut size={14} aria-hidden="true" /> Sign out
            </button>
          </form>
        ) : (
          <>
            <h1 id="auth-main-heading" className="auth-title">
              {tab === "login" ? "Sign in" : "Create account"}
            </h1>

            <div className="auth-tabs" role="tablist" aria-label="Authentication mode" onKeyDown={handleTabKeyDown}>
              <button
                id="auth-tab-login"
                type="button"
                role="tab"
                aria-selected={tab === "login"}
                aria-controls="auth-tabpanel"
                tabIndex={tab === "login" ? 0 : -1}
                className={`auth-tab ${tab === "login" ? "active" : ""}`}
                onClick={() => {
                  setTab("login");
                  setError(null);
                }}
              >
                Sign in
              </button>
              <button
                id="auth-tab-register"
                type="button"
                role="tab"
                aria-selected={tab === "register"}
                aria-controls="auth-tabpanel"
                aria-disabled={signupDisabled}
                disabled={signupDisabled}
                tabIndex={tab === "register" ? 0 : -1}
                className={`auth-tab ${tab === "register" ? "active" : ""}`}
                onClick={() => {
                  if (signupDisabled) return;
                  setTab("register");
                  setError(null);
                }}
              >
                Create account
              </button>
            </div>
            {signupDisabled ? (
              <div role="status" className="auth-meta">
                Public registration is disabled on this workspace. Sign in with an existing account.
              </div>
            ) : null}

            <div
              id="auth-tabpanel"
              role="tabpanel"
              aria-labelledby={tab === "login" ? "auth-tab-login" : "auth-tab-register"}
            >
              <form className="auth-form" onSubmit={tab === "login" ? handleLogin : handleRegister}>
                {tab === "register" ? (
                  <>
                    <div className="auth-field">
                      <label htmlFor="auth-name">Full name</label>
                      <input
                        id="auth-name"
                        className="input auth-input"
                        type="text"
                        autoComplete="name"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        required
                      />
                    </div>
                    <div className="auth-field">
                      <label htmlFor="auth-workspace">Workspace name</label>
                      <input
                        id="auth-workspace"
                        className="input auth-input"
                        type="text"
                        placeholder="My Creative Studio"
                        value={workspaceName}
                        onChange={(e) => setWorkspaceName(e.target.value)}
                      />
                    </div>
                  </>
                ) : null}

                <div className="auth-field">
                  <label htmlFor="auth-email">Email</label>
                  <input
                    id="auth-email"
                    className="input auth-input"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>

                <div className="auth-field">
                  <label htmlFor="auth-password">Password</label>
                  <input
                    id="auth-password"
                    className="input auth-input"
                    type="password"
                    autoComplete={tab === "login" ? "current-password" : "new-password"}
                    minLength={tab === "register" ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>

                {error ? (
                  <div role="alert" className="auth-error">
                    {error}
                  </div>
                ) : null}

                <button type="submit" className="btn btn-primary auth-submit" disabled={submitting}>
                  {submitting
                    ? tab === "login"
                      ? "Signing in..."
                      : "Creating account..."
                    : tab === "login"
                      ? "Sign in"
                      : "Create account"}
                </button>
              </form>
            </div>

            {authConfig?.googleOAuthEnabled ? (
              <>
                <div className="auth-divider">
                  <span>or</span>
                </div>
                <a className="btn auth-google-btn" href={apiUrl("/api/auth/google/start?next=/")}>
                  <GoogleBrandMark />
                  <span>Continue with Google</span>
                </a>
              </>
            ) : null}
          </>
        )}
      </section>
    </main>
  );
};
