import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "../web/src/components/AppErrorBoundary";

describe("AppErrorBoundary", () => {
  it("renders children when there is no error", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppErrorBoundary,
        null,
        React.createElement("div", null, "Studio Ready"),
      ),
    );
    expect(html).toContain("Studio Ready");
  });

  it("derives error state from thrown Error instances and unknown values", () => {
    expect(AppErrorBoundary.getDerivedStateFromError(new Error("Canvas crash"))).toEqual({
      hasError: true,
      errorMessage: "Canvas crash",
    });

    expect(AppErrorBoundary.getDerivedStateFromError(null)).toEqual({
      hasError: true,
      errorMessage: "Unexpected studio rendering error.",
    });
  });

  it("invokes onError callback in componentDidCatch and renders alert fallback UI", () => {
    const onError = vi.fn();
    const boundary = new AppErrorBoundary({
      children: React.createElement("div", null, "Hidden"),
      onError,
    });
    const boom = new Error("Timeline state corrupted");
    boundary.componentDidCatch(boom, { componentStack: "\n    at TimelineDock" });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(boom, { componentStack: "\n    at TimelineDock" });

    boundary.state = AppErrorBoundary.getDerivedStateFromError(boom);
    const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(fallbackHtml).toContain('role="alert"');
    expect(fallbackHtml).toContain("Timeline state corrupted");
    expect(fallbackHtml).toContain("Muat Ulang");
    expect(fallbackHtml).toContain("Coba Lagi");
  });
});
