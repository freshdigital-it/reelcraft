#!/usr/bin/env python3
"""
Generate a token-efficient 2x2 low-res contact sheet PNG (0%, 33%, 66%, 100%)
from rendered Blender frame PNGs using FFmpeg.
"""

from __future__ import annotations

import argparse
import glob
import os
import subprocess
import sys
from pathlib import Path


def pick_keyframe_paths(frames: list[Path], percentages: tuple[int, ...] = (0, 33, 66, 100)) -> list[Path]:
    """Pick 4 evenly distributed keyframes from a sorted list of frame paths."""
    if not frames:
        raise ValueError("No PNG frames found")
    n = len(frames)
    picked: list[Path] = []
    for pct in percentages:
        idx = round((n - 1) * (pct / 100.0))
        idx = max(0, min(n - 1, idx))
        picked.append(frames[idx])
    return picked


def build_ffmpeg_contact_sheet_cmd(
    keyframes: list[Path],
    output_path: Path,
    cell_width: int = 512,
) -> list[str]:
    """Build an FFmpeg command that tiles 4 keyframe PNGs into a 2x2 grid."""
    if len(keyframes) != 4:
        raise ValueError(f"Expected exactly 4 keyframes, got {len(keyframes)}")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error"]
    for kf in keyframes:
        cmd.extend(["-i", str(kf)])
    filter_complex = (
        f"[0:v]scale={cell_width}:-2[v0];"
        f"[1:v]scale={cell_width}:-2[v1];"
        f"[2:v]scale={cell_width}:-2[v2];"
        f"[3:v]scale={cell_width}:-2[v3];"
        f"[v0][v1]hstack=inputs=2[top];"
        f"[v2][v3]hstack=inputs=2[bot];"
        f"[top][bot]vstack=inputs=2[grid]"
    )
    cmd.extend(["-filter_complex", filter_complex, "-map", "[grid]", "-frames:v", "1", str(output_path)])
    return cmd


def main() -> int:
    parser = argparse.ArgumentParser(description="Build 2x2 low-res contact sheet from rendered PNG frames")
    parser.add_argument("--frames-dir", type=Path, required=True, help="Directory containing frame_*.png")
    parser.add_argument("--pattern", default="frame_*.png", help="Glob pattern inside frames-dir")
    parser.add_argument("--output", type=Path, required=True, help="Output PNG path")
    parser.add_argument("--cell-width", type=int, default=512, help="Width in px of each cell in the 2x2 grid")
    args = parser.parse_args()

    frames = sorted(Path(p) for p in glob.glob(os.path.join(str(args.frames_dir), args.pattern)))
    if not frames:
        print(f"No frames matching '{args.pattern}' in {args.frames_dir}", file=sys.stderr)
        return 1

    keyframes = pick_keyframe_paths(frames)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    cmd = build_ffmpeg_contact_sheet_cmd(keyframes, args.output, cell_width=args.cell_width)
    subprocess.run(cmd, check=True)
    print(f"Wrote 2x2 contact sheet ({args.cell_width}px/cell): {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
