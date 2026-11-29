"""Packs the spec 2 source folders that build.mjs wrote, with smalltv-mod's own packer and validator,
and renders previews.json's scenes with its native renderer (the device's compositor and font).

  python3 pack.py FIRMWARE_REPO [EXTRA_SOURCE_DIR ...]

FIRMWARE_REPO is a checkout of https://github.com/giovi321/smalltv-mod (its tools/ need Pillow and a C++
compiler; see its docs, "Create a source theme"). Extra source folders, such as ../personal/src-smooth,
are packed next to themselves as <folder>.stheme, without previews.
"""
import json
import struct
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(Path(sys.argv[1]).resolve() / 'tools'))
from PIL import Image  # noqa: E402
from theme_pack import build  # noqa: E402
from theme_native import run, validate_package  # noqa: E402

NAMES = {'segmented': 'ha-dashboard', 'smooth': 'ha-dashboard-smooth'}


def pack(source, output):
    output.write_bytes(build(source))
    meta = validate_package(output)
    print(f'{output.name}: {output.stat().st_size} bytes, {meta["name"]} {meta["version"]}')


def frames(package, when, values, fps=1, count=1):
    """The device's frames from `when` on, as 240x240 RGB byte strings."""
    epoch = int(datetime.fromisoformat(when).replace(tzinfo=timezone.utc).timestamp())
    with tempfile.TemporaryDirectory() as scratch:
        raw = Path(scratch) / 'frames.rgb'
        run('preview', package, raw, epoch, fps, count, *(f'{k}={v}' for k, v in values.items()))
        data = raw.read_bytes()
    if data[:12] != b'STP1' + struct.pack('<HHHH', 240, 240, fps, count):
        raise ValueError('unexpected preview header')
    size = 240 * 240 * 3
    return [data[12 + i * size:12 + (i + 1) * size] for i in range(count)]


for style, name in NAMES.items():
    pack(HERE / f'src-{style}', HERE / f'{name}.stheme')
scenes = json.loads((HERE / 'previews.json').read_text())
for scene in scenes['stills']:
    rgb = frames(HERE / f'{NAMES[scene["style"]]}.stheme', scene['time'], scene['data'])[0]
    Image.frombytes('RGB', (240, 240), rgb).resize((480, 480), Image.NEAREST).save(HERE / scene['file'])
# README animations: frame strips at 4 fps (250 ms) for docs/make-gifs.py.
strips = HERE.parent / 'docs' / 'frames'
strips.mkdir(parents=True, exist_ok=True)
for clip in scenes['clips']:
    rgba = b''.join(Image.frombytes('RGB', (240, 240), f).convert('RGBA').tobytes()
                    for f in frames(HERE / f'{NAMES[clip["style"]]}.stheme', clip['time'], clip['data'], 4, clip['seconds'] * 4))
    (strips / f'{clip["name"]}.rgba').write_bytes(rgba)
    print(f'{clip["name"]}: {clip["seconds"] * 4} frames')
for extra in sys.argv[2:]:
    folder = Path(extra).resolve()
    name = NAMES[folder.name.removeprefix('src-')]
    pack(folder, folder.parent / f'{name}.stheme')
