#!/usr/bin/env python3
"""Extract the ambient particle systems of each Beat Saber environment.

Usage: python extract-world-particles.py <Beat Saber install directory>

Writes public/environments/world-particles.json. No game pixels are written, the textures it names come
from generate-particle-textures.py. Needs UnityPy. The game folder is only read.
"""
import glob
import json
import math
import os
import re
import sys

import UnityPy

PUBLIC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', 'public', 'environments'))
CATALOG = os.path.abspath(
    os.path.join(os.path.dirname(__file__), '..', '..', 'src', 'renderer', 'environment', 'environment-catalog.ts')
)
# Deliberately clean variants.
NO_PARTICLES = {'CleaniderEnvironment', 'MOSEnvironment'}
SHAPES = {0: 'sphere', 2: 'hemisphere', 5: 'box', 10: 'circle'}
# Scripts that do not change what an ambient system looks like during play.
# GraphicSettingsConditionalActivator is the player's smoke toggle.
AMBIENT_SCRIPTS = {
    'SetParticleSystemSeed', 'GraphicSettingsConditionalActivator', 'MoveAndRotateWithMainCamera',
    'ReflectionProbeBakingOverride', 'IgnoreForReflectionProbeBaking', 'DisableForVisualTestComparator',
}
# Path ids in "unity default resources".
CUBE_MESH = 10202
MODULES = {
    'InitialModule', 'ShapeModule', 'EmissionModule', 'ColorModule', 'RotationModule', 'UVModule', 'ForceModule',
}
SAMPLES = 17


def number(value):
    return round(value, 6) + 0.0


def vector(value, keys='xyz'):
    return [value[key] for key in keys]


def hermite(keys, t):
    if t <= keys[0]['time']:
        return keys[0]['value']
    for a, b in zip(keys, keys[1:]):
        if t <= b['time']:
            span = b['time'] - a['time']
            u = (t - a['time']) / span
            out_slope, in_slope = a['outSlope'] * span, b['inSlope'] * span
            if math.isinf(out_slope) or math.isinf(in_slope):
                return a['value']
            return (
                (2 * u**3 - 3 * u**2 + 1) * a['value']
                + (u**3 - 2 * u**2 + u) * out_slope
                + (-2 * u**3 + 3 * u**2) * b['value']
                + (u**3 - u**2) * in_slope
            )
    return keys[-1]['value']


def curve_value(curve, t):
    state = curve['minMaxState']
    if state == 0:
        return curve['scalar']
    if state == 1:
        return curve['scalar'] * hermite(curve['maxCurve']['m_Curve'], t)
    raise ValueError('unsupported curve mode %d' % state)


def value_range(curve):
    """Constant or random-between-two-constants values only."""
    state = curve['minMaxState']
    if state == 0:
        return [number(curve['scalar'])] * 2
    if state == 3:
        return [number(curve['minScalar']), number(curve['scalar'])]
    raise ValueError('unsupported curve mode %d' % state)


def alpha_keys(gradient):
    return [
        [number(gradient['atime%d' % i] / 65535), number(gradient['key%d' % i]['a'])]
        for i in range(gradient['m_NumAlphaKeys'])
    ]


def linear(channel):
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def multiply(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]


def rotate(q, v):
    conjugate = [-q[0], -q[1], -q[2], q[3]]
    return multiply(multiply(q, [*v, 0]), conjugate)[:3]


def mirror(v):
    """Unity is left-handed, the viewer negates z."""
    return [number(v[0]), number(v[1]), number(-v[2])]


class Scene:
    def __init__(self, root, scene_id):
        self.scene_id = scene_id
        self.data = os.path.dirname(os.path.dirname(os.path.dirname(root)))
        bundles = glob.glob(os.path.join(root, '*.bundle'))
        scene_path = '/Scenes/%s.unity' % scene_id
        prefix = 'thefirstenvironment' if scene_id == 'DefaultEnvironment' else scene_id.lower().replace('grenade', '')
        found = glob.glob(os.path.join(root, prefix + '_scenes_all_*.bundle'))
        if not found:
            raise ValueError('no scene bundle for ' + scene_id)
        scene_bundle = found[0]
        own = os.path.basename(scene_bundle).split('_scenes_')[0]
        shared = [
            f for f in bundles
            if os.path.basename(f).startswith(own + '_assets_')
            or (
                'environment' not in os.path.basename(f)
                and re.search('shared|core|duplicate|monoscripts|shader|unitybuiltin', os.path.basename(f))
            )
        ]
        extra = [os.path.join(self.data, n) for n in ('globalgamemanagers.assets', 'resources.assets')]
        self.env = UnityPy.load(scene_bundle, *shared, *extra)
        cab = None
        for obj in self.env.objects:
            if obj.type.name != 'AssetBundle':
                continue
            for path, name in obj.read_typetree().get('m_SceneHashes', []):
                if path.endswith(scene_path):
                    cab = name
        if cab is None:
            raise ValueError('scene %s is not in %s' % (scene_id, scene_bundle))
        self.files = [o.assets_file for o in self.env.objects if o.assets_file.name == cab][:1]

    def particle_systems(self):
        for obj in list(self.files[0].objects.values()):
            if obj.type.name == 'ParticleSystem':
                yield obj


