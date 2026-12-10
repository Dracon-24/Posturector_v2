"""Build the editable seated mannequin and its static, skinned glTF export."""
from math import cos, exp, pi, radians, sin
import json
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import barycentric_transform

sys.path.insert(0, str(Path(__file__).parent))
from surface_maps import surface_detail


DESIGN = json.loads(Path(__file__).with_name("pose-design.json").read_text())


def material(name, rgb, roughness):
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*rgb, 1)
    result.use_nodes = True
    shader = result.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = result.diffuse_color
    shader.inputs["Roughness"].default_value = roughness
    return result


def smoothstep(start, end, value):
    t = min(1, max(0, (value - start) / (end - start)))
    return t * t * (3 - 2 * t)


def bone(name, head, tail, parent=None, deform=True):
    joint = armature.edit_bones.new(name)
    joint.head, joint.tail = head, tail
    if parent:
        joint.parent = armature.edit_bones[parent]
    joint.use_deform = deform


def apply_modifier(obj, modifier):
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def parent_to_bone(obj, name):
    bpy.context.view_layer.update()
    transform = obj.matrix_world.copy()
    obj.parent = rig
    obj.parent_type = "BONE"
    obj.parent_bone = name
    bpy.context.view_layer.update()
    obj.matrix_world = transform


def skin(obj, weights):
    groups = {}
    for index, influences in enumerate(weights):
        for name, weight in influences.items():
            if weight > 1e-6:
                if name not in groups:
                    groups[name] = obj.vertex_groups.new(name=name)
                groups[name].add([index], weight, "REPLACE")
    modifier = obj.modifiers.new("Seat rig", "ARMATURE")
    modifier.object = rig
    obj.parent = rig


