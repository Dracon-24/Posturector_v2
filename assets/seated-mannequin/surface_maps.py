"""Bake repeatable A1 material detail into compact glTF textures."""

import bpy
import numpy as np


SIZE = 256
U, V = np.meshgrid(np.arange(SIZE, dtype=float) / SIZE, np.arange(SIZE, dtype=float) / SIZE)


def noise(frequency, rng):
    lattice = rng.uniform(-1, 1, (frequency, frequency))
    x, y = U * frequency, V * frequency
    i, j = x.astype(int), y.astype(int)
    x, y = x - i, y - j
    x, y = x * x * (3 - 2 * x), y * y * (3 - 2 * y)
    a, b = lattice[j, i], lattice[j, (i + 1) % frequency]
    c, d = lattice[(j + 1) % frequency, i], lattice[(j + 1) % frequency, (i + 1) % frequency]
    return (a + (b - a) * x) * (1 - y) + (c + (d - c) * x) * y


def weave(count_u, count_v):
    warp, weft = U * count_u * np.pi, V * count_v * np.pi
    # Alternate which thread crosses over at each intersection.
    return 0.35 * (np.cos(2 * warp) + np.cos(2 * weft)) + 0.65 * np.cos(warp) * np.cos(weft)


def make_image(name, rgb, color_space):
    image = bpy.data.images.new(name, width=SIZE, height=SIZE, alpha=False)
    image.colorspace_settings.name = color_space
    rgba = np.ones((SIZE, SIZE, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(rgb, 0, 1)
    image.pixels.foreach_set(rgba.ravel())
    image.pack()
    return image


def surface_detail(material, style):
    rng = np.random.default_rng(27)
    grain = noise(64, rng)
    if style == "composite":
        mottling = 0.017 * noise(6, rng) + 0.028 * noise(22, rng) + 0.072 * grain
        relief = 0.019 * grain + 0.006 * noise(24, rng)
    elif style == "belt":
        threads = weave(24, 14)
        seam = np.exp(-((V - 0.12) / 0.021) ** 2) + np.exp(-((V - 0.88) / 0.021) ** 2)
        stitches = seam * np.maximum(0, np.cos(U * 2 * np.pi * 24)) ** 2
        mottling = 0.32 * threads + 0.09 * grain + 0.56 * stitches
        relief = 0.10 * threads + 0.10 * stitches
    elif style == "upholstery":
        threads = weave(38, 34)
        mottling = 0.23 * threads + 0.15 * grain + 0.08 * noise(9, rng)
        relief = 0.14 * threads + 0.06 * grain
    else:
        phase = 2 * np.pi * (12 * U + 0.22 * noise(4, rng) + 0.095 * np.sin(4 * np.pi * V))
        fibers = np.sin(phase) * 0.22 + np.sin(phase * 2) * 0.075
        mottling = fibers + 0.055 * grain
        relief = 0.06 * fibers + 0.014 * grain

    color = np.array(material.diffuse_color[:3]) * (1 + mottling[:, :, None])
    srgb = np.where(color <= 0.0031308, 12.92 * color, 1.055 * color ** (1 / 2.4) - 0.055)
    dx = np.roll(relief, 1, axis=1) - np.roll(relief, -1, axis=1)
    dy = np.roll(relief, 1, axis=0) - np.roll(relief, -1, axis=0)
    normal = np.stack((dx, dy, np.ones_like(dx)), axis=2)
    normal = 0.5 + 0.5 * normal / np.linalg.norm(normal, axis=2, keepdims=True)

    nodes = material.node_tree.nodes
    links = material.node_tree.links
    shader = nodes.get("Principled BSDF")
    color_node = nodes.new("ShaderNodeTexImage")
    color_node.image = make_image(f"{material.name} color", srgb, "sRGB")
    links.new(color_node.outputs["Color"], shader.inputs["Base Color"])
    normal_node = nodes.new("ShaderNodeTexImage")
    normal_node.image = make_image(f"{material.name} normal", normal, "Non-Color")
    normal_map = nodes.new("ShaderNodeNormalMap")
    links.new(normal_node.outputs["Color"], normal_map.inputs["Color"])
    links.new(normal_map.outputs["Normal"], shader.inputs["Normal"])