def chain_of(assets, game_object):
    """Root first list of (game object, transform, sibling index)."""
    transform = None
    for entry in game_object['m_Component']:
        component = assets.objects.get(entry['component']['m_PathID'])
        if component is not None and component.type.name in ('Transform', 'RectTransform'):
            transform = component
    chain = []
    while transform is not None:
        tree = transform.read_typetree()
        owner = assets.objects[tree['m_GameObject']['m_PathID']].read_typetree()
        parent_id = tree['m_Father']['m_PathID']
        parent = assets.objects[parent_id] if parent_id else None
        index = 0
        if parent is not None:
            children = [c['m_PathID'] for c in parent.read_typetree()['m_Children']]
            index = children.index(transform.path_id)
        chain.append((owner, tree, index))
        transform = parent
    return chain[::-1]


def world_transform(chain):
    position, rotation, scale = [0, 0, 0], [0, 0, 0, 1], [1, 1, 1]
    for _, tree, _ in chain:
        local = vector(tree['m_LocalPosition'])
        offset = rotate(rotation, [local[i] * scale[i] for i in range(3)])
        position = [position[i] + offset[i] for i in range(3)]
        rotation = multiply(rotation, vector(tree['m_LocalRotation'], 'xyzw'))
        scale = [scale[i] * tree['m_LocalScale'][k] for i, k in enumerate('xyz')]
    return position, rotation, scale


def chroma_id(scene_id, chain):
    return scene_id + '.' + '.'.join('[%d]%s' % (index, owner['m_Name']) for owner, _, index in chain)


def texture_asset(texture):
    """Only the name comes from the game, generate-particle-textures.py draws the pixels."""
    kebab = re.sub('[^a-z0-9]+', '-', re.sub('(?<=[a-z])(?=[A-Z])', '-', texture.m_Name).lower()).strip('-')
    return 'textures/particle-%s.png' % kebab


