from math import sin, cos, pi
import bpy
from mathutils import Vector
import json
from pathlib import Path

CONFIG = json.loads(Path(__file__).with_name("studio_styles.json").read_text())


def surface(name, color, rough):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    node = mat.node_tree.nodes.get("Principled BSDF")
    node.inputs["Base Color"].default_value = (*color, 1)
    node.inputs["Roughness"].default_value = rough
    return mat, node


def material(name):
    config = CONFIG["materials"][name]
    mat, node = surface(name, config["color"], config["roughness"])
    for key, value in config["inputs"].items():
        node.inputs[key].default_value = value
    if "weave" in config:
        tree = mat.node_tree
        noise = tree.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = config["weave"]
        noise.inputs["Detail"].default_value = 2
        bump = tree.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.15
        bump.inputs["Distance"].default_value = 0.005
        tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        tree.links.new(bump.outputs["Normal"], node.inputs["Normal"])
    return mat


def setup(scene, axis, center, job):
    scene.world = bpy.data.worlds.new("Bounce")
    scene.world.color = (0.075, 0.076, 0.09)
    # Anchor lighting to yaw only. Keep the floor level under pitched cameras.
    back = axis.col[2].copy()
    back.y = 0
    back.normalize()
    right = axis.col[0]
    up = Vector((0, 1, 0))
    origin = center.copy()
    origin.y = job["floor"]
    for x, y, z, power, size, color in CONFIG["lights"][job["light"]]:
        pos = origin + x * right + y * up + z * back
        bpy.ops.object.light_add(type="AREA", location=pos)
        lamp = bpy.context.object
        lamp.data.energy = power
        lamp.data.color = color
        lamp.data.shape = "DISK"
        lamp.data.size = size
        lamp.rotation_euler = (center - pos).to_track_quat("-Z", "Y").to_euler()
    # Continuous graphite infinity cove.
    profile = (
        [(40, 0)]
        + [(-7 - 6 * sin(pi * i / 48), 6 - 6 * cos(pi * i / 48)) for i in range(25)]
        + [(-13, 50)]
    )
    vertices = [
        origin + x * right + y * up + z * back for z, y in profile for x in (-55, 55)
    ]
    faces = [(i, i + 2, i + 3, i + 1) for i in range(0, len(vertices) - 2, 2)]
    data = bpy.data.meshes.new("Cove")
    data.from_pydata(vertices, [], faces)
    for p in data.polygons:
        p.use_smooth = True
    data.materials.append(surface("Graphite", (0.019, 0.018, 0.025), 0.88)[0])
    scene.collection.objects.link(bpy.data.objects.new("Studio", data))


def supports(job):
    for name, low, high in job["props"]:
        a, b = Vector(low), Vector(high)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(a + b) / 2)
        block = bpy.context.object
        block.dimensions = b - a
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        bevel = block.modifiers.new("Edge", "BEVEL")
        bevel.width = 0.035
        bevel.segments = 4
        block.data.materials.append(surface(name, (0.055, 0.053, 0.069), 0.72)[0])
