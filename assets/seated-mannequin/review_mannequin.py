"""Test and render the Phase 2 pose design from the saved Blender master."""
import argparse
from itertools import product
import json
from math import atan2, cos, degrees, radians, sin, sqrt
from pathlib import Path
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

PIVOTS = ("pelvis", "lumbar", "chest")
KEYS = tuple(f"{pivot}_{axis}" for pivot in PIVOTS for axis in ("pitch", "roll"))
STILL_POSES = {
    "upright": (0, 0),
    "forward": (1, 0),
    "backward": (-1, 0),
    "left": (0, -1),
    "right": (0, 1),
    "forward-left": (1, -1),
    "forward-right": (1, 1),
    "backward-left": (-1, -1),
    "backward-right": (-1, 1),
}


def set_pose(values):
    for key, value in zip(KEYS, values, strict=True):
        controls[key] = float(value)
    controls.update_tag()
    bpy.context.view_layer.update()


def mesh_geometry(name):
    obj = bpy.data.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get())
    return [obj.matrix_world @ v.co for v in obj.data.vertices], [p.vertices[:] for p in obj.data.polygons]


def mesh_surface(name):
    points, faces = mesh_geometry(name)
    return BVHTree.FromPolygons(points, faces)


def mounted_matrix(name):
    lumbar = rig.matrix_world @ rig.pose.bones["lumbar"].matrix
    return lumbar.inverted() @ bpy.data.objects[name].matrix_world


def rotation_clearance(matrix, expected):
    return max(abs(a - b) for x, y in zip(matrix, expected) for a, b in zip(x, y))


def mapped_gravity():
    transform = bpy.data.objects["belt_sensor_mount"].matrix_world.to_3x3()
    x, y, z = transform.inverted() @ Vector((0, 0, 1))
    return {
        "gravity_g": [round(value, 6) for value in (x, y, z)],
        "pitch_deg": round(degrees(atan2(y, z)) - 90, 4),
        "roll_deg": round(-degrees(atan2(-x, sqrt(y*y + z*z))), 4),
    }


def check_spine_guide():
    def endpoints():
        positions = []
        for name in ("lower", "upper"):
            vertices, _ = mesh_geometry(f"Spine guide {name} end")
            positions.append(sum(vertices, Vector((0, 0, 0))) / len(vertices))
        return positions

    set_pose((0, 0) * 3)
    rest = endpoints()
    guide, _ = mesh_geometry("Spine guide")
    lumbar = min(guide, key=lambda point: abs(point.z - 0.72)).y
    thoracic = min(guide, key=lambda point: abs(point.z - 0.88)).y
    assert 0.06 < lumbar < thoracic < 0.13 and thoracic - lumbar > 0.025
    assert max(abs(point.x) for point in guide) < 0.005
    tips = [min(range(len(guide)), key=lambda i: (guide[i] - point).length_squared) for point in rest]
    set_pose((0, 0, 0, 0, 0, 1))
    tilted = endpoints()
    end_motion = [(after - before).length for before, after in zip(rest, tilted, strict=True)]
    assert end_motion[0] < 1e-6 and end_motion[1] > 0.02, end_motion
    set_pose((0.8, -0.5) * 3)
    guide, _ = mesh_geometry("Spine guide")
    tip_gap = max((guide[i] - point).length for i, point in zip(tips, endpoints(), strict=True))
    assert tip_gap < 0.004, tip_gap
    set_pose((0, 0) * 3)
    return {"chest_tilt_end_motion_m": end_motion, "combined_pose_tip_gap_m": tip_gap,
            "thoracic_to_lumbar_depth_difference_m": thoracic - lumbar}


