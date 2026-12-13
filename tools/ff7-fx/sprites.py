#!/usr/bin/env python3
"""The FF7 themes' effects cut from the Tsums' skill effects in ../gameres_jp (Cloud 953, Aerith 955,
Tifa 958): sprite strips for CSS flipbooks (each sequence padded to its largest frame, centred,
joined left to right, scaled to one frame's height) and single sprites, as WebP into
ui/public/themes/ff7/fx. Needs ImageMagick (magick) and the decrypted assets beside this repo."""
import os, subprocess, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SK = os.path.join(HERE, '..', '..', '..', 'gameres_jp', 'effect', 'skill')
OUT = os.path.join(HERE, '..', '..', 'ui', 'public', 'themes', 'ff7', 'fx')
os.makedirs(OUT, exist_ok=True)

def size(f):
    w, h = subprocess.check_output(['magick', 'identify', '-format', '%w %h', f]).decode().split()
    return int(w), int(h)

TMP = tempfile.mkdtemp()

def keyed(f):
    """The game draws some effects additively on black. Turn black into transparency (alpha = the
    brightest channel, colour divided back out) so they also sit on the light Church theme."""
    f = os.path.join(SK, f)
    opaque = float(subprocess.check_output(['magick', f, '-format', '%[fx:minima.a]', 'info:']).decode()) > 0.8
    if not opaque:
        return f
    out = os.path.join(TMP, f.replace('/', '_'))
    subprocess.check_call(['magick', f, '-alpha', 'off', '(', '+clone', '-separate', '-evaluate-sequence', 'max', ')',
                           '-compose', 'CopyOpacity', '-composite', '-channel', 'RGB', '-fx', 'a>0.004?min(1,u/a):0', '+channel', out])
    return out

def strip(name, files, px):
    files = [keyed(f) for f in files]
    mw = max(size(f)[0] for f in files)
    mh = max(size(f)[1] for f in files)
    out = os.path.join(OUT, name + '.webp')
    subprocess.check_call(['magick', *files, '-background', 'none', '-gravity', 'center', '-extent', f'{mw}x{mh}', '+append',
                           '-resize', f'x{px}', '-define', 'webp:alpha-quality=90', '-quality', '86', out])
    w, h = size(out)
    print(f'{name:18} {len(files):2} frames  {w}x{h}  {os.path.getsize(out):6} bytes')

def one(name, f, px):
    out = os.path.join(OUT, name + '.webp')
    subprocess.check_call(['magick', keyed(f), '-resize', f'{px}x{px}', '-quality', '88', '-define', 'webp:alpha-quality=90', out])
    w, h = size(out)
    print(f'{name:18}  1 frame   {w}x{h}  {os.path.getsize(out):6} bytes')

# ---- Cloud (953)
strip('cloud-crown', [f'953/game_skill_eff_cloud_03_08_0{n}.png' for n in (1, 2, 3)], 160)
strip('cloud-sword', [f'953/game_skill_eff_cloud_sword_{n:02}.png' for n in range(12)], 120)
one('cloud-burst', '953/game_skill_eff_cloud_03_02.png', 200)
one('cloud-ring', '953/game_skill_eff_cloud_06_01.png', 200)
one('cloud-crescent', '953/game_skill_eff_cloud_sword_eff_03.png', 160)
one('cloud-glowface', '953/game_skill_eff_cloud_btn_active.png', 140)
# ---- Aerith (955)
one('aerith-star', '955/particle_skilleff_aerith_eff_kira_02.png', 48)
one('aerith-twinkle', '955/particle_skilleff_aerith_kirakira_01.png', 48)
one('aerith-ring', '955/game_skill_eff_aerith_eff_08.png', 160)
# ---- Tifa (958)
one('tifa-spiral', '958/game_skill_eff_tifa_special_move_ef04.png', 64)
