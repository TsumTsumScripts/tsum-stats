#!/usr/bin/env python3
"""Falling petals that spin and turn over as they fall, as one animated SVG. The animation runs
inside the SVG (CSS keyframes), so a theme can use it as a plain background-image: no page hook.
Each petal nests four groups: fall (top to bottom, drifting), sway (side to side), spin (in the
plane) and turn (scaleX through zero, so it shows its edge, then its back, which is shaded).
Args: [width height count name]; the theme uses the default, 1600 1000 34 petals.svg, shown cover."""
import os, random, sys

W, H = (int(sys.argv[1]), int(sys.argv[2])) if len(sys.argv) > 2 else (1600, 1000)
random.seed(7)
# Her skill's two petals: golden at the stem shading to magenta-pink, and yellow shading to pale pink.
# (stem, middle, tip, back-side shade)
COLS = [('#f4b43c', '#f0707a', '#e04c8c', '#9c2456'), ('#f8c440', '#ffd862', '#f6a6cc', '#c0704a')]
# her petal: a pointed stem end at the top, a broad rounded end with a small notch at the bottom
PETAL = 'M-5,-15 C-3,-13 3,-8 7,-1 C10,4 9,9 5,9 C4,11 1,11 -1,10 C-6,10 -9,6 -7,1 C-6,-4 -5,-10 -5,-15Z'

defs, css, body = [], [], []
for n, (a, m, b, _) in enumerate(COLS):
    defs.append(f'<linearGradient id="g{n}" x1=".35" y1="0" x2=".6" y2="1"><stop offset="0" stop-color="{a}"/><stop offset=".55" stop-color="{m}"/><stop offset="1" stop-color="{b}"/></linearGradient>')
# a soft sheen across the broad end, and the soft edge the game's petals have
defs.append('<radialGradient id="sh" cx="60%" cy="55%" r="50%"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>')
defs.append('<filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation=".55"/></filter>')
css.append('.t{transform-box:fill-box;transform-origin:center}')
css.append('@keyframes sway{from{transform:translateX(-1px)}to{transform:translateX(var(--a))}}')
css.append('@keyframes spin{to{transform:rotate(360deg)}}')
css.append('@keyframes turn{0%{transform:scale(1,1)}50%{transform:scale(-1,.92)}100%{transform:scale(1,1)}}')
css.append('@keyframes back{0%,100%{opacity:0}50%{opacity:.4}}')
N = int(sys.argv[3]) if len(sys.argv) > 3 else 34
for n in range(N):
    x = 12 + (W - 24) * (n + random.random() * .8) / N
    drift = random.uniform(-40, 40) * max(1, H / 600)
    dur = random.uniform(9, 15) * max(1, H / 600) * .8
    delay = -random.uniform(0, dur)
    size = random.uniform(1.0, 1.6) if W < 800 else random.uniform(.8, 1.25)
    sway, amp = random.uniform(2.2, 3.6), random.choice((-1, 1)) * random.uniform(14, 30)
    spin = random.uniform(4, 9) * random.choice((-1, 1))
    turn = random.uniform(1.6, 3.2)
    col = 0 if random.random() < .6 else 1
    css.append(f'@keyframes f{n}{{from{{transform:translate({x:.0f}px,-20px)}}to{{transform:translate({x + drift:.0f}px,{H + 20}px)}}}}')
    body.append(
        f'<g style="animation:f{n} {dur:.1f}s linear {delay:.1f}s infinite">'
        f'<g style="--a:{amp:.0f}px;animation:sway {sway:.1f}s ease-in-out {delay:.1f}s infinite alternate">'
        f'<g class="t" style="animation:spin {abs(spin):.1f}s linear {delay:.1f}s infinite{" reverse" if spin < 0 else ""}">'
        f'<g class="t" style="animation:turn {turn:.1f}s ease-in-out {delay:.1f}s infinite">'
        f'<g filter="url(#soft)" transform="scale({size:.2f})"><path d="{PETAL}" fill="url(#g{col})"/><path d="{PETAL}" fill="url(#sh)"/>'
        f'<path d="{PETAL}" fill="{COLS[col][3]}" style="animation:back {turn:.1f}s ease-in-out {delay:.1f}s infinite"/></g>'
        '</g></g></g></g>')

svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" preserveAspectRatio="xMidYMid slice">'
       f'<defs>{"".join(defs)}</defs><style>{"".join(css)}'
       '@media (prefers-reduced-motion:reduce){*{animation-play-state:paused!important}}</style>'
       + ''.join(body) + '</svg>')
out = os.path.join(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'ui', 'public', 'themes', 'ff7', 'fx'), sys.argv[4] if len(sys.argv) > 4 else 'petals.svg')
open(out, 'w').write(svg)
print(out, len(svg), 'bytes')
