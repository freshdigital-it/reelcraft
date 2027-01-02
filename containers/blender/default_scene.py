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
ver = bpy.app.version
# Blender 4.2..4.5 named EEVEE "BLENDER_EEVEE_NEXT"; Blender 5.0+ renamed it back to "BLENDER_EEVEE"
eevee_engine = "BLENDER_EEVEE_NEXT" if (4, 2, 0) <= ver < (5, 0, 0) else "BLENDER_EEVEE"
engine_map = {
    "WORKBENCH": "BLENDER_WORKBENCH",
    "EEVEE": eevee_engine,
    "CYCLES": "CYCLES",
}
scene.render.engine = engine_map.get(cfg.get("engine", "EEVEE"), eevee_engine)

if scene.render.engine == "CYCLES":
    req_device = cfg.get("device", "CPU")
    if req_device == "METAL":
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            prefs.compute_device_type = "METAL"
            if hasattr(prefs, "refresh_devices"):
                prefs.refresh_devices()
            else:
                prefs.get_devices()
            for d in prefs.devices:
                d.use = d.type == "METAL"
            scene.cycles.device = "GPU"
        except Exception:
            scene.cycles.device = "CPU"
    else:
        scene.cycles.device = "CPU"
    scene.cycles.samples = int(cfg.get("samples", 24))
    scene.cycles.use_denoising = True
elif hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
    scene.eevee.taa_render_samples = int(cfg.get("samples", 24))

# Physically accurate color transform (AgX prevents blown-out clearcoat highlights)
preferred_vt = cfg.get("colorTransform", "AgX")
for candidate_vt in [preferred_vt, "AgX", "Filmic", "Standard"]:
    try:
        scene.view_settings.view_transform = candidate_vt
        break
    except Exception:
        continue

scene.render.resolution_x = int(cfg.get("width", 1080))
scene.render.resolution_y = int(cfg.get("height", 1920))
scene.render.resolution_percentage = 100
scene.render.fps = int(cfg.get("fps", 30))
transparent_bg = bool(cfg.get("transparentBg", False))
scene.render.film_transparent = transparent_bg
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA" if transparent_bg else "RGB"
scene.frame_start = int(cfg.get("frameStart", 1))
scene.frame_end = int(cfg.get("frameEnd", 1))
scene.render.filepath = os.path.join(cfg["outDir"], "frame_")

params = cfg.get("params") or {}
preset = cfg.get("preset", "turntable")
model_path = cfg.get("modelPath")
loaded_external_blend = bool(cfg.get("hasSceneBlend", False))


def hex_to_rgba(hex_str, alpha=1.0):
    h = (hex_str or "#BC1F2D").lstrip("#")
    if len(h) != 6:
        return (0.74, 0.12, 0.18, alpha)
    r = pow(int(h[0:2], 16) / 255.0, 2.2)
    g = pow(int(h[2:4], 16) / 255.0, 2.2)
    b = pow(int(h[4:6], 16) / 255.0, 2.2)
    return (r, g, b, alpha)


def make_pbr_material(name, base_rgba, metallic=0.0, roughness=0.2, transmission=0.0, coat=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = base_rgba
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        if "Transmission Weight" in bsdf.inputs:
            bsdf.inputs["Transmission Weight"].default_value = transmission
        elif "Transmission" in bsdf.inputs:
            bsdf.inputs["Transmission"].default_value = transmission
        if "Coat Weight" in bsdf.inputs:
            bsdf.inputs["Coat Weight"].default_value = coat
        elif "Clearcoat" in bsdf.inputs:
            bsdf.inputs["Clearcoat"].default_value = coat
    return mat


def setup_studio_world_and_lights(accent_rgba):
    if not scene.world:
        scene.world = bpy.data.worlds.new("StudioWorld")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.025, 0.027, 0.033, 1.0)
        bg.inputs[1].default_value = 0.8

    # 3-Point Softbox Area Lights (larger soft diffusers eliminate hard specular aliasing on glass/clearcoat)
    lights = [
        ("KeyLight", (3.2, -3.4, 4.4), (math.radians(48), 0, math.radians(42)), 300.0, 5.2, (1.0, 0.98, 0.95)),
        ("FillLight", (-3.5, -2.6, 2.8), (math.radians(58), 0, math.radians(-48)), 130.0, 5.8, (0.88, 0.93, 1.0)),
        ("RimLight", (0.0, 3.8, 3.4), (math.radians(-52), 0, 0), 210.0, 4.2, accent_rgba[:3]),
    ]
    for lname, loc, rot, energy, size, col in lights:
        ldata = bpy.data.lights.new(name=lname, type="AREA")
        ldata.energy = energy
        ldata.size = size
        ldata.color = col
        lobj = bpy.data.objects.new(name=lname, object_data=ldata)
        scene.collection.objects.link(lobj)
        lobj.location = loc
        lobj.rotation_euler = rot