def map_rings(mesh, sides, repeats, levels):
    uv = mesh.uv_layers.new().data
    for polygon in mesh.polygons:
        indices = [mesh.loops[loop].vertex_index % sides for loop in polygon.loop_indices]
        seam = 0 in indices and sides - 1 in indices
        for loop, index in zip(polygon.loop_indices, indices):
            level = levels[mesh.loops[loop].vertex_index // sides]
            if len(indices) == sides:
                angle = 2 * pi * index / sides
                uv[loop].uv = (0.5 + 0.25 * cos(angle), level + 0.25 * sin(angle))
            else:
                u = sides if seam and index == 0 else index
                uv[loop].uv = (u * repeats / sides, level)


def piece(name, material_slot, weights, vertices, faces, subdivide=True, ring_uv=None):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    if ring_uv:
        map_rings(mesh, *ring_uv)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(material_slot)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    if weights:
        skin(obj, weights)
    if subdivide:
        surface = obj.modifiers.new("Smooth surface", "SUBSURF")
        surface.levels = surface.render_levels = 1
        # Apply subdivision above the rig so Blender and GLB share the same neutral mesh.
        if weights:
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.modifier_move_up(modifier=surface.name)
        apply_modifier(obj, surface)
    return obj


def loft(name, rings, material_slot, subdivisions=40, sculpt=None):
    """Closed loft with per-ring weights. Each ring has two perpendicular axes."""
    vertices, faces, weights = [], [], []
    for center, direction_x, direction_y, radius_x, radius_y, influences in rings:
        for side in range(subdivisions):
            theta = 2 * pi * side / subdivisions
            point = center + direction_x * (radius_x * cos(theta)) + direction_y * (radius_y * sin(theta))
            if sculpt:
                point = sculpt(point, theta)
            vertices.append(point)
            weights.append(influences)
    for ring in range(len(rings) - 1):
        start = ring * subdivisions
        for side in range(subdivisions):
            following = (side + 1) % subdivisions
            faces.append((start + side, start + following, start + following + subdivisions, start + side + subdivisions))
    faces.append(tuple(reversed(range(subdivisions))))
    faces.append(tuple(range(len(vertices) - subdivisions, len(vertices))))
    ring_uv = None
    if material_slot.get("surface_detail") == "composite":
        levels = [0.0]
        for first, second in zip(rings, rings[1:]):
            levels.append(levels[-1] + 2.8 * (second[0] - first[0]).length)
        ring_uv = (subdivisions, 2, levels)
    return piece(name, material_slot, weights if weights[0] else None, vertices, faces, ring_uv=ring_uv)


def upright_shell(name, profile, material_slot, weights, sculpt=None):
    axis_x, axis_y = Vector((1, 0, 0)), Vector((0, 1, 0))
    rings = [
        (Vector((0, y, z)), axis_x, axis_y, radius_x, radius_y, weights(z))
        for z, y, radius_x, radius_y in profile
    ]
    return loft(name, rings, material_slot, sculpt=sculpt)


def limb(name, profile, material_slot, influences, subdivisions=28):
    centers = [Vector(point[:3]) for point in profile]
    rings = []
    for i, (_, _, _, radius_x, radius_y) in enumerate(profile):
        tangent = (centers[min(i + 1, len(centers) - 1)] - centers[max(0, i - 1)]).normalized()
        axis_x = Vector((1, 0, 0))
        axis_x = (axis_x - tangent * axis_x.dot(tangent)).normalized()
        axis_y = tangent.cross(axis_x)
        rings.append((centers[i], axis_x, axis_y, radius_x, radius_y, influences[i]))
    return loft(name, rings, material_slot, subdivisions=subdivisions)


def fuse_shells(name, shells, voxel_size, soften, ratio):
    """Join overlapping forms into one smooth surface before rigging it."""
    vertices, faces = [], []
    for obj in shells:
        offset = len(vertices)
        vertices.extend(vertex.co.copy() for vertex in obj.data.vertices)
        faces.extend(tuple(offset + index for index in face.vertices) for face in obj.data.polygons)
    obj = piece(name, body_material, None, vertices, faces, subdivide=False)
    remesh = obj.modifiers.new("Continuous sculpt", "REMESH")
    remesh.mode = "VOXEL"
    remesh.voxel_size = voxel_size
    remesh.use_smooth_shade = True
    apply_modifier(obj, remesh)
    smooth = obj.modifiers.new("Soften sculpt joins", "SMOOTH")
    smooth.factor, smooth.iterations = 0.62, soften
    apply_modifier(obj, smooth)
    reduce = obj.modifiers.new("Browser mesh", "DECIMATE")
    reduce.ratio = ratio
    apply_modifier(obj, reduce)
    polish = obj.modifiers.new("Polish sculpt surface", "SMOOTH")
    polish.factor, polish.iterations = 0.30, 3
    apply_modifier(obj, polish)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(island_margin=0.012)
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


class SkinSurface:
    def __init__(self, obj):
        mesh = obj.data
        mesh.calc_loop_triangles()
        self.vertices = [vertex.co.copy() for vertex in mesh.vertices]
        self.triangles = [tuple(triangle.vertices) for triangle in mesh.loop_triangles]
        self.weights = [{obj.vertex_groups[group.group].name: group.weight for group in vertex.groups}
                        for vertex in mesh.vertices]
        self.surface = BVHTree.FromPolygons(self.vertices, self.triangles, all_triangles=True)

    def weights_at(self, location, triangle):
        vertices = self.triangles[triangle]
        factors = barycentric_transform(location, *(self.vertices[i] for i in vertices),
                                        Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)))
        weights = {}
        for index, factor in zip(vertices, factors):
            for bone_name, weight in self.weights[index].items():
                weights[bone_name] = weights.get(bone_name, 0) + max(0, factor) * weight
        largest = sorted(weights.items(), key=lambda entry: entry[1], reverse=True)[:4]
        total = sum(weight for _, weight in largest)
        return {bone_name: weight / total for bone_name, weight in largest}


def weld_upper_body(torso, arms):
    shells = [torso, *arms]
    surfaces = [SkinSurface(shell) for shell in shells]
    body = fuse_shells("Upper body sculpt", shells, 0.0048, 5, 0.33)
    weights = []
    for vertex in body.data.vertices:
        surface, (location, _, triangle, _) = min(
            ((surface, surface.surface.find_nearest(vertex.co)) for surface in surfaces), key=lambda item: item[1][3])
        weights.append(surface.weights_at(location, triangle))
    skin(body, weights)
    for shell in shells:
        bpy.data.objects.remove(shell, do_unlink=True)
    body.name = "Torso"
    return body


