import type { DriveTreeFile } from "../gdrive.js";

export interface VisionSegmentAnalysis {
  startSec: number;
  endSec: number;
  shotType: string;
  description: string;
  audioNotes?: string;
  qualityScore: number;
  defects: string[];
  usable: boolean;
}

export interface VisionAssetAnalysis {
  summary: string;
  tags: string[];
  defects: string[];
  usableForOutro: boolean;
  usableForFormats: string[];
  audioType: "speech" | "asmr" | "music" | "ambient" | "silent";
  segments: VisionSegmentAnalysis[];
}

export interface ExistingCatalogChecksum {
  asset_id: string;
  drive_md5: string | null;
  drive_modified_time: string | null;
  index_status: string;
}

/**
 * Pure incremental diff helper: skips Drive files whose md5 or modifiedTime
 * has not changed since the last successful index.
 */
export function selectFilesToIndex(
  driveFiles: DriveTreeFile[],
  existingRows: ExistingCatalogChecksum[],
  force = false,
): DriveTreeFile[] {
  if (force) return driveFiles;
  const byId = new Map(existingRows.map((r) => [r.asset_id, r]));
  return driveFiles.filter((f) => {
    const existing = byId.get(`gdrive:${f.id}`);
    if (!existing || existing.index_status !== "indexed") return true;
    if (f.md5Checksum && existing.drive_md5 && f.md5Checksum !== existing.drive_md5) return true;
    if (f.modifiedTime && existing.drive_modified_time && f.modifiedTime !== existing.drive_modified_time) {
      return true;
    }
    return false;
  });
}
