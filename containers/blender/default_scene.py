import json
import math
import os
import sys
import bpy

argv = sys.argv
cfg_path = argv[argv.index("--") + 1]
with open(cfg_path, "r", encoding="utf-8") as f:
    cfg = json.load(f)

scene = bpy.context.scene
eevee_engine = "BLENDER_EEVEE_NEXT" if bpy.app.version >= (4, 2, 0) else "BLENDER_EEVEE"
engine_map = {
    "WORKBENCH": "BLENDER_WORKBENCH",
    "EEVEE": eevee_engine,
    "CYCLES": "CYCLES",
}
scene.render.engine = engine_map.get(cfg.get("engine", "WORKBENCH"), "BLENDER_WORKBENCH")
if scene.render.engine == "CYCLES":
    req_device = cfg.get("device", "CPU")
    if req_device == "METAL":
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = d.type == "METAL"
        scene.cycles.device = "GPU"
    else:
        scene.cycles.device = "CPU"
    scene.cycles.samples = int(cfg.get("samples", 16))
    scene.cycles.use_denoising = True

scene.render.resolution_x = int(cfg.get("width", 1080))
scene.render.resolution_y = int(cfg.get("height", 1920))
scene.render.resolution_percentage = 100
scene.render.fps = int(cfg.get("fps", 30))
scene.render.film_transparent = bool(cfg.get("transparentBg", False))
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA" if scene.render.film_transparent else "RGB"
scene.frame_start = int(cfg.get("frameStart", 1))
scene.frame_end = int(cfg.get("frameEnd", 1))
scene.render.filepath = os.path.join(cfg["outDir"], "frame_")

# Default clean studio turntable cube if launched with --factory-startup
if "Cube" in bpy.data.objects:
    cube = bpy.data.objects["Cube"]
    cube.rotation_euler = (0.0, 0.0, 0.0)
    cube.keyframe_insert(data_path="rotation_euler", frame=scene.frame_start)
    cube.rotation_euler = (0.0, 0.0, math.tau)
    cube.keyframe_insert(data_path="rotation_euler", frame=max(scene.frame_start + 1, scene.frame_end))

# When renderFrames is supplied (e.g. 2x2 contact sheet), render each target keyframe on the full timeline
# in a single Blender startup instead of collapsing frame_start..frame_end.
render_frames = cfg.get("renderFrames")
if isinstance(render_frames, list) and len(render_frames) > 0:
    for raw_frame in render_frames:
        frame_num = int(raw_frame)
        scene.frame_set(frame_num)
        scene.render.filepath = os.path.join(cfg["outDir"], f"frame_{frame_num:04d}.png")
        bpy.ops.render.render(write_still=True)
else:
    bpy.ops.render.render(animation=(scene.frame_end > scene.frame_start), write_still=(scene.frame_end == scene.frame_start))
