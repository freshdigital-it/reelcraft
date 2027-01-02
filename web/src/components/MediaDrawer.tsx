import React, { useEffect, useState } from "react";
import { CheckCircle2, Film, Folder, Layers, Plus, Search, Sparkles } from "lucide-react";
import { studioFetch } from "../api-base";
import type { JobSummary, LocalMediaItem, StockResult } from "../types";
import type { SceneSpec } from "../../../src/types";

interface MediaDrawerProps {
  jobs: JobSummary[];
  activeJobId: string;
  activeClientSlug: string;
  onSelectJob: (jobId: string) => void;
  onAddScene: (scene: SceneSpec) => void;
  onAddOverlay: (kind: "lower-third" | "badge" | "pip-image" | "callout") => void;
}

export const MediaDrawer: React.FC<MediaDrawerProps> = ({
  jobs,
  activeJobId,
  activeClientSlug,
  onSelectJob,
  onAddScene,
  onAddOverlay,
}) => {
  const [tab, setTab] = useState<"jobs" | "local" | "stock" | "motion">("jobs");
  const [dirStack, setDirStack] = useState<string[]>([]);
  const [mediaSource, setMediaSource] = useState<"local" | "gdrive">("local");
  const [localItems, setLocalItems] = useState<LocalMediaItem[]>([]);
  const [rootAvailable, setRootAvailable] = useState(true);
  const localDir = dirStack[dirStack.length - 1] ?? "";

  const [stockQuery, setStockQuery] = useState("car detailing");
  const [stockKind, setStockKind] = useState<"video" | "photo">("video");
  const [stockResults, setStockResults] = useState<StockResult[]>([]);
  const [stockProviders, setStockProviders] = useState<string[]>([]);
  const [searchingStock, setSearchingStock] = useState(false);

  useEffect(() => {
    setDirStack([]);
  }, [activeClientSlug]);

  useEffect(() => {
    if (tab !== "local") return;
    const qs = new URLSearchParams();
    if (localDir) qs.set("dir", localDir);
    if (activeClientSlug) qs.set("client", activeClientSlug);
    studioFetch(`/api/local-media?${qs.toString()}`)
      .then((r) => r.json() as Promise<{ items?: LocalMediaItem[]; rootAvailable?: boolean; source?: string }>)
      .then((d) => {
        setLocalItems(d.items ?? []);
        setRootAvailable(Boolean(d.rootAvailable));
        setMediaSource(d.source === "gdrive" ? "gdrive" : "local");
      })
      .catch(() => setLocalItems([]));
  }, [tab, localDir, activeClientSlug]);

  const runStockSearch = async () => {
    setSearchingStock(true);
    try {
      const r = await studioFetch(`/api/stock?q=${encodeURIComponent(stockQuery)}&kind=${stockKind}`);
      const d = (await r.json()) as { results?: StockResult[]; configuredProviders?: string[] };
      setStockResults(d.results ?? []);
      setStockProviders(d.configuredProviders ?? []);
    } finally {
      setSearchingStock(false);
    }
  };

  const attachStockToScene = async (item: StockResult) => {
    const r = await studioFetch(`/api/jobs/${activeJobId}/download-stock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: item.downloadUrl, id: item.id }),
    });
    const d = (await r.json()) as { localPath?: string };
    if (d.localPath) {
      onAddScene({
        id: `sc-${Date.now()}`,
        type: item.kind === "video" ? "footage" : "image-pan",
        durationSec: 3.5,
        mediaSrc: d.localPath,
        clipStartSec: 0,
        secondaryClipStartSec: 0,
        transition: "fade",
        panDirection: "in",
      });
    }
  };

  return (
    <aside className="panel panel-left">
      <div className="panel-tabs">
        <button type="button" className={`tab-btn ${tab === "jobs" ? "active" : ""}`} onClick={() => setTab("jobs")}>
          <Film size={14} /> Jobs
        </button>
        <button type="button" className={`tab-btn ${tab === "local" ? "active" : ""}`} onClick={() => setTab("local")}>
          <Folder size={14} /> Klien
        </button>
        <button type="button" className={`tab-btn ${tab === "stock" ? "active" : ""}`} onClick={() => setTab("stock")}>
          <Search size={14} /> Stock
        </button>
        <button type="button" className={`tab-btn ${tab === "motion" ? "active" : ""}`} onClick={() => setTab("motion")}>
          <Sparkles size={14} /> Motion
        </button>
      </div>

      <div className="panel-body">
        {tab === "jobs" &&
          jobs.map((j) => (
            <button
              key={j.jobId}
              type="button"
              className={`list-item ${j.jobId === activeJobId ? "active" : ""}`}
              onClick={() => onSelectJob(j.jobId)}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, width: "100%" }}>
                <span style={{ fontWeight: 700, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{j.jobId}</span>
                {j.approved ? (
                  <span className="pill pill-pass">
                    <CheckCircle2 size={11} /> Approved
                  </span>
                ) : j.renderState.status === "waiting_for_runner" ? (
                  <span className="pill pill-hold">HOLD</span>
                ) : j.qcReport?.passed ? (
                  <span className="pill pill-pass">QC Pass</span>
                ) : (
                  <span className="pill">Draft</span>
                )}
              </div>
              <div className="tabular" style={{ display: "flex", gap: 8, fontSize: 11, color: "var(--muted)" }}>
                <span>{(j.spec?.client as string) ?? "-"}</span>
                {j.qcReport ? <span>{j.qcReport.integratedLufs} LUFS</span> : null}
              </div>
            </button>
          ))}

        {tab === "local" && (
          <>
            {dirStack.length > 0 ? (
              <button
                type="button"
                className="btn"
                onClick={() => setDirStack((prev) => prev.slice(0, -1))}
              >
                .. / Kembali
              </button>
            ) : null}
            {!rootAvailable ? (
              <div style={{ color: "var(--muted)", fontSize: 12 }}>
                {mediaSource === "gdrive"
                  ? "Folder Google Drive klien belum dipetakan di Brand Kit."
                  : "Folder Content Creation lokal tidak terdeteksi di host ini."}
              </div>
            ) : null}
            {localItems.map((item) => (
              <div
                key={item.path}
                className="list-item"
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "8px 10px" }}
              >
                <button
                  type="button"
                  style={{ display: "flex", alignItems: "center", gap: 8, overflow: "hidden", textAlign: "left", flex: 1 }}
                  onClick={() => {
                    if (item.isDir) setDirStack((prev) => [...prev, item.relPath]);
                  }}
                >
                  {item.isDir ? (
                    <Folder size={14} style={{ color: "var(--primary)" }} />
                  ) : (
                    <Film size={14} style={{ color: "var(--muted)" }} />
                  )}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
                </button>
                {item.isMedia ? (
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 24, padding: "0 8px" }}
                    aria-label={`Tambahkan media ${item.name}`}
                    onClick={() =>
                      onAddScene({
                        id: `sc-${Date.now()}`,
                        type: /\.(jpg|jpeg|png|webp)$/i.test(item.name) ? "image-pan" : "footage",
                        durationSec: 3.5,
                        mediaSrc: item.path,
                        clipStartSec: 0,
                        secondaryClipStartSec: 0,
                        transition: "fade",
                        panDirection: "in",
                      })
                    }
                  >
                    <Plus size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ))}
          </>
        )}

        {tab === "stock" && (
          <>
            <div className="row-2">
              <input
                className="input"
                value={stockQuery}
                onChange={(e) => setStockQuery(e.target.value)}
                placeholder="Cari video/foto..."
              />
              <select
                className="select"
                value={stockKind}
                onChange={(e) => setStockKind(e.target.value as "video" | "photo")}
              >
                <option value="video">Video</option>
                <option value="photo">Photo</option>
              </select>
            </div>
            <button type="button" className="btn btn-primary" onClick={runStockSearch} disabled={searchingStock}>
              <Search size={13} /> {searchingStock ? "Mencari..." : "Cari Stock Gratis"}
            </button>
            {stockProviders.length === 0 && stockResults.length === 0 ? (
              <div style={{ fontSize: 11, color: "var(--muted)" }}>
                Isi `PEXELS_API_KEY` atau `PIXABAY_API_KEY` di `.env` untuk mengaktifkan pencarian langsung.
              </div>
            ) : null}
            {stockResults.map((st) => (
              <div key={st.id} className="list-item" style={{ padding: 8 }}>
                {st.previewUrl ? (
                  <img
                    src={st.previewUrl}
                    alt={st.title}
                    style={{ width: "100%", height: 96, objectFit: "cover", borderRadius: 6 }}
                  />
                ) : null}
                <div style={{ fontSize: 11, fontWeight: 600 }}>{st.title}</div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="pill">{st.provider}</span>
                  <button type="button" className="btn" style={{ height: 26 }} onClick={() => attachStockToScene(st)}>
                    <Plus size={12} /> Pakai
                  </button>
                </div>
              </div>
            ))}
          </>
        )}

        {tab === "motion" && (
          <>
            <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>Scene Templates</div>
            {(
              [
                ["motion-card", "Motion Card", "Kartu spesifikasi & garansi"],
                ["kinetic-text", "Kinetic Typography", "Teks besar beranimasi"],
                ["split-screen", "Split Screen", "Dua visual atas-bawah"],
                ["before-after", "Before / After", "Transisi wipe perbandingan"],
              ] as const
            ).map(([type, label]) => (
              <button
                key={type}
                type="button"
                className="list-item"
                onClick={() =>
                  onAddScene({
                    id: `sc-${Date.now()}`,
                    type,
                    durationSec: 3.0,
                    clipStartSec: 0,
                    secondaryClipStartSec: 0,
                    headline: label,
                    badge: type === "motion-card" ? "HIGHLIGHT" : undefined,
                    transition: "slide-left",
                    panDirection: "in",
                  })
                }
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                  <span style={{ fontWeight: 600 }}>{label}</span>
                  <Plus size={14} style={{ color: "var(--primary)" }} />
                </div>
              </button>
            ))}

            <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", marginTop: 8 }}>Overlay Layers</div>
            {(["lower-third", "badge", "pip-image", "callout"] as const).map((kind) => (
              <button key={kind} type="button" className="list-item" onClick={() => onAddOverlay(kind)}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                    <Layers size={13} style={{ color: "var(--primary)" }} /> {kind}
                  </span>
                  <Plus size={14} style={{ color: "var(--primary)" }} />
                </div>
              </button>
            ))}
          </>
        )}
      </div>
    </aside>
  );
};