def box(name, center, size, radius, material_slot, model=True, angle=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=center)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.rotation_euler.x = radians(angle)
    obj.data.materials.append(material_slot)
    if radius:
        bevel = obj.modifiers.new("Rounded edges", "BEVEL")
        bevel.width, bevel.segments = radius, 4
        apply_modifier(obj, bevel)
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
        normals = obj.modifiers.new("Surface normals", "WEIGHTED_NORMAL")
        apply_modifier(obj, normals)
    style = material_slot.get("surface_detail")
    if style:
        uv = obj.data.uv_layers.active.data
        length = max(range(3), key=lambda axis: size[axis])
        for polygon in obj.data.polygons:
            normal = max(range(3), key=lambda axis: abs(polygon.normal[axis]))
            axes = [axis for axis in range(3) if axis != normal]
            along_grain = style == "ash" and length in axes
            u, v = ([axis for axis in axes if axis != length][0], length) if along_grain else axes
            scales = (10, 2) if along_grain else (4, 4)
            for loop in polygon.loop_indices:
                coords = obj.data.vertices[obj.data.loops[loop].vertex_index].co
                uv[loop].uv = (coords[u] * scales[0], coords[v] * scales[1])
    if model:
        obj.parent = asset
    return obj


def link_asset(name):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    return obj


def torso_weights(z):
    if z < 0.56:
        pelvis = smoothstep(0.505, 0.56, z)
        return {"seat_root": 1 - pelvis, "pelvis": pelvis}
    if z < 0.62:
        lumbar = smoothstep(0.56, 0.62, z)
        return {"pelvis": 1 - lumbar, "lumbar": lumbar}
    chest = smoothstep(0.76, 0.91, z)
    return {"lumbar": 1 - chest, "chest": chest}


def body_profile(point, theta):
    """Sculpt chest planes, the collarbone sweep, and a featureless jaw."""
    x, z = abs(point.x), point.z
    front = max(0, -sin(theta))
    if z < 1.10:
        chest_level = 0.899 + 0.12 * (x - 0.09)
        chest_depth = 0.028 if z < chest_level else 0.057
        chest = exp(-((x - 0.099) / 0.068) ** 2 - ((z - chest_level) / chest_depth) ** 2)
        collarbone = exp(-((x - 0.092) / 0.089) ** 2 - ((z - (1.016 - 0.19 * x)) / 0.019) ** 2)
        ribs = exp(-((x - 0.105) / 0.064) ** 2 - ((z - 0.803) / 0.062) ** 2)
        point.y -= front ** 1.35 * (0.041 * chest + 0.012 * collarbone + 0.013 * ribs)
    else:
        jaw = exp(-((z - 1.123) / 0.026) ** 2)
        bridge = exp(-((z - 1.18) / 0.036) ** 2)
        point.y -= 0.015 * jaw * front ** 3 + 0.010 * bridge * front ** 12
    return point


def make_torso():
    torso = [
        (0.473, 0.044, 0.065, 0.048), (0.489, 0.040, 0.125, 0.079),
        (0.512, 0.043, 0.165, 0.099), (0.554, 0.045, 0.175, 0.105),
        (0.602, 0.043, 0.165, 0.102), (0.630, 0.041, 0.150, 0.096), (0.646, 0.039, 0.146, 0.093),
        (0.683, 0.036, 0.135, 0.089), (0.723, 0.033, 0.140, 0.095),
        (0.769, 0.030, 0.153, 0.103), (0.825, 0.026, 0.172, 0.111),
        (0.876, 0.023, 0.191, 0.112), (0.924, 0.027, 0.203, 0.111),
        (0.952, 0.031, 0.203, 0.104), (0.974, 0.034, 0.189, 0.090), (0.994, 0.034, 0.153, 0.075),
        (1.013, 0.031, 0.104, 0.060), (1.039, 0.025, 0.067, 0.052),
        (1.065, 0.022, 0.054, 0.049), (1.088, 0.016, 0.052, 0.050),
    ]
    head = [
        (1.098, -0.001, 0.053, 0.060),
        (1.108, -0.012, 0.061, 0.069), (1.127, -0.011, 0.072, 0.077),
        (1.151, -0.004, 0.078, 0.085), (1.170, 0.000, 0.082, 0.089),
        (1.186, 0.003, 0.084, 0.089), (1.200, 0.006, 0.085, 0.089),
        (1.218, 0.007, 0.083, 0.086), (1.245, 0.009, 0.076, 0.079),
        (1.270, 0.013, 0.056, 0.060), (1.286, 0.014, 0.026, 0.031),
        (1.290, 0.014, 0.010, 0.012),
    ]
    return upright_shell("Torso", torso + head, body_material,
                         lambda z: {"head": 1} if z >= 1.088 else torso_weights(z), sculpt=body_profile)


