# Seated mannequin design

The A1 mannequin uses a warm matte composite, a continuous shoulder and upper-body mesh, and sculpted hands with separate fingers. A woven dark teal lumbar belt sits above clearly distinct cognac cushions on an ash frame. The mint backbone guide runs inside the torso along the rear midline and deforms with the same rig. The browser reveals the spinal curve in Side and Three-quarter views. Front view shows the draggable pivots. The neutral three-quarter crop keeps the head, shoulders, waist, and seat contact in view.

| File | Use |
| --- | --- |
| [Editable Blender master](seated-mannequin.blend) | Mesh, pose controls, arm constraints, belt mount, and three review cameras. |
| [Browser model](seated-mannequin.glb) | Neutral geometry, 17-joint skin, chair, and named mount and contact transforms. Load the full glTF scene so they share a common parent. |
| [Surface map generator](surface_maps.py) | Reproducible color and normal maps for the mannequin, belt, upholstery, and chair frame. The GLB embeds all eight textures. |
| [Pose design](pose-design.json) and [check results](design-checks.json) | Input limits, exported rig names, mount frame reference, and the measured results. |

## 2.3 Seated rig and motion range

The torso chain is `seat_root → pelvis → lumbar → chest → head`. The seat root anchors the base and both legs. The pelvis carries the torso, the lumbar control bends the torso where the belt sits, and the chest adds upper-body motion independently. Blend weights shape the spine through the transitions. Each arm solves toward a fixed wrist on the corresponding thigh, with an elbow pole and a fixed neutral hand rotation.

| Pivot | Pitch range | Roll range |
| --- | ---: | ---: |
| Pelvis | −2° to +5° | ±3° |
| Lumbar | −5° to +9° | ±7° |
| Chest | −5° to +8° | ±7° |

Positive pitch is forward. Positive roll is the figure’s anatomical right. Within each pivot, map normalized input `[-1, 1]` to local X for pitch and local Z for roll. The drivers clamp each input and project paired inputs onto the unit disk before applying the signed angle limits. In Three.js, compose the local quaternion as neutral × local-Z roll × local-X pitch to match the Blender XYZ pose. This allows blending and reversing continuously through neutral, including simultaneous controls across different pivots. These ranges define a workable model pose envelope.

To examine the rig in Blender, select **Posture controls** in the Outliner and open **Object Properties → Custom Properties**. Adjust any of the six fields between −1 and +1. Zero restores the neutral value for that field. The GLB exports the neutral wrist and elbow target transforms. The [Phase 3 browser prototype](../../web/README.md) uses the same angle limits and solves the arm bends toward the exported wrist targets.

## 2.4 Belt and sensor mount

The strap is fitted to the torso’s surface. The strap, rear housing, and `belt_sensor_mount` all follow the lumbar bone. The mount origin is centered in the housing. Its Blender neutral basis is sensor X = world +X, Y = world +Z, Z = world −Y. In the GLB, the corresponding neutral basis is +X, +Y, +Z. Coordinates are in meters. The GLB is Y-up and the seated figure faces +Z. The Blender master is Z-up and faces −Y.

Projecting gravity into this frame gives `[0, 1, 0] g` upright. The current firmware’s gravity equations then yield near-zero pitch and roll. The signed leans and diagonals were checked against those same equations. Chest-only motion leaves the mount unchanged.

In the neutral sensor frame a physical lateral tilt rotates about sensor Z, while the pinned firmware integrates −gyro Y for roll. Phase 4 verifies both representations and records them separately in the [Virtual IMU contract and trace](../../docs/virtual-imu/README.md).

## 2.5 Pose design checks

The Blender harness evaluates 918 poses, including all 729 combinations of neutral and directional limits across three pivots, plus intermediate samples and isolated pivot checks. It checks fixed legs, hip base contact, wrist reach, body and housing clearance at the chair back, belt and housing clearance at the torso, and the rigid mount relationship. It also verifies that an isolated chest tilt moves the guide's upper endpoint and that both endpoints follow the guide during a combined lean. Maximum measured wrist-target error was 7.1 mm and maximum hip-base movement was 0.20 mm. These are rig measurements.

Khronos glTF validation reported zero errors and warnings. Three.js checks matched the Blender mount orientation across all nine named poses. Blender arm constraints and authoring drivers are design references for the browser interaction. Browser drag and canvas performance were checked in [Phase 3](../../web/README.md). The virtual sensor stream was verified in Phase 4.

## Reproduce the asset and pose checks

Use Blender 4.5.17 LTS. Run the build from this directory, passing a separate output directory. The review script accepts optional `--render stills` or `--render motion` after the output path.

```sh
blender --background --factory-startup --python-exit-code 1 --python build_mannequin.py -- /path/to/asset-output
blender --background /path/to/asset-output/seated-mannequin.blend --python-exit-code 1 --python review_mannequin.py -- /path/to/review-output
```

[Blender glTF exporter reference](https://docs.blender.org/manual/en/latest/addons/import_export/scene_gltf2.html)
