"""Run only in Blender background mode with factory settings."""

import json
import sys
import time
from pathlib import Path
import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
from studio_lighting import setup, material, supports


def projection(scene, body, path):
    # Project actual subdivided triangles using Blender's own camera matrix.
    deps = bpy.context.evaluated_depsgraph_get()
    obj = body.evaluated_get(deps)
    mesh = obj.data
    w, h = scene.render.resolution_x, scene.render.resolution_y
    cam = scene.camera
    mat = (
        cam.calc_matrix_camera(deps, x=w, y=h)
        @ cam.matrix_world.inverted()
        @ obj.matrix_world
    )
    xyz = np.empty((len(mesh.vertices), 3), np.float32)
    mesh.vertices.foreach_get("co", xyz.ravel())
    coords = np.c_[xyz, np.ones(len(xyz))] @ np.asarray(mat).T
    pixels = coords[:, :3] * [w / 2, -h / 2, 1] + [w / 2, h / 2, 0]
    tri = np.empty((len(mesh.loop_triangles), 3), np.int32)
    mesh.loop_triangles.foreach_get("vertices", tri.ravel())
    np.savez(path, vertices=pixels.astype("f"), triangles=tri)


def render(job):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()
    bpy.data.orphans_purge(do_recursive=True)
    scene = bpy.context.scene
    info = job["camera"]
    engine = job["engine"]
    if engine != "eevee":
        scene.render.engine = "CYCLES"
        if engine == "optix":
            pref = bpy.context.preferences.addons["cycles"].preferences
            pref.compute_device_type = "OPTIX"
            devices = pref.get_devices_for_type("OPTIX")
            for d in devices:
                d.use = d.type == "OPTIX"
            gpu = [d.name for d in devices if d.use]
            if not gpu:
                raise RuntimeError("No OptiX device")
            print("OptiX", gpu, flush=True)
            scene.cycles.device = "GPU"
        scene.cycles.samples = job["samples"]
        scene.cycles.seed = 41
        scene.cycles.use_denoising = True
        scene.cycles.max_bounces = 5
    else:
        scene.render.engine = "BLENDER_EEVEE"
        scene.eevee.taa_render_samples = job["samples"]
    scene.render.resolution_x, scene.render.resolution_y = info["size"]
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    axis = Matrix(info["rotation"]).transposed()
    center = Vector(info["target"])
    bpy.ops.object.camera_add(location=center + axis @ Vector((0, 0, 45)))
    cam = scene.camera = bpy.context.object
    cam.rotation_euler = axis.to_euler()
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = info["span"]
    data = bpy.data.meshes.new("Suit")
    vertices, faces = json.loads(Path(job["mesh"]).read_text())
    data.from_pydata(vertices, [], faces)
    data.update()
    body = bpy.data.objects.new("Mannequin", data)
    scene.collection.objects.link(body)
    data.polygons.foreach_set("use_smooth", np.ones(len(data.polygons), dtype=bool))
    sub = body.modifiers.new("Finish", "SUBSURF")
    sub.levels = sub.render_levels = 2
    body.data.materials.append(material(job["material"]))
    setup(scene, axis, center, job)
    supports(job)
    if job.get("layer"):
        scene.render.film_transparent = True
        scene.render.image_settings.color_mode = "RGBA"
        bpy.data.objects["Studio"].is_shadow_catcher = True
    bpy.context.view_layer.update()
    if job.get("projection"):
        projection(scene, body, job["projection"])
    scene.render.filepath = job["output"]
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    batch = Path(sys.argv[sys.argv.index("--") + 1])
    print("STARTUP", time.time(), flush=True)
    for job in json.loads(batch.read_text("utf8")):
        start = time.perf_counter()
        render(job)
        if sys.platform == "win32":
            import ctypes as ct

            # PROCESS_MEMORY_COUNTERS starts with two DWORDs then PeakWorkingSetSize.
            counters = (ct.c_size_t * 10)()
            if ct.windll.psapi.GetProcessMemoryInfo(
                ct.c_void_p(-1), ct.byref(counters), ct.sizeof(counters)
            ):
                print(
                    "PEAK_RAM_BYTES", counters[8 // ct.sizeof(ct.c_size_t)], flush=True
                )
        print(
            "RENDER", Path(job["output"]).name, time.perf_counter() - start, flush=True
        )
