import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import contact_sheet


PRESETS_DIR = Path(__file__).resolve().parent


class TestBlenderPresetsAndContactSheet(unittest.TestCase):
    def test_presets_valid_json_and_required_fields(self) -> None:
        required = {"engine", "device", "samples", "colorTransform", "width", "height", "fps", "preset", "qa"}
        preset_files = sorted(
            pf for pf in PRESETS_DIR.glob("*.json")
            if not pf.name.startswith("pronunciation-lexicon")
        )
        self.assertGreaterEqual(len(preset_files), 3)
        for pf in preset_files:
            data = json.loads(pf.read_text(encoding="utf-8"))
            self.assertTrue(required.issubset(data.keys()), f"Missing keys in {pf.name}")
            self.assertEqual(data["colorTransform"], "AgX")
            self.assertEqual(data["qa"]["contactSheetCellWidth"], 512)

        lexicon_path = PRESETS_DIR / "pronunciation-lexicon.example.json"
        lexicon = json.loads(lexicon_path.read_text(encoding="utf-8"))
        self.assertIn("entries", lexicon)
        self.assertGreaterEqual(len(lexicon["entries"]), 1)

    def test_pick_keyframe_paths(self) -> None:
        frames = [Path(f"frame_{i:04d}.png") for i in range(1, 101)]
        picked = contact_sheet.pick_keyframe_paths(frames)
        self.assertEqual([p.name for p in picked], ["frame_0001.png", "frame_0034.png", "frame_0066.png", "frame_0100.png"])

        single = [Path("frame_0001.png")]
        self.assertEqual(len(contact_sheet.pick_keyframe_paths(single)), 4)

    def test_generate_real_contact_sheet_with_ffmpeg(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            # Generate 4 tiny synthetic PNG frames using ffmpeg
            colors = ["red", "green", "blue", "yellow"]
            for i, col in enumerate(colors, 1):
                subprocess.run(
                    ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", f"color=c={col}:s=64x64:d=0.1", "-frames:v", "1", str(td / f"frame_{i:04d}.png")],
                    check=True,
                )
            out_png = td / "contact_sheet.png"
            keyframes = contact_sheet.pick_keyframe_paths(sorted(td.glob("frame_*.png")))
            cmd = contact_sheet.build_ffmpeg_contact_sheet_cmd(keyframes, out_png, cell_width=128)
            subprocess.run(cmd, check=True)
            self.assertTrue(out_png.is_file())
            self.assertGreater(out_png.stat().st_size, 256)
            # Verify dimensions via ffprobe (2x2 of 128x128 = 256x256)
            dims = subprocess.check_output(
                ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", str(out_png)],
                text=True,
            ).strip()
            self.assertEqual(dims, "256x256")


if __name__ == "__main__":
    unittest.main()
