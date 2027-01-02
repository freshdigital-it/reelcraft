import React from "react";
import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock, X, XCircle } from "lucide-react";
import type { GateStatus } from "../../../src/types";

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "primary" | "approve" | "danger" | "ghost";
  size?: "sm" | "md" | "lg";
}

export const Button: React.FC<ButtonProps> = ({
  variant = "default",
  size = "md",
  className,
  type = "button",
  ...rest
}) => {
  const sizeClass =
    size === "sm"
      ? "h-7 px-2.5 text-xs gap-1.5"
      : size === "lg"
        ? "h-10 px-4 text-sm gap-2"
        : "h-8 px-3 text-xs gap-1.5";
  const variantClass =
    variant === "primary"
      ? "bg-primary text-primary-fg border-primary hover:bg-primary-hover"
      : variant === "approve"
        ? "bg-success text-white border-success hover:opacity-90"
        : variant === "danger"
          ? "bg-danger-bg text-danger border-danger-border hover:opacity-90"
          : variant === "ghost"
            ? "bg-transparent text-muted border-transparent hover:bg-surface-2 hover:text-text"
            : "bg-surface text-text border-border-strong hover:bg-surface-2";

  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center rounded-md border font-semibold whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer",
        sizeClass,
        variantClass,
        className,
      )}
      {...rest}
    />
  );
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: "neutral" | "primary" | "success" | "warn" | "danger";
}

export const Badge: React.FC<BadgeProps> = ({ tone = "neutral", className, ...rest }) => {
  const toneClass =
    tone === "primary"
      ? "bg-primary-tint text-primary border-primary/30"
      : tone === "success"
        ? "bg-success-bg text-success border-success-border"
        : tone === "warn"
          ? "bg-warn-bg text-warn border-warn-border"
          : tone === "danger"
            ? "bg-danger-bg text-danger border-danger-border"
            : "bg-surface-2 text-muted border-border";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-tight whitespace-nowrap",
        toneClass,
        className,
      )}
      {...rest}
    />
  );
};

export const GateBadge: React.FC<{ status: GateStatus; label?: string }> = ({ status, label }) => {
  if (status === "approved") {
    return (
      <Badge tone="success">
        <CheckCircle2 size={11} aria-hidden="true" />
        <span>{label ?? "Approved"}</span>
      </Badge>
    );
  }
  if (status === "rejected") {
    return (
      <Badge tone="danger">
        <XCircle size={11} aria-hidden="true" />
        <span>{label ?? "Rejected"}</span>
      </Badge>
    );
  }
  if (status === "in_review") {
    return (
      <Badge tone="warn">
        <AlertTriangle size={11} aria-hidden="true" />
        <span>{label ?? "In Review"}</span>
      </Badge>
    );
  }
  return (
    <Badge tone="neutral">
      <Clock size={11} aria-hidden="true" />
      <span>{label ?? "Pending"}</span>
    </Badge>
  );
};

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  interactive?: boolean;
}

export const Card: React.FC<CardProps> = ({ interactive = false, className, ...rest }) => (
  <div
    className={cn(
      "rounded-lg border border-border bg-surface text-text",
      interactive && "transition-colors hover:border-border-strong hover:bg-surface-2 cursor-pointer",
      className,
    )}
    {...rest}
  />
);

export interface KpiCardProps {
  label: string;
  value: string | number;
  meta?: string;
  active?: boolean;
  onClick?: () => void;
}

export const KpiCard: React.FC<KpiCardProps> = ({ label, value, meta, active, onClick }) => {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "group relative flex w-full flex-col items-start gap-1 rounded-lg border px-4 py-3 text-left transition-colors",
        active
          ? "border-primary bg-primary-tint"
          : "border-border bg-surface hover:border-border-strong hover:bg-surface-2",
        onClick && "cursor-pointer",
      )}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">{label}</span>
        {onClick ? (
          <ArrowUpRight
            size={13}
            aria-hidden="true"
            className="text-muted opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
          />
        ) : null}
      </div>
      <div className="text-xl font-bold leading-tight tracking-tight text-text tabular-nums">{value}</div>
      {meta ? <div className="text-[11px] text-muted truncate w-full">{meta}</div> : null}
    </Tag>
  );
};

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
}