def make_spine_guide():
    """Trace the spine inside the rear half of the torso, along its midline."""
    # Blender forward is -Y. These points trace the sacral, lumbar,
    # thoracic and lower cervical curves without following the skin outline.
    points = [Vector((0, depth, height)) for height, depth in (
        (0.574, 0.101), (0.606, 0.108), (0.643, 0.101), (0.683, 0.084),
        (0.721, 0.077), (0.759, 0.082), (0.802, 0.100), (0.845, 0.115),
        (0.884, 0.116), (0.926, 0.108), (0.967, 0.094), (1.006, 0.079),
        (1.045, 0.071),
    )]
    limb("Spine guide", [(*point, 0.00185, 0.00185) for point in points], guide_material,
         [torso_weights(point.z) for point in points], subdivisions=8)
    for name, point in (("Spine guide lower end", points[0]), ("Spine guide upper end", points[-1])):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=0.004, location=point)
        dot = bpy.context.object
        dot.name = name
        bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)
        dot.data.materials.append(guide_material)
        for polygon in dot.data.polygons:
            polygon.use_smooth = True
        skin(dot, [torso_weights(point.z)] * len(dot.data.vertices))


def make_hand(side, sign):
    palm = [
        (0.147, -0.237, 0.602, 0.021, 0.018), (0.145, -0.253, 0.598, 0.025, 0.018),
        (0.143, -0.277, 0.592, 0.033, 0.020), (0.141, -0.301, 0.585, 0.038, 0.018),
        (0.140, -0.321, 0.580, 0.038, 0.015), (0.140, -0.334, 0.577, 0.033, 0.010),
    ]
    profiles = [palm]
    for root, tip, length, radius in (
        (0.114, 0.107, 0.066, 0.010), (0.132, 0.128, 0.076, 0.010),
        (0.150, 0.151, 0.069, 0.009), (0.168, 0.175, 0.052, 0.008),
    ):
        profiles.append([
            (root, -0.316, 0.579, radius, 0.010),
            (root * 0.8 + tip * 0.2, -0.326 - length * 0.20, 0.578, radius * 0.95, 0.0095),
            ((root + tip) / 2, -0.326 - length * 0.56, 0.570, radius * 0.83, 0.008),
            (tip, -0.326 - length * 0.88, 0.561, radius * 0.72, 0.007),
            (tip, -0.326 - length, 0.557, radius * 0.40, 0.004),
        ])
    profiles.append([
        (0.119, -0.275, 0.591, 0.014, 0.013), (0.108, -0.288, 0.587, 0.012, 0.011),
        (0.093, -0.304, 0.579, 0.011, 0.010), (0.086, -0.322, 0.569, 0.009, 0.008),
        (0.085, -0.332, 0.565, 0.005, 0.005),
    ])
    shells = [limb(f"Hand source {i}.{side}", [(sign * x, y, z, rx, ry) for x, y, z, rx, ry in profile],
                   body_material, [{}] * len(profile), subdivisions=20)
              for i, profile in enumerate(profiles)]
    hand = fuse_shells(f"Hand.{side}", shells, 0.00155, 4, 0.39)
    skin(hand, [{f"hand.{side}": 1}] * len(hand.data.vertices))
    for shell in shells:
        bpy.data.objects.remove(shell, do_unlink=True)