def check_design():
    set_pose((0, 0) * 3)
    hip_base, _ = mesh_geometry("Torso")
    lower_indices = [i for i, vertex in enumerate(hip_base) if vertex.z < 0.503]
    assert lower_indices
    backrest = mesh_surface("Back pad")
    leg_start = {side: mesh_geometry(f"Leg.{side}")[0] for side in ("L", "R")}
    mount_names = ("Belt housing", "Belt strap", "belt_sensor_mount")
    mount_start = {name: mounted_matrix(name) for name in mount_names}
    cases = {}
    maxima = {"wrist_error_m": 0., "hip_base_motion_m": 0., "sweep_vertex_step_m": 0.}
    probes = 0

    def probe(values, name=None, previous=None):
        nonlocal probes
        set_pose(values)
        probes += 1
        torso, faces = mesh_geometry("Torso")
        wrists = {
            side: (rig.matrix_world @ rig.pose.bones[f"forearm.{side}"].tail - bpy.data.objects[f"wrist_target_{side}"].matrix_world.translation).length
            for side in ("L", "R")
        }
        wrist_error = max(wrists.values())
        assert wrist_error < 0.008, (name, values, wrists)
        for side, leg in leg_start.items():
            assert max((a-b).length for a,b in zip(mesh_geometry(f"Leg.{side}")[0],leg,strict=True)) < 1e-6
        hip_error = max((torso[i] - hip_base[i]).length for i in lower_indices)
        assert hip_error < 0.003, (name, values, hip_error)
        body = BVHTree.FromPolygons(torso, faces)
        assert not backrest.overlap(body), (name, values, "torso intersects chair back")
        housing = mesh_surface("Belt housing")
        assert not backrest.overlap(housing), (name, values, "housing intersects chair back")
        assert not body.overlap(housing), (name, values, "housing intersects torso")
        assert not body.overlap(mesh_surface("Belt strap")), (name, values, "strap intersects torso")
        for obj in mount_names:
            assert rotation_clearance(mounted_matrix(obj), mount_start[obj]) < 1e-5, (name, values, obj)
        maxima["wrist_error_m"] = max(maxima["wrist_error_m"], wrist_error)
        maxima["hip_base_motion_m"] = max(maxima["hip_base_motion_m"], hip_error)
        if previous:
            motion_step = max((a-b).length for a,b in zip(torso,previous,strict=True))
            assert motion_step < 0.035, (name, values, motion_step)
            maxima["sweep_vertex_step_m"] = max(maxima["sweep_vertex_step_m"], motion_step)
        if name:
            cases[name] = {**mapped_gravity(), "normalized_inputs": list(values),
                           "wrist_error_mm": round(wrist_error * 1000, 3)}
        return torso

    for name, pair in STILL_POSES.items():
        probe(pair * 3, name=name)
        previous = None
        for sample in range(17):
            previous = probe(tuple(value * sample / 16 for value in pair * 3), previous=previous)

    for index in range(3):
        for pair in STILL_POSES.values():
            values = [0.0] * 6
            values[2*index:2*index+2] = pair
            probe(values)
    for a, b, c in product(STILL_POSES.values(), repeat=3):
        probe(a + b + c)

    assert cases["upright"]["gravity_g"] == [0, 1, 0]
    assert cases["forward"]["pitch_deg"] > 12 and cases["backward"]["pitch_deg"] < -5
    assert cases["right"]["roll_deg"] > 7 and cases["left"]["roll_deg"] < -7
    for name in ("forward-right", "forward-left", "backward-right", "backward-left"):
        pitch, roll = cases[name]["pitch_deg"], cases[name]["roll_deg"]
        assert pitch * (1 if name.startswith("forward") else -1) > 3
        assert roll * (1 if name.endswith("right") else -1) > 3
    set_pose((0, 0, 0, 0, 0.5, -0.5))
    assert mapped_gravity()["gravity_g"] == [0, 1, 0]
    set_pose((0, 0) * 3)
    return {"tested_poses": probes, "maxima": maxima, "named_poses": cases, "spine_guide": check_spine_guide()}


def render_stills(output):
    scene.render.resolution_x, scene.render.resolution_y = 360, 422
    scene.cycles.samples = 10
    for name, values in STILL_POSES.items():
        set_pose(values * 3)
        for view in ("front", "side"):
            scene.camera = bpy.data.objects[view]
            scene.render.filepath = str(output / f"{view}-{name}.png")
            bpy.ops.render.render(write_still=True)


def render_motion(output):
    camera = bpy.data.objects["three-quarter"]
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = 432, 506
    scene.cycles.samples = 8
    aim = Vector((0, -0.085, 0.882))
    key_poses = ((0, 0), (0.95, 0), (-0.86, 0), (0, 0.95), (0, -0.95), (0.85, -0.78), (0, 0))
    for index in range(144):
        if index < 48:
            t = index / 47
            angle = radians(-100 + 140 * (t * t * (3 - 2 * t)))
            set_pose((0, 0) * 3)
            center = aim
        else:
            angle = radians(-40)
            center = aim + Vector((cos(angle), sin(angle), 0)) * 0.033
            t = (index - 48) / 95 * (len(key_poses) - 1)
            segment = min(int(t), len(key_poses) - 2)
            ratio = t - segment
            eased = ratio * ratio * (3 - 2 * ratio)
            pose = tuple(a + (b - a) * eased for a, b in zip(key_poses[segment], key_poses[segment + 1], strict=True))
            set_pose(pose * 3)
        camera.location = center + Vector((3 * sin(angle), -3 * cos(angle), 0.045))
        camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(output / f"motion-{index:04}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--render", choices=("stills", "motion"))
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    args.output.mkdir(parents=True, exist_ok=True)
    controls = bpy.data.objects["Posture controls"]
    rig = bpy.data.objects["Seated rig"]
    scene = bpy.context.scene
    report = check_design()
    (args.output / "design-checks.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"Phase 2 design checks passed: {report['tested_poses']} pose evaluations")
    if args.render == "stills":
        render_stills(args.output)
    if args.render == "motion":
        render_motion(args.output)