def extract_system(scene, obj):
    """Returns (data, None) or (None, reason)."""
    assets = obj.assets_file
    system = obj.read_typetree()
    game_object = assets.objects[system['m_GameObject']['m_PathID']].read_typetree()
    chain = chain_of(assets, game_object)
    # The root wrapper is inactive in the file and enabled at runtime.
    inactive = [owner['m_Name'] for owner, _, _ in chain[1:] if not owner['m_IsActive']]
    if inactive:
        return None, 'inactive: ' + ', '.join(inactive)
    renderer_object, scripts = None, []
    for entry in game_object['m_Component']:
        component = assets.objects.get(entry['component']['m_PathID'])
        if component is None:
            continue
        if component.type.name == 'ParticleSystemRenderer':
            renderer_object = component
        elif component.type.name == 'MonoBehaviour':
            scripts.append(component.read(check_read=False).m_Script.deref().read().m_ClassName)
    if game_object['m_Name'].startswith('SaberBurn'):
        return None, 'saber burn mark effect (triggered by the game)'
    driven = sorted(set(scripts) - AMBIENT_SCRIPTS)
    if driven:
        return None, 'driven by light events: ' + ', '.join(driven)
    if not system['playOnAwake']:
        return None, 'playOnAwake is off (triggered by the game)'
    if renderer_object is None or not renderer_object.read_typetree()['m_Enabled']:
        return None, 'renderer disabled'
    emission = system['EmissionModule']
    bursts = emission['m_Bursts'] if emission['enabled'] else []
    rate = curve_value(emission['rateOverTime'], 0) if emission['enabled'] else 0
    if not bursts and rate <= 0:
        return None, 'no emission of its own (sub-emitter)'
    unknown = [
        key for key, value in system.items()
        if key.endswith('Module') and key not in MODULES and value.get('enabled')
    ]
    if unknown:
        return None, 'unsupported ' + ', '.join(unknown)

    initial = system['InitialModule']
    shape = system['ShapeModule']
    if not shape['enabled'] or shape['type'] not in SHAPES:
        return None, 'unsupported shape'
    renderer = renderer_object.read_typetree()
    render_mode = renderer['m_RenderMode']
    if render_mode == 4 and renderer['m_Mesh']['m_PathID'] == CUBE_MESH:
        render = 'cube'
    elif render_mode == 0:
        render = 'billboard'
    else:
        return None, 'unsupported render mode %d' % render_mode

    material = renderer_object.read().m_Materials[0].deref().read()
    material_tree = renderer_object.read().m_Materials[0].deref().read_typetree()
    keywords = material_tree.get('m_ValidKeywords') or material_tree.get('m_ShaderKeywords', '').split()
    floats = dict(material_tree['m_SavedProperties']['m_Floats'])
    colors = dict(material_tree['m_SavedProperties']['m_Colors'])
    if material.m_Shader.deref().read().m_ParsedForm.m_Name != 'Custom/CustomParticles':
        return None, 'unsupported shader'
    main = dict(material.m_SavedProperties.m_TexEnvs)['_MainTex'].m_Texture.deref().read()

    position, rotation, scale = world_transform(chain)
    lifetime = value_range(initial['startLifetime'])
    static = not system['looping']
    if static:
        count = min(initial['maxNumParticles'], int(sum(curve_value(b['countCurve'], 0) for b in bursts)))
        cycle = 0
    else:
        count = initial['maxNumParticles']
        cycle = count / rate

    color = initial['startColor']
    if color['minMaxState'] == 0:
        start_colors = [color['maxColor']] * 2
    elif color['minMaxState'] == 2:
        start_colors = [color['minColor'], color['maxColor']]
    else:
        return None, 'unsupported start color'
    tint = vector(colors['_Color'], 'rgba')
    to_linear = linear if renderer['m_ApplyActiveColorSpace'] else (lambda c: c)
    start_colors = [
        [number((to_linear(c[k]) if k != 'a' else c[k]) * tint[i]) for i, k in enumerate('rgba')]
        for c in start_colors
    ]
    alphas = [[0, 1], [1, 1]]
    if system['ColorModule']['enabled']:
        gradient = system['ColorModule']['gradient']['maxGradient']
        alphas = alpha_keys(gradient)
    data = {
        'name': game_object['m_Name'],
        'chromaId': chroma_id(scene.scene_id, chain),
        'position': mirror(position),
        'rotation': [number(-rotation[0]), number(-rotation[1]), number(rotation[2]), number(rotation[3])],
        'scale': [number(v) for v in scale],
        'render': render,
        'count': count,
        'cycle': number(cycle),
        'lifetime': lifetime,
        'speed': value_range(initial['startSpeed']),
        'size': value_range(initial['startSize']),
        'startRotation': value_range(initial['startRotation']),
        'angularVelocity': [0, 0],
        'shape': {
            'type': SHAPES[shape['type']],
            'position': mirror(vector(shape['m_Position'])),
            # Euler degrees, applied in YXZ order.
            'rotation': [number(-shape['m_Rotation']['x']), number(-shape['m_Rotation']['y']),
                         number(shape['m_Rotation']['z'])],
            'scale': [number(v) for v in vector(shape['m_Scale'])],
            'radius': number(shape['radius']['value']),
            'radiusThickness': number(shape['radiusThickness']),
            'arc': number(shape['arc']['value']),
        },
        'randomDirection': shape['randomDirectionAmount'] >= 0.5,
        'acceleration': [0, 0, 0],
        'color': start_colors,
        'alphaKeys': alphas,
        'tiles': [1, 1],
        'fps': 0,
        'followCamera': 'MoveAndRotateWithMainCamera' in scripts,
    }

    gravity = curve_value(initial['gravityModifier'], 0)
    if gravity:
        inverse = [-rotation[0], -rotation[1], -rotation[2], rotation[3]]
        data['acceleration'] = mirror(rotate(inverse, [0, -9.81 * gravity, 0]))
    spin = system['RotationModule']
    if spin['enabled']:
        data['angularVelocity'] = value_range(spin['curve'])
    force = system['ForceModule']
    if force['enabled']:
        data['offsetKeys'] = force_offsets(force, lifetime[1])
    sheet = system['UVModule']
    if sheet['enabled']:
        data['tiles'] = [sheet['tilesX'], sheet['tilesY']]
        frames = sheet['tilesX'] * sheet['tilesY']
        if sheet['timeMode'] == 2:
            data['fps'] = number(sheet['fps'])
            start = sheet['startFrame']
        else:
            # Constant per particle: a random start frame or a random frame over time.
            start = sheet['frameOverTime'] if sheet['frameOverTime']['minMaxState'] == 3 else sheet['startFrame']
        data['frame'] = [number(v * frames) for v in value_range(start)]

    smoke = '_FOGTYPE_COLOR' in keywords
    fog = smoke or '_FOGTYPE_ALPHA' in keywords or 'HEIGHT_FOG' in keywords
    data.update({
        'texture': texture_asset(main),
        'alphaChannelRed': '_ALPHACHANNEL_RED' in keywords,
        'squareAlpha': 'SQUARE_ALPHA' in keywords,
        'whiteBoost': any(k.startswith('_WHITEBOOSTTYPE_') for k in keywords),
        'alphaMultiplier': number(floats['_AlphaMultiplier']),
        'brightness': number(floats['_Intensity']),
        # In the game (bloom fog on) these take their colour from the fog texture, so unlit smoke is dark.
        'fogColor': smoke,
        'alphaBlend': floats['_BlendDstFactor'] == 10,
        'bloomAlpha': floats['_BlendSrcFactorA'] == 5,
        'fogEnabled': fog,
        'heightFogEnabled': 'HEIGHT_FOG' in keywords,
        'fogStartOffset': number(floats['_FogStartOffset']),
        'fogScale': number(floats['_FogScale']),
        # Unity clamps billboards to this fraction of the viewport, meshes are not clamped.
        'maxParticleSize': number(renderer['m_MaxParticleSize']) if render == 'billboard' else 0,
        'sortingOrder': renderer['m_SortingOrder'],
    })
    return data, None