def make_limbs():
    arms = []
    for side, sign in (("L", 1), ("R", -1)):
        def mirrored(points):
            return [(x * sign, y, z, rx, ry) for x, y, z, rx, ry in points]

        upper, lower = (f"{part}.{side}" for part in ("upper_arm", "forearm"))
        arm = mirrored([
            (0.158, 0.025, 0.973, 0.032, 0.035), (0.180, 0.021, 0.958, 0.050, 0.052),
            (0.205, 0.018, 0.929, 0.051, 0.056), (0.215, 0.015, 0.891, 0.046, 0.047),
            (0.221, 0.010, 0.851, 0.038, 0.042), (0.224, -0.002, 0.806, 0.032, 0.037),
            (0.221, -0.012, 0.768, 0.032, 0.032), (0.214, -0.039, 0.733, 0.031, 0.031),
            (0.205, -0.070, 0.697, 0.035, 0.035), (0.187, -0.113, 0.664, 0.038, 0.037),
            (0.169, -0.168, 0.635, 0.028, 0.026), (0.156, -0.217, 0.611, 0.020, 0.019),
            (0.148, -0.248, 0.599, 0.021, 0.017), (0.143, -0.265, 0.594, 0.022, 0.017),
        ])
        arms.append(limb(f"Arm.{side}", arm, body_material, (
            [{"chest": 0.86, upper: 0.14}, {"chest": 0.66, upper: 0.34}, {"chest": 0.24, upper: 0.76}]
            + [{upper: 1}] * 3 + [{upper: 0.78, lower: 0.22}, {upper: 0.3, lower: 0.7}]
            + [{lower: 1}] * 6
        )))
        make_hand(side, sign)

        thigh, shin, foot = (f"{part}.{side}" for part in ("thigh", "shin", "foot"))
        leg = mirrored([
            (0.086, 0.087, 0.524, 0.054, 0.043), (0.092, 0.040, 0.531, 0.086, 0.070),
            (0.104, -0.054, 0.529, 0.087, 0.072), (0.116, -0.147, 0.520, 0.079, 0.068),
            (0.127, -0.253, 0.511, 0.072, 0.059), (0.139, -0.347, 0.499, 0.064, 0.057),
            (0.146, -0.399, 0.487, 0.060, 0.058), (0.149, -0.431, 0.447, 0.055, 0.052),
            (0.149, -0.436, 0.391, 0.044, 0.045), (0.147, -0.429, 0.328, 0.048, 0.046),
            (0.144, -0.425, 0.254, 0.043, 0.040), (0.142, -0.423, 0.179, 0.035, 0.035),
            (0.140, -0.427, 0.102, 0.031, 0.032), (0.140, -0.431, 0.078, 0.028, 0.026),
        ])
        limb(f"Leg.{side}", leg, body_material, (
            [{thigh: 1}] * 6 + [{thigh: 0.70, shin: 0.30}, {thigh: 0.25, shin: 0.75}] + [{shin: 1}] * 6
        ))
        shoe = mirrored([
            (0.140, -0.389, 0.055, 0.019, 0.022), (0.140, -0.426, 0.057, 0.041, 0.050),
            (0.140, -0.479, 0.050, 0.048, 0.042), (0.140, -0.543, 0.038, 0.052, 0.030),
            (0.140, -0.597, 0.033, 0.043, 0.026), (0.140, -0.619, 0.032, 0.021, 0.020),
        ])
        limb(f"Foot.{side}", shoe, body_material, [{foot: 1}] * len(shoe))
    return arms


