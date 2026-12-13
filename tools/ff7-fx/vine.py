#!/usr/bin/env python3
"""The vine for the Church theme's section titles, as an animated SVG (CSS keyframes inside it),
so the theme can use it as a background-image with no page hook. The same design as the Lottie
preview (lottie/make.py vine): a wavy stem draws itself left to right, leaves unfurl where it
passes, tendrils curl, Aerith's little flowers open and a sparkle marks the tip. It plays once
when the page loads, then the leaves and flowers stir."""
import math, os

W, H = 240, 48
X0, X1 = 6, 226
G0, GD = 0.2, 1.5            # the stem starts drawing at G0 s and takes GD s
f = lambda x: 25 + 6 * math.sin(2 * math.pi * (x - X0) / 110)
d = lambda x: 6 * 2 * math.pi / 110 * math.cos(2 * math.pi * (x - X0) / 110)

xs = [X0 + (X1 - X0) * k / 8 for k in range(9)]
h = (xs[1] - xs[0]) / 3
seg = [f'M{xs[0]:.1f},{f(xs[0]):.1f}']
for a, b in zip(xs, xs[1:]):
    seg.append(f'C{a + h:.1f},{f(a) + h * d(a):.1f} {b - h:.1f},{f(b) - h * d(b):.1f} {b:.1f},{f(b):.1f}')
STEM = ' '.join(seg)

# point and heading along the stem by arc length
pts = [(X0 + (X1 - X0) * k / 800, f(X0 + (X1 - X0) * k / 800)) for k in range(801)]
acc = [0.0]
for p, q in zip(pts, pts[1:]):
    acc.append(acc[-1] + math.dist(p, q))
def at(frac):
    L = frac * acc[-1]
    k = next(i for i in range(len(acc) - 1) if acc[i + 1] >= L)
    (x0, y0), (x1, y1) = pts[k], pts[k + 1]
    return x0, y0, math.degrees(math.atan2(y1 - y0, x1 - x0))
when = lambda frac: G0 + GD * frac

LEAF = 'M0,0 C5,-3 6,-10 0,-15 C-6,-10 -5,-3 0,0Z'
CURL = 'M0,0 C1,-5 6,-9 10,-7 C13,-5 11,-1 8,-2'
body = []
# leaves, alternating sides, a little larger towards the middle
for n, frac in enumerate((0.05, 0.12, 0.22, 0.3, 0.38, 0.5, 0.57, 0.64, 0.76, 0.84, 0.93)):
    x, y, ang = at(frac)
    side = 1 if n % 2 == 0 else -1
    rot = ang + 40 if side > 0 else ang + 140   # the leaf drawn pointing up; tilted forward, above or below
    s = 0.85 + 0.3 * math.sin(math.pi * frac)
    col = ('#6fae4a', '#86c25a', '#5c9a3e')[n % 3]
    t = when(frac)
    body.append(f'<g transform="translate({x:.1f},{y:.1f}) rotate({rot:.0f}) scale({s:.2f})"><g class="pop stir" style="animation-delay:{t:.2f}s,{t + 0.5:.2f}s">'
                f'<path d="{LEAF}" fill="{col}" stroke="#3f6a2e" stroke-width=".6"/><path d="M0,-1 L0,-12" stroke="#3f6a2e" stroke-width=".7" opacity=".7"/>'
                f'<path d="M1.4,-5 L1.4,-9" stroke="#e4f6c4" stroke-width="1" opacity=".6" stroke-linecap="round"/></g></g>')
# tendrils
for n, frac in enumerate((0.17, 0.45, 0.7, 0.89)):
    x, y, ang = at(frac)
    flip = 1 if n % 2 else -1
    t = when(frac) + 0.05
    body.append(f'<g transform="translate({x:.1f},{y:.1f}) rotate({ang:.0f}) scale(1,{flip})">'
                f'<path class="draw" d="{CURL}" pathLength="1" fill="none" stroke="#5f8f44" stroke-width="1.1" stroke-linecap="round" style="animation-delay:{t:.2f}s;animation-duration:.4s"/></g>')
