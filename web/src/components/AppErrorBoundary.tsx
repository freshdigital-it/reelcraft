import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

export interface AppErrorBoundaryProps {
  children: React.ReactNode;
  onError?: (error: Error, info: React.ErrorInfo) => void;
}

export interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    const message =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : "Unexpected studio rendering error.";
    return {
      hasError: true,
      errorMessage: message,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    if (this.props.onError) {
      this.props.onError(error, info);
      return;
    }
    console.error("[ReelCraft] Unhandled UI error:", error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: "" });
  };

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <main
        role="alert"
        aria-live="assertive"
        className="flex min-h-screen w-full items-center justify-center bg-bg px-6 py-10 text-text"
      >
        <section className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-surface p-6 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-danger-border bg-danger-bg text-danger">
              <AlertTriangle size={18} aria-hidden="true" />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <h1 className="text-base font-bold tracking-tight text-text">
                Terjadi kendala pada tampilan Studio
              </h1>
              <p className="text-xs leading-relaxed text-muted">
                Sesi kerja Anda tetap aman. Muat ulang halaman atau coba pulihkan tampilan.
              </p>
            </div>
          </div>

          {this.state.errorMessage ? (
            <div className="rounded-lg border border-danger-border bg-danger-bg px-3 py-2 font-mono text-xs text-danger break-words">
              {this.state.errorMessage}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center justify-center rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-text transition hover:border-border-strong"
            >
              Coba Lagi
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-fg transition hover:bg-primary-hover"
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>Muat Ulang</span>
            </button>
          </div>
        </section>
      </main>
    );
  }
}