def make_rig():
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bone("seat_root", (0, 0.044, 0.476), (0, 0.044, 0.548))
    bone("pelvis", (0, 0.044, 0.548), (0, 0.044, 0.666), "seat_root")
    bone("lumbar", (0, 0.044, 0.666), (0, 0.044, 0.832), "pelvis")
    bone("chest", (0, 0.044, 0.832), (0, 0.044, 1.052), "lumbar")
    bone("head", (0, 0.044, 1.052), (0, 0.005, 1.23), "chest")
    for side, sign in (("L", 1), ("R", -1)):
        shoulder = (sign * 0.175, 0.025, 0.942)
        elbow = (sign * 0.215, -0.026, 0.744)
        wrist = (sign * 0.150, -0.242, 0.600)
        hip = (sign * 0.090, 0.043, 0.533)
        knee = (sign * 0.148, -0.417, 0.470)
        ankle = (sign * 0.140, -0.425, 0.101)
        bone(f"upper_arm.{side}", shoulder, elbow, "chest")
        bone(f"forearm.{side}", elbow, wrist, f"upper_arm.{side}")
        bone(f"hand.{side}", wrist, (sign * 0.136, -0.367, 0.568), f"forearm.{side}")
        bone(f"thigh.{side}", hip, knee, "seat_root")
        bone(f"shin.{side}", knee, ankle, f"thigh.{side}")
        bone(f"foot.{side}", ankle, (sign * 0.140, -0.588, 0.034), f"shin.{side}")
    bpy.ops.object.mode_set(mode="OBJECT")
    for joint in ("pelvis", "lumbar", "chest"):
        rig.data.bones[joint].color.palette = "THEME04"


def make_chair():
    box("Seat cushion", (0, -0.036, 0.456), (0.490, 0.455, 0.064), 0.027, upholstery)
    box("Seat frame", (0, -0.036, 0.413), (0.473, 0.442, 0.041), 0.014, chair_frame)
    box("Back pad", (0, 0.236, 0.755), (0.402, 0.049, 0.289), 0.022, upholstery, angle=-6)
    for sign in (-1, 1):
        box(f"Back support {sign}", (sign * 0.172, 0.258, 0.651), (0.025, 0.032, 0.403), 0.009, chair_frame, angle=-6)
        box(f"Rear leg {sign}", (sign * 0.207, 0.144, 0.199), (0.034, 0.034, 0.399), 0.011, chair_frame, angle=-3)
        box(f"Front leg {sign}", (sign * 0.207, -0.210, 0.199), (0.034, 0.034, 0.399), 0.011, chair_frame, angle=3)


def make_pose_controls():
    controller = link_asset("Posture controls")
    controller.empty_display_size = 0.05
    controller.hide_render = True
    # Clamp normalized input and project combined input onto an ellipse.
    # The drivers run in Blender without a Python auto-run dependency.
    for name in DESIGN["pivotOrder"]:
        joint = rig.pose.bones[name]
        joint.rotation_mode = "XYZ"
        for axis in ("pitch", "roll"):
            key = f"{name}_{axis}"
            controller[key] = 0.0
            controller.id_properties_ui(key).update(min=-1.0, max=1.0, description=f"{axis.title()} input")
        for axis, index, variable in (("pitch", 0, "p"), ("roll", 2, "r")):
            low, high = DESIGN["limits"][name][axis]
            driver = joint.driver_add("rotation_euler", index).driver
            for short, key in (("p", f"{name}_pitch"), ("r", f"{name}_roll")):
                entry = driver.variables.new()
                entry.name, entry.type = short, "SINGLE_PROP"
                entry.targets[0].id = controller
                entry.targets[0].data_path = f'["{key}"]'
            driver.expression = (
                f"clamp({variable},-1,1)*({radians(high)} if {variable}>=0 else {radians(-low)})"
                "/max(1,sqrt(clamp(p,-1,1)**2+clamp(r,-1,1)**2))"
            )
    return controller


def support_hands():
    for side in ("L", "R"):
        upper = rig.pose.bones[f"upper_arm.{side}"]
        forearm = rig.pose.bones[f"forearm.{side}"]
        hand = rig.pose.bones[f"hand.{side}"]
        wrist_rest = forearm.tail.copy()
        elbow_rest = forearm.head.copy()
        wrist = link_asset(f"wrist_target_{side}")
        wrist.parent = asset
        wrist.matrix_world = hand.matrix.copy()
        wrist.location = wrist_rest
        wrist.empty_display_size = 0.04
        pole = link_asset(f"elbow_pole_{side}")
        pole.parent = asset
        line = (wrist_rest - upper.head).normalized()
        outside = elbow_rest - upper.head
        outside = (outside - line * outside.dot(line)).normalized()
        pole.location = elbow_rest + 0.35 * outside
        pole.empty_display_size = 0.035
        ik = forearm.constraints.new("IK")
        ik.target, ik.pole_target, ik.chain_count, ik.use_stretch = wrist, pole, 2, False
        # Match the model's neutral elbow before limiting the motion range.
        poles = [radians(n) for n in range(-180, 180, 5)]
        def neutral_error(angle):
            ik.pole_angle = angle
            bpy.context.view_layer.update()
            return (forearm.head - elbow_rest).length_squared
        best = min(poles, key=neutral_error)
        ik.pole_angle = min((best + radians(n / 10) for n in range(-35, 36)), key=neutral_error)
        rotation = hand.constraints.new("COPY_ROTATION")
        rotation.target = wrist
        bpy.context.view_layer.update()