# flowers: five petals round a gold heart
def flower(x, y, t, petal, edge, s):
    ps = ''.join(f'<ellipse cx="0" cy="-3.6" rx="2.6" ry="3.8" fill="{petal}" stroke="{edge}" stroke-width=".5" transform="rotate({k * 72})"/>' for k in range(5))
    return (f'<g transform="translate({x:.1f},{y:.1f}) scale({s})"><g class="pop bloom" style="animation-delay:{t:.2f}s,{t + 0.6:.2f}s">'
            f'{ps}<circle r="1.9" fill="#e0a030"/></g></g>')
for frac, dy, pc, ec, s in ((0.34, -6, '#fffaf0', '#d9c27a', 1.1), (0.61, 6, '#f7d65a', '#c99a24', 1.0), (0.995, 0, '#fffaf0', '#d9c27a', 1.3)):
    x, y, _ = at(frac)
    body.append(flower(x, y + dy, when(frac) + 0.1, pc, ec, s))
# the sparkle at the tip
x, y, _ = at(1)
body.append(f'<g transform="translate({x + 6:.1f},{y - 10:.1f})"><path class="spark" d="M0,-6 L1.3,-1.3 L6,0 L1.3,1.3 L0,6 L-1.3,1.3 L-6,0 L-1.3,-1.3Z" '
            f'fill="#fff6c8" stroke="#e0b040" stroke-width=".5" style="animation-delay:{G0 + GD + 0.15:.2f}s"/></g>')

css = ('.stem{stroke-dasharray:1;stroke-dashoffset:1;animation:draw %.1fs linear %.1fs forwards}' % (GD, G0) +
       '.draw{stroke-dasharray:1;stroke-dashoffset:1;animation:draw .4s ease-out forwards}'
       '@keyframes draw{to{stroke-dashoffset:0}}'
       '.pop{transform-origin:0 0;transform:scale(0);animation:pop .45s cubic-bezier(.3,1.7,.5,1) forwards,stir 5s ease-in-out infinite}'
       '.bloom{animation-name:pop,turn;animation-duration:.5s,9s;animation-timing-function:cubic-bezier(.3,1.7,.5,1),ease-in-out;animation-iteration-count:1,infinite}'
       '@keyframes pop{from{transform:scale(0) rotate(-30deg)}to{transform:scale(1)}}'
       '@keyframes stir{0%,100%{transform:rotate(0)}50%{transform:rotate(6deg)}}'
       '@keyframes turn{0%,100%{transform:rotate(0)}50%{transform:rotate(40deg)}}'
       '.spark{transform-box:fill-box;transform-origin:center;transform:scale(0);animation:spark 4s ease-in-out infinite}'
       '@keyframes spark{0%{transform:scale(0) rotate(0)}8%{transform:scale(1.25) rotate(45deg)}20%,100%{transform:scale(0) rotate(90deg)}}'
       '@media (prefers-reduced-motion:reduce){.stem,.draw{animation:none;stroke-dashoffset:0}.pop,.bloom{animation:none;transform:none}.spark{animation:none}}')
svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}"><style>{css}</style>'
       f'<path class="stem" d="{STEM}" pathLength="1" fill="none" stroke="#3f6a2e" stroke-width="2.4" stroke-linecap="round"/>'
       f'<path class="stem" d="{STEM}" pathLength="1" fill="none" stroke="#9ccc6a" stroke-width=".8" stroke-linecap="round" opacity=".7"/>'
       + ''.join(body) + '</svg>')
out = os.path.join(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'ui', 'public', 'themes', 'ff7', 'fx'), 'vine.svg')
open(out, 'w').write(svg)
print(out, len(svg), 'bytes')