def force_offsets(force, lifetime):
    """Displacement in metres over the particle life: the force curves integrated twice."""
    steps = 256
    dt = lifetime / steps
    velocity, offset, samples = [0, 0, 0], [0, 0, 0], [[0, 0, 0, 0]]
    for step in range(1, steps + 1):
        u = (step - 0.5) / steps
        for axis, key in enumerate('xyz'):
            next_velocity = velocity[axis] + curve_value(force[key], u) * dt
            offset[axis] += (velocity[axis] + next_velocity) / 2 * dt
            velocity[axis] = next_velocity
        if step % (steps // (SAMPLES - 1)) == 0:
            samples.append([number(step / steps), *mirror(offset)])
    return samples


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = os.path.join(sys.argv[1], 'Beat Saber_Data', 'StreamingAssets', 'aa', 'StandaloneWindows64')
    if not os.path.isdir(root):
        sys.exit('not a Beat Saber install: ' + sys.argv[1])
    UnityPy.config.FALLBACK_UNITY_VERSION = '2021.3.16f1'
    with open(CATALOG, encoding='utf-8') as file:
        ids = re.findall(r"id: '(\w+)'", file.read())
    result = {}
    for scene_id in ids:
        if scene_id in NO_PARTICLES:
            print(scene_id, '| no particles (clean variant)')
            continue
        with open(os.path.join(PUBLIC, scene_id + '.json'), encoding='utf-8') as file:
            present = {s['name'] for s in json.load(file).get('particleSystems', [])}
        scene = Scene(root, scene_id)
        added, skipped = [], []
        for obj in scene.particle_systems():
            assets = obj.assets_file
            name = assets.objects[obj.read_typetree()['m_GameObject']['m_PathID']].read_typetree()['m_Name']
            if name in present:
                skipped.append((name, 'already in the environment data'))
                continue
            data, reason = extract_system(scene, obj)
            if data is None:
                skipped.append((name, reason))
            else:
                added.append(data)
        if added:
            added.sort(key=lambda s: s['chromaId'])
            result[scene_id] = added
        print(scene_id, '| added:', ', '.join(s['name'] for s in added) or '-',
              '| skipped:', '; '.join('%s (%s)' % s for s in skipped) or '-')
    with open(os.path.join(PUBLIC, 'world-particles.json'), 'w', encoding='utf-8', newline='\n') as file:
        json.dump(result, file, separators=(',', ':'))
        file.write('\n')
    for asset in sorted({s['texture'] for systems in result.values() for s in systems}):
        if not os.path.isfile(os.path.join(PUBLIC, asset)):
            print('missing texture, add it to generate-particle-textures.py:', asset)


if __name__ == '__main__':
    main()