def make_belt():
    torso = bpy.data.objects["Torso"]
    surface = BVHTree.FromObject(torso, bpy.context.evaluated_depsgraph_get())
    height = (0.650, 0.654, 0.703, 0.707)
    sides = 96
    vertices, faces = [], []
    for z in height:
        center = Vector((0, 0.036, z))
        for index in range(sides):
            angle = 2 * pi * index / sides
            radial = Vector((cos(angle), sin(angle), 0))
            hit, *_ = surface.ray_cast(center + radial * 0.30, -radial, 0.30)
            if hit is None:
                raise RuntimeError(f"No torso surface at belt row {z}")
            vertices.append(hit + radial * 0.006)
    for row in range(len(height) - 1):
        for index in range(sides):
            here, following = row * sides + index, row * sides + (index + 1) % sides
            faces.append((here, following, following + sides, here + sides))
    strap = piece("Belt strap", belt_material, None, vertices, faces, subdivide=False,
                  ring_uv=(sides, 3, [(z - height[0]) / (height[-1] - height[0]) for z in height]))
    thickness = strap.modifiers.new("Belt thickness", "SOLIDIFY")
    thickness.thickness = 0.005
    thickness.offset = -1
    apply_modifier(strap, thickness)
    edge = strap.modifiers.new("Belt edge radius", "BEVEL")
    edge.width, edge.segments = 0.0015, 3
    apply_modifier(strap, edge)
    parent_to_bone(strap, "lumbar")

    height_center = 0.679
    rear, *_ = surface.ray_cast(Vector((0, 0.30, height_center)), Vector((0, -1, 0)), 0.30)
    center = (0, rear.y + 0.019, height_center)
    housing = box("Belt housing", center, (0.070, 0.026, 0.044), 0.010, belt_material, model=False)
    parent_to_bone(housing, "lumbar")
    marker = link_asset(DESIGN["mount"]["node"])
    marker.empty_display_size = 0.035
    marker.location = center
    marker.rotation_euler.x = pi / 2
    parent_to_bone(marker, "lumbar")


