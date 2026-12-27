import React, { useEffect, useRef, useState } from "react";
import { Check, Copy, KeyRound, LogOut, Plus, ShieldCheck, Trash2, X } from "lucide-react";
import { studioFetch } from "../api-base";
import type { StudioSessionMe } from "../types";

interface AccountModalProps {
  session: StudioSessionMe;
  onClose: () => void;
  onSessionUpdated: () => void;
  onLoggedOut?: () => void;
}

interface ApiKeyRow {
  key_id: string;
  workspace_slug: string | null;
  name: string;
  key_prefix: string;
  created_at: string;
  last_used_at: string | null;
}

export const AccountModal: React.FC<AccountModalProps> = ({
  session,
  onClose,
  onSessionUpdated,
  onLoggedOut,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauthUri: string;
    recoveryCodes: string[];
  } | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [apiKeys, setApiKeys] = useState<ApiKeyRow[]>([]);
  const [newKeyName, setNewKeyName] = useState("");
  const [createdRawKey, setCreatedRawKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const copyWithFeedback = async (id: string, value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const loadApiKeys = async () => {
    const res = await studioFetch("/api/auth/api-keys");
    if (res.ok) {
      const data = (await res.json()) as { apiKeys?: ApiKeyRow[] };
      setApiKeys(data.apiKeys ?? []);
    }
  };

  useEffect(() => {
    void loadApiKeys();
  }, []);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const container = dialogRef.current;
    const focusSelector =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "Tab" && container) {
        const focusables = Array.from(container.querySelectorAll<HTMLElement>(focusSelector)).filter(
          (el) => el.offsetParent !== null,
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  const start2faSetup = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await studioFetch("/api/auth/2fa/setup", { method: "POST" });
    const data = (await res.json().catch(() => ({}))) as {
      secret?: string;
      otpauthUri?: string;
      recoveryCodes?: string[];
      error?: string;
    };
    if (!res.ok || !data.secret || !data.otpauthUri) {
      setErrorMsg(data.error || "Failed to start 2FA setup.");
      return;
    }
    setTotpSetup({
      secret: data.secret,
      otpauthUri: data.otpauthUri,
      recoveryCodes: data.recoveryCodes ?? [],
    });
  };

  const confirm2faEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const res = await studioFetch("/api/auth/2fa/enable", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: totpCode }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok) {
      setErrorMsg(data.error || "Invalid 6-digit code.");
      return;
    }
    setTotpSetup(null);
    setTotpCode("");
    setStatusMsg("2FA TOTP enabled.");
    onSessionUpdated();
  };

  const disable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const res = await studioFetch("/api/auth/2fa/disable", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: totpCode }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok) {
      setErrorMsg(data.error || "Invalid 6-digit code.");
      return;
    }
    setTotpCode("");
    setStatusMsg("2FA TOTP disabled.");
    onSessionUpdated();
  };

  const createApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    setErrorMsg(null);
    const res = await studioFetch("/api/auth/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newKeyName.trim(),
        workspaceSlug: session.workspaceSlug || session.tenantSlug,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { rawKey?: string; error?: string };
    if (!res.ok || !data.rawKey) {
      setErrorMsg(data.error || "Failed to create API key.");
      return;
    }
    setCreatedRawKey(data.rawKey);
    setNewKeyName("");
    void loadApiKeys();
  };

  const revokeApiKey = async (keyId: string) => {
    const res = await studioFetch(`/api/auth/api-keys/${encodeURIComponent(keyId)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      void loadApiKeys();
    }
  };

  const logout = async () => {
    await studioFetch("/api/auth/logout", { method: "POST" });
    onClose();
    if (onLoggedOut) onLoggedOut();
    else onSessionUpdated();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} className="modal-card account-modal">
        <div className="account-modal-header">
          <h2 id="account-modal-title" className="modal-title">
            Account & Security
          </h2>
          <button type="button" className="btn-icon" aria-label="Close modal" autoFocus onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="account-body">
          <div className="account-identity-row">
            <div>
              <strong>{session.displayName || session.identity}</strong>
              <div className="muted-line">{session.identity}</div>
            </div>
            <button type="button" className="btn" onClick={() => void logout()}>
              <LogOut size={13} aria-hidden="true" /> Sign out
            </button>
          </div>

          {statusMsg ? (
            <div role="status" className="auth-status">
              {statusMsg}
            </div>
          ) : null}
          {errorMsg ? (
            <div role="alert" className="auth-error">
              {errorMsg}
            </div>
          ) : null}

          <section className="account-section">
            <div className="account-section-head">
              <h3>
                <ShieldCheck size={14} aria-hidden="true" /> Two-Factor Authentication (TOTP)
              </h3>
              <span className={`pill ${session.totpEnabled ? "pill-pass" : ""}`}>
                {session.totpEnabled ? "Enabled" : "Off"}
              </span>
            </div>

            {session.totpEnabled ? (
              <form className="auth-form" onSubmit={disable2fa}>
                <div className="auth-field">
                  <label htmlFor="disable-totp-input">Current 6-digit authenticator code</label>
                  <div className="inline-row">
                    <input
                      id="disable-totp-input"
                      className="input tabular"
                      placeholder="123456"
                      autoComplete="one-time-code"
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      required
                    />
                    <button type="submit" className="btn btn-danger">
                      Disable 2FA
                    </button>
                  </div>
                </div>
              </form>
            ) : totpSetup ? (
              <div className="totp-setup-box">
                <div className="totp-secret-line">
                  <span>Secret key</span>
                  <code className="tabular">{totpSetup.secret}</code>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void copyWithFeedback("secret", totpSetup.secret)}
                  >
                    {copiedId === "secret" ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    {copiedId === "secret" ? "Copied" : "Copy"}
                  </button>
                </div>
                <div className="totp-secret-line">
                  <span>Authenticator URI</span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void copyWithFeedback("uri", totpSetup.otpauthUri)}
                  >
                    {copiedId === "uri" ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    {copiedId === "uri" ? "Copied URI" : "Copy otpauth:// URI"}
                  </button>
                </div>
                <div className="totp-recovery-grid">
                  {totpSetup.recoveryCodes.map((c) => (
                    <code key={c} className="tabular">
                      {c}
                    </code>
                  ))}
                </div>
                <form className="auth-form" onSubmit={confirm2faEnable}>
                  <div className="auth-field">
                    <label htmlFor="enable-totp-input">6-digit authenticator code</label>
                    <div className="inline-row">
                      <input
                        id="enable-totp-input"
                        className="input tabular"
                        placeholder="123456"
                        autoComplete="one-time-code"
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value)}
                        required
                      />
                      <button type="submit" className="btn btn-primary">
                        Confirm & Enable
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            ) : (
              <button type="button" className="btn" onClick={() => void start2faSetup()}>
                Set up 2FA TOTP
              </button>
            )}
          </section>

          <section className="account-section">
            <div className="account-section-head">
              <h3>
                <KeyRound size={14} aria-hidden="true" /> Workspace API Keys
              </h3>
            </div>

            {createdRawKey ? (
              <div className="created-key-box">
                <code className="tabular">{createdRawKey}</code>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void copyWithFeedback("apikey", createdRawKey)}
                >
                  {copiedId === "apikey" ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                  {copiedId === "apikey" ? "Copied" : "Copy"}
                </button>
              </div>
            ) : null}

            <form className="auth-form" onSubmit={createApiKey}>
              <div className="auth-field">
                <label htmlFor="new-api-key-name">New API key name</label>
                <div className="inline-row">
                  <input
                    id="new-api-key-name"
                    className="input"
                    placeholder="Host Integration or CI"
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    required
                  />
                  <button type="submit" className="btn btn-primary">
                    <Plus size={13} aria-hidden="true" /> Create
                  </button>
                </div>
              </div>
            </form>

            <div className="api-key-list">
              {apiKeys.length === 0 ? (
                <div className="muted-line">No active workspace API keys.</div>
              ) : (
                apiKeys.map((k) => (
                  <div key={k.key_id} className="api-key-row">
                    <div>
                      <strong>{k.name}</strong>
                      <div className="muted-line tabular">
                        {k.key_prefix}... · {k.workspace_slug || "global"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-icon"
                      aria-label={`Revoke ${k.name}`}
                      onClick={() => void revokeApiKey(k.key_id)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