export const Input: React.FC<InputProps> = ({ label, error, className, id, ...rest }) => (
  <div className="flex flex-col gap-1">
    {label ? (
      <label htmlFor={id} className="text-[11px] font-semibold text-muted">
        {label}
      </label>
    ) : null}
    <input
      id={id}
      className={cn(
        "h-8 w-full rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text placeholder:text-muted/70",
        error && "border-danger",
        className,
      )}
      {...rest}
    />
    {error ? <span className="text-[11px] text-danger">{error}</span> : null}
  </div>
);

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
}

export const Select: React.FC<SelectProps> = ({ label, className, id, children, ...rest }) => (
  <div className="flex flex-col gap-1">
    {label ? (
      <label htmlFor={id} className="text-[11px] font-semibold text-muted">
        {label}
      </label>
    ) : null}
    <select
      id={id}
      className={cn(
        "h-8 w-full rounded-md border border-border-strong bg-surface px-2 text-xs text-text",
        className,
      )}
      {...rest}
    >
      {children}
    </select>
  </div>
);

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
}

export const Textarea: React.FC<TextareaProps> = ({ label, error, className, id, ...rest }) => (
  <div className="flex flex-col gap-1">
    {label ? (
      <label htmlFor={id} className="text-[11px] font-semibold text-muted">
        {label}
      </label>
    ) : null}
    <textarea
      id={id}
      className={cn(
        "w-full rounded-md border border-border-strong bg-surface px-2.5 py-2 text-xs text-text placeholder:text-muted/70 resize-y",
        error && "border-danger",
        className,
      )}
      {...rest}
    />
    {error ? <span className="text-[11px] text-danger">{error}</span> : null}
  </div>
);

export const Skeleton: React.FC<{ className?: string }> = ({ className }) => (
  <div className={cn("animate-pulse rounded-md bg-surface-3/70", className)} aria-hidden="true" />
);

export const EmptyState: React.FC<{
  title: string;
  action?: React.ReactNode;
}> = ({ title, action }) => (
  <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border-strong bg-surface/50 px-6 py-12 text-center">
    <p className="text-sm font-semibold text-text">{title}</p>
    {action}
  </div>
);

export const ErrorState: React.FC<{
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}> = ({ message, onRetry, retryLabel = "Coba lagi" }) => (
  <div
    role="alert"
    className="flex flex-col items-center justify-center gap-3 rounded-lg border border-danger-border bg-danger-bg px-6 py-10 text-center"
  >
    <AlertTriangle size={20} className="text-danger" aria-hidden="true" />
    <p className="text-xs font-medium text-danger">{message}</p>
    {onRetry ? (
      <Button variant="default" size="sm" onClick={onRetry}>
        {retryLabel}
      </Button>
    ) : null}
  </div>
);

export const Modal: React.FC<{
  open: boolean;
  title: string;
  onClose: () => void;
  disableClose?: boolean;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidthClass?: string;
}> = ({ open, title, onClose, disableClose = false, children, footer, maxWidthClass = "max-w-lg" }) => {
  React.useEffect(() => {
    if (!open || disableClose) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, disableClose, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={() => {
        if (!disableClose) onClose();
      }}
    >
      <div
        className={cn(
          "flex w-full flex-col rounded-xl border border-border-strong bg-surface text-text shadow-xl overflow-hidden",
          maxWidthClass,
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <h2 className="text-sm font-bold text-text">{title}</h2>
          <Button variant="ghost" size="sm" disabled={disableClose} onClick={onClose} aria-label="Tutup">
            <X size={14} aria-hidden="true" />
          </Button>
        </div>
        <div className="max-h-[75vh] overflow-y-auto p-6">{children}</div>
        {footer ? (
          <div className="flex items-center justify-end gap-2 border-t border-border bg-surface-2 px-6 py-3.5">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
};