def look_at(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()


def area_light(name, position, target, power, size, color):
    source = bpy.data.lights.new(name, "AREA")
    source.energy, source.shape, source.size, source.color = power, "DISK", size, color
    obj = bpy.data.objects.new(name, source)
    bpy.context.collection.objects.link(obj)
    obj.location = position
    look_at(obj, target)


def make_studio():
    box("Studio floor", (0, 0, -0.045), (200, 200, 0.08), 0, studio_material, model=False)
    world = bpy.data.worlds.new("Soft studio ambient")
    world.use_nodes = True
    world.node_tree.nodes.get("Background").inputs["Color"].default_value = (0.58, 0.65, 0.72, 1)
    world.node_tree.nodes.get("Background").inputs["Strength"].default_value = 0.26
    scene.world = world
    area_light("Key", (-2.1, -2.4, 3.25), (0, 0, 0.78), 370, 2.5, (1, 0.88, 0.74))
    area_light("Fill", (2.3, -1.5, 1.75), (0, 0, 0.83), 125, 2.1, (0.76, 0.86, 1))
    area_light("Rim", (0.9, 1.6, 2.5), (0, 0, 0.92), 280, 1.6, (0.82, 0.9, 1))

    views = {}
    aim = Vector((0, -0.085, 0.882))
    for name, angle in (("three-quarter", -40), ("front", 0), ("side", -90)):
        horizontal = radians(angle)
        camera_data = bpy.data.cameras.new(name)
        camera_data.type = "ORTHO"
        camera_data.sensor_fit = "VERTICAL"
        camera_data.ortho_scale = 0.94
        camera = bpy.data.objects.new(name, camera_data)
        bpy.context.collection.objects.link(camera)
        right = Vector((cos(horizontal), sin(horizontal), 0))
        center = aim + right * (0.033 if name == "three-quarter" else 0)
        camera.location = center + Vector((3 * sin(horizontal), -3 * cos(horizontal), 0.045))
        look_at(camera, center)
        views[name] = camera
    scene.camera = views["three-quarter"]
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 768
    scene.render.resolution_y = 900
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    return views


def export_model(output):
    bpy.ops.object.select_all(action="DESELECT")
    objects = [asset, *asset.children_recursive]
    skinned = [obj for obj in objects if any(mod.type == "ARMATURE" for mod in obj.modifiers)]
    # glTF ignores a skinned node's own transform. Keep those nodes at the
    # scene root in the export and restore the authoring hierarchy afterward.
    for obj in skinned:
        obj.parent = None
    marker = bpy.data.objects[DESIGN["mount"]["node"]]
    authoring_frame = marker.matrix_world.copy()
    # The exporter converts the empty's local as well as its world basis.
    # An identity Blender basis at export gives the sensor native Y-up axes.
    marker.matrix_world = Matrix.Translation(authoring_frame.translation)
    bpy.context.view_layer.update()
    try:
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = rig
        bpy.ops.export_scene.gltf(
            filepath=str(output / "seated-mannequin.glb"), export_format="GLB",
            use_selection=True, export_animations=False, export_skins=True,
            export_cameras=False, export_lights=False, export_texcoords=True, export_tangents=True,
        )
    finally:
        marker.matrix_world = authoring_frame
        bpy.context.view_layer.update()
        for obj in skinned:
            obj.parent = rig
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig


def setup_viewport():
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                area.spaces.active.region_3d.view_perspective = "CAMERA"
                area.spaces.active.region_3d.view_camera_zoom = 8
                area.spaces.active.overlay.show_overlays = False
                area.spaces.active.shading.color_type = "MATERIAL"


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(args) != 1:
        raise SystemExit("Pass one output directory after --")
    output = Path(args[0]).resolve()
    output.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.length_unit = "METERS"

    body_material = material("Warm gray matte composite", (0.34, 0.329, 0.302), 0.62)
    belt_material = material("Dark teal belt", (0.019, 0.077, 0.080), 0.73)
    upholstery = material("Cognac woven upholstery", (0.24, 0.115, 0.055), 0.86)
    chair_frame = material("Ash chair frame", (0.185, 0.147, 0.115), 0.68)
    guide_material = material("Spine guide mint", (0.26, 0.54, 0.47), 0.8)
    studio_material = material("Sand backdrop", (0.49, 0.46, 0.40), 0.86)
    for slot, style in ((body_material, "composite"), (belt_material, "belt"),
                        (upholstery, "upholstery"), (chair_frame, "ash")):
        slot["surface_detail"] = style
        surface_detail(slot, style)

    asset = link_asset("SeatedMannequin")
    armature = bpy.data.armatures.new("Seated skeleton")
    armature.display_type = "STICK"
    rig = bpy.data.objects.new("Seated rig", armature)
    bpy.context.collection.objects.link(rig)
    rig.parent = asset
    rig.show_in_front = True

    make_rig()
    torso = make_torso()
    # Fit the belt to the torso before fusing the arms, which cross its rays.
    make_belt()
    weld_upper_body(torso, make_limbs())
    make_spine_guide()
    make_chair()
    make_pose_controls()
    support_hands()
    views = make_studio()
    export_model(output)
    setup_viewport()
    scene.render.filepath = "//preview"
    bpy.ops.wm.save_as_mainfile(filepath=str(output / "seated-mannequin.blend"), compress=True)
    for name, camera in views.items():
        scene.camera = camera
        scene.render.filepath = str(output / f"{name}.png")
        bpy.ops.render.render(write_still=True)
