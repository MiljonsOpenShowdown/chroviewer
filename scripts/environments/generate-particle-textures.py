#!/usr/bin/env python3
"""Draw the textures of public/environments/world-particles.json from formulas.

Usage: python generate-particle-textures.py

Clean room: no game pixels are read. Needs numpy and Pillow. The output is deterministic.
"""
import os

import numpy as np
from PIL import Image, ImageDraw

OUTPUT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', 'public', 'environments', 'textures'))
SEED = 1420


def grid(size):
    """Pixel centres in -1..1, so the unit circle touches the edges."""
    axis = (np.arange(size) + 0.5) / size * 2 - 1
    return np.meshgrid(axis, axis)


def smooth(low, high, value):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def fbm(size, cells, octaves, rng):
    """Value noise, normalised to 0..1."""
    total = np.zeros((size, size))
    for octave in range(octaves):
        count = cells << octave
        lattice = rng.random((count + 1, count + 1))
        position = np.arange(size) / size * count
        index = position.astype(int)
        t = position - index
        t = t * t * (3 - 2 * t)
        rows = lattice[index] * (1 - t)[:, None] + lattice[index + 1] * t[:, None]
        total += (rows[:, index] * (1 - t) + rows[:, index + 1] * t) * 0.6**octave
    return (total - total.min()) / (total.max() - total.min())


def with_mean(shape, mean, peak):
    """Scale to the wanted average, the peak limits the brightest pixels."""
    low, high = 0.0, 100.0
    for _ in range(50):
        gain = (low + high) / 2
        if np.minimum(shape * gain, peak).mean() < mean:
            low = gain
        else:
            high = gain
    return np.minimum(shape * low, peak)


def save(name, red, green, blue, alpha):
    channels = [np.full(red.shape, c) if np.isscalar(c) else c for c in (red, green, blue, alpha)]
    pixels = np.round(np.stack(channels, axis=-1) * 255).astype(np.uint8)
    Image.fromarray(pixels, 'RGBA').save(os.path.join(OUTPUT, name))


def default_particle():
    x, y = grid(64)
    edge = np.exp(-4.8)
    value = np.clip((np.exp(-4.8 * (x * x + y * y)) - edge) / (1 - edge), 0, 1)
    value /= value.max()
    save('particle-default-particle.png', value, value, value, value)


def smoke_particle(rng):
    """Patchy haze on a cube face, red channel only."""
    size = 512
    x, y = grid(size)
    field = fbm(size, 16, 3, rng) * (0.6 + 0.4 * fbm(size, 6, 3, rng))
    field *= smooth(0, 0.08, 1 - np.maximum(np.abs(x), np.abs(y)))
    # Spread the noise like a wispy smoke sprite: many dark pixels, few bright ones.
    rank = np.empty(field.size)
    rank[np.argsort(field, axis=None, kind='stable')] = np.linspace(0, 1, field.size)
    value = np.interp(rank, [0, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99, 1], [0, 0, 0.035, 0.078, 0.157, 0.341, 0.545, 0.94])
    save('particle-smoke-particle.png', value.reshape(size, size), 0.0, 0.0, 1.0)


def cloud_noise_masked(rng):
    size = 256
    x, y = grid(size)
    radius = np.hypot(x, y) + (fbm(size, 5, 3, rng) - 0.5) * 0.25
    mask = np.clip(1 - radius / 0.86, 0, 1) * smooth(0, 0.12, 1 - np.hypot(x, y))
    value = with_mean(mask * (0.45 + 1.1 * fbm(size, 6, 6, rng) ** 1.5), 0.14, 0.87)
    save('particle-cloud-noise-masked.png', value, value, value, 1.0)


def stars():
    """2x2 sheet: faint six point star, faint cross, soft glow, small disc."""
    x, y = grid(16)
    radius = np.hypot(x, y)
    angle = np.arctan2(y, x)
    six = np.exp(-8 * radius**2) + np.abs(np.cos(3 * angle)) ** 12 * np.clip(1 - radius, 0, 1) * 0.5
    cross = np.exp(-14 * radius**2) + np.abs(np.cos(2 * angle)) ** 24 * np.clip(1 - radius, 0, 1) * 0.6
    glow = 1 - smooth(0.3, 0.95, radius)
    disc = 1 - smooth(0.36, 0.52, radius)
    cells = [
        with_mean(six, 0.023, 0.35), with_mean(cross, 0.029, 0.75),
        with_mean(glow, 0.289, 1.0), with_mean(disc, 0.151, 0.97),
    ]
    value = np.block([[cells[0], cells[1]], [cells[2], cells[3]]])
    save('particle-stars.png', value, value, value, 1.0)


def bat():
    """Seven flap poses side by side, 1024x128."""
    scale = 8
    height = 128
    sheet = Image.new('L', (1024 * scale, height * scale), 0)
    draw = ImageDraw.Draw(sheet)
    for frame in range(7):
        lift = np.cos(frame / 7 * 2 * np.pi)
        centre = (frame + 0.5) * 1024 / 7

        def polygon(points):
            draw.polygon([((centre + px) * scale, (68 + py) * scale) for px, py in points], fill=255)

        for side in (-1, 1):
            tip = (side * (71 - 12 * abs(lift)), -38 * lift)
            elbow = (side * 36, -28 * lift - 19)
            # Leading edge over the elbow, then three scallops back to the body.
            edge = [(side * 5, -8), elbow, tip]
            end = (side * 4, 19)
            for part in range(3):
                a = [tip[i] + (end[i] - tip[i]) * part / 3 for i in range(2)]
                b = [tip[i] + (end[i] - tip[i]) * (part + 1) / 3 for i in range(2)]
                for step in range(1, 9):
                    t = step / 8
                    bulge = 12 * np.sin(t * np.pi)
                    edge.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - bulge * 0.55))
            polygon(edge)
            polygon([(side * 2, -13), (side * 8, -26), (side * 9, -11)])
        draw.ellipse(
            [((centre - 8) * scale, (68 - 14) * scale), ((centre + 8) * scale, (68 + 19) * scale)], fill=255
        )
    value = np.asarray(sheet.resize((1024, height), Image.LANCZOS), dtype=float) / 255
    save('particle-bat.png', value, value, value, value)


def main():
    rng = np.random.default_rng(SEED)
    default_particle()
    smoke_particle(rng)
    cloud_noise_masked(rng)
    stars()
    bat()


if __name__ == '__main__':
    main()