def setup_vertical_camera():
    cam_data = bpy.data.cameras.new("StudioCam")
    cam_data.lens = 55.0
    cam_obj = bpy.data.objects.new("StudioCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, -5.8, 2.45)
    cam_obj.rotation_euler = (math.radians(69.5), 0.0, 0.0)
    scene.camera = cam_obj
    return cam_obj


if not loaded_external_blend:
    # Clear factory startup objects cleanly
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    accent_rgba = hex_to_rgba(params.get("accentHex", "#BC1F2D"))
    setup_studio_world_and_lights(accent_rgba)
    setup_vertical_camera()

    f_start = scene.frame_start
    f_end = max(f_start + 1, scene.frame_end)
    f_mid = int(f_start + (f_end - f_start) * 0.45)

    if model_path and os.path.exists(model_path):
        ext = os.path.splitext(model_path)[1].lower()
        before_objs = set(bpy.data.objects)
        if ext in (".glb", ".gltf"):
            bpy.ops.import_scene.gltf(filepath=model_path)
        elif ext == ".obj":
            if hasattr(bpy.ops.wm, "obj_import"):
                bpy.ops.wm.obj_import(filepath=model_path)
            else:
                bpy.ops.import_scene.obj(filepath=model_path)
        elif ext == ".fbx":
            bpy.ops.import_scene.fbx(filepath=model_path)

        imported = [o for o in bpy.data.objects if o not in before_objs and o.type == "MESH"]
        pivot = bpy.data.objects.new("ModelPivot", None)
        scene.collection.objects.link(pivot)
        pivot.location = (0.0, 0.0, 0.7)
        for o in imported:
            if o.parent is None:
                o.parent = pivot
        pivot.rotation_euler = (0.0, 0.0, 0.0)
        pivot.keyframe_insert(data_path="rotation_euler", frame=f_start)
        pivot.rotation_euler = (0.0, 0.0, math.tau)
        pivot.keyframe_insert(data_path="rotation_euler", frame=f_end)

    elif preset == "exploded-layers":
        # Procedural 4-Layer Cross-Section Diagram (Base Substrate -> Color Coat -> Clear Coat -> Protection Film / 2K Coat)
        layer_specs = [
            ("BaseMetal", (0.16, 0.17, 0.19, 1.0), 0.88, 0.32, 0.0, 0.0, 0.14, 0.15, 0.15),
            ("ColorCoat", (0.03, 0.03, 0.035, 1.0), 0.65, 0.18, 0.0, 0.4, 0.09, 0.32, 0.56),
            ("ClearCoat", (0.85, 0.9, 0.96, 1.0), 0.05, 0.06, 0.65, 1.0, 0.07, 0.46, 0.98),
            ("TopProtectionFilm", accent_rgba, 0.02, 0.04, 0.78, 1.0, 0.08, 0.6, 1.42),
        ]
        root = bpy.data.objects.new("LayerStackRoot", None)
        scene.collection.objects.link(root)
        root.rotation_euler = (math.radians(8), 0.0, math.radians(32))
        root.keyframe_insert(data_path="rotation_euler", frame=f_start)
        root.rotation_euler = (math.radians(12), 0.0, math.radians(58))
        root.keyframe_insert(data_path="rotation_euler", frame=f_end)

        for lname, rgba, met, rough, trans, coat, thick, z_closed, z_open in layer_specs:
            bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, z_closed))
            slab = bpy.context.active_object
            slab.name = lname
            slab.scale = (1.65, 1.65, thick)
            bmod = slab.modifiers.new(name="Bevel", type="BEVEL")
            bmod.width = 0.03
            bmod.segments = 3
            slab.data.materials.append(make_pbr_material(f"Mat_{lname}", rgba, met, rough, trans, coat))
            slab.parent = root

            slab.location = (0.0, 0.0, z_closed)
            slab.keyframe_insert(data_path="location", frame=f_start)
            slab.location = (0.0, 0.0, z_open)
            slab.keyframe_insert(data_path="location", frame=f_mid)
            slab.keyframe_insert(data_path="location", frame=f_end)

    elif preset == "badge-3d":
        bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=1.05, depth=0.22, location=(0.0, 0.0, 0.85))
        disc = bpy.context.active_object
        disc.rotation_euler = (math.radians(90), 0.0, -0.35)
        bmod = disc.modifiers.new(name="Bevel", type="BEVEL")
        bmod.width = 0.04
        bmod.segments = 4
        disc.data.materials.append(make_pbr_material("Mat_Badge3D", accent_rgba, 0.55, 0.14, 0.0, 0.9))
        disc.keyframe_insert(data_path="rotation_euler", frame=f_start)
        disc.rotation_euler = (math.radians(90), 0.0, 0.35)
        disc.keyframe_insert(data_path="rotation_euler", frame=f_end)

    else:
        # Clean glossy studio showcase form (subdivided smooth bevel form instead of flat grey default cube)
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=0.95, location=(0.0, 0.0, 0.85))
        hero = bpy.context.active_object
        bpy.ops.object.shade_smooth()
        hero.data.materials.append(make_pbr_material("Mat_StudioShowcase", accent_rgba, 0.72, 0.12, 0.0, 1.0))
        hero.rotation_euler = (0.0, 0.0, 0.0)
        hero.keyframe_insert(data_path="rotation_euler", frame=f_start)
        hero.rotation_euler = (0.0, 0.0, math.tau)
        hero.keyframe_insert(data_path="rotation_euler", frame=f_end)

    if not transparent_bg:
        bpy.ops.mesh.primitive_plane_add(size=18.0, location=(0.0, 0.0, 0.0))
        floor = bpy.context.active_object
        floor.data.materials.append(
            make_pbr_material("Mat_StudioFloor", (0.025, 0.026, 0.032, 1.0), 0.08, 0.54, 0.0, 0.12)
        )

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
    # Always use animation=True (even for 1-frame still when frame_start == frame_end) so Blender consistently writes frame_0001.png
    bpy.ops.render.render(animation=True)
