#!/usr/bin/env python3
"""Aerith's yellow lily, redrawn as vector and animated inside the SVG (CSS keyframes), so a theme
can use it as a plain background-image. Two files:
  lily-bloom.svg  opens once from a bud, then sways (tile keystones)
  lily-loop.svg   opens, holds, closes, again and again (empty states)
Six petals in two rings (the back three a shade deeper), a green throat, six stamens with orange
anthers, a pistil, and two leaves behind."""
import os

HERE = os.path.dirname(os.path.abspath(__file__))

# one petal pointing up from the flower's centre: narrow at the base, broad, then a pointed tip
# that turns a little to one side, with a crease down its middle
PETAL = 'M0,0 C-7,-6 -12,-18 -9,-29 C-7,-35 -3,-39 1,-42 C3,-37 9,-31 9,-22 C9,-12 6,-5 0,0Z'
CREASE = 'M0,-3 C-1,-14 -1,-26 1,-39'
LEAF = 'M0,0 C8,-6 22,-8 34,-4 C24,2 10,4 0,0Z'

def petals(ring, angles, grad, delay0, mode):
    out = []
    for n, a in enumerate(angles):
        d = delay0 + n * 0.07
        anim = (f'animation:open 1.1s cubic-bezier(.3,1.5,.5,1) {d:.2f}s both' if mode == 'bloom'
                else f'animation:cycle 6s ease-in-out {d - delay0:.2f}s infinite')
        out.append(f'<g transform="rotate({a})"><g class="p" style="{anim}">'
                   f'<path d="{PETAL}" fill="url(#{grad})"/>'
                   f'<path d="{PETAL}" fill="url(#rim)"/>'
                   f'<path d="{CREASE}" fill="none" stroke="#e0901a" stroke-width="1" stroke-opacity=".55" stroke-linecap="round"/>'
                   '</g></g>')
    return ''.join(out)

def stamens(mode):
    out = []
    for n, a in enumerate(range(-150, 210, 60)):
        a += 30
        anim = ('animation:pop .5s cubic-bezier(.3,1.6,.5,1) .95s both' if mode == 'bloom'
                else 'animation:cyclest 6s ease-in-out infinite')
        out.append(f'<g transform="rotate({a})"><g class="p" style="{anim}">'
                   '<path d="M0,0 C1,-6 -1,-12 0,-17" stroke="#c9b45a" stroke-width="1.1" fill="none" stroke-linecap="round"/>'
                   '<ellipse cx="0" cy="-18" rx="1.6" ry="2.6" fill="#c8641c"/></g></g>')
    return ''.join(out)

def svg(mode):
    sway = ('animation:sway 4s ease-in-out 1.6s infinite' if mode == 'bloom' else 'animation:sway 6s ease-in-out infinite')
    leaf_anim = ('animation:leaf .7s ease-out both' if mode == 'bloom' else '')
    css = (
        '.p{transform-origin:0 0}'
        '@keyframes open{from{transform:rotate(-26deg) scale(.18,.42)}to{transform:none}}'
        '@keyframes pop{from{transform:scale(0)}to{transform:none}}'
        '@keyframes leaf{from{transform:scale(.2)}to{transform:none}}'
        '@keyframes cycle{0%,100%{transform:rotate(-26deg) scale(.18,.42)}30%,72%{transform:none}}'
        '@keyframes cyclest{0%,12%,90%,100%{transform:scale(0)}34%,70%{transform:none}}'
        '@keyframes sway{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(4deg)}}'
        '#f{transform-origin:0 30px}'
        '@media (prefers-reduced-motion:reduce){*{animation-duration:1ms!important;animation-delay:0s!important;animation-iteration-count:1!important}}')
    defs = (
        '<radialGradient id="front" cx="0" cy="0" r="44" gradientUnits="userSpaceOnUse">'
        '<stop offset="0" stop-color="#f0a21c"/><stop offset=".35" stop-color="#ffcf3a"/><stop offset=".8" stop-color="#ffe680"/><stop offset="1" stop-color="#fff6c8"/></radialGradient>'
        '<radialGradient id="back" cx="0" cy="0" r="44" gradientUnits="userSpaceOnUse">'
        '<stop offset="0" stop-color="#e08a12"/><stop offset=".4" stop-color="#f5b52a"/><stop offset=".85" stop-color="#ffd659"/><stop offset="1" stop-color="#ffeaa0"/></radialGradient>'
        '<linearGradient id="rim" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity=".0"/>'
        '<stop offset=".55" stop-color="#fff" stop-opacity=".0"/><stop offset="1" stop-color="#fff" stop-opacity=".35"/></linearGradient>'
        '<radialGradient id="throat"><stop offset="0" stop-color="#9cc84a"/><stop offset=".6" stop-color="#d9d050"/><stop offset="1" stop-color="#f0a21c" stop-opacity="0"/></radialGradient>'
        '<linearGradient id="leafg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#3f7a2e"/><stop offset="1" stop-color="#7cbf4a"/></linearGradient>'
        '<filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1.5" stdDeviation="1.5" flood-color="#6b3a10" flood-opacity=".3"/></filter>')
    leaves = (f'<g style="{leaf_anim}" class="p"><path d="{LEAF}" fill="url(#leafg)" transform="translate(2,8) rotate(18)"/>'
              f'<path d="{LEAF}" fill="url(#leafg)" transform="translate(-2,8) scale(-1,1) rotate(22)"/>'
              '<path d="M2,8 C12,6 22,9 33,10" stroke="#2f5a22" stroke-width=".8" fill="none" opacity=".6"/></g>')
    body = (f'<g id="f" style="{sway}">{leaves}<g filter="url(#sh)">'
            + petals('back', (-90, 30, 150), 'back', 0.0, mode)
            + petals('front', (-30, 90, 210), 'front', 0.18, mode)
            + '<circle r="7" fill="url(#throat)"/>' + stamens(mode)
            + ('<g class="p" style="animation:pop .4s ease-out 1.05s both">' if mode == 'bloom' else '<g class="p" style="animation:cyclest 6s ease-in-out infinite">')
            + '<path d="M0,0 L0,-11" stroke="#8fb84a" stroke-width="1.4"/><circle cy="-12" r="2" fill="#7da83a"/></g></g></g>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100"><defs>{defs}</defs><style>{css}</style>{body}</svg>')

for mode in ('bloom', 'loop'):
    p = os.path.join(HERE, '..', '..', 'ui', 'public', 'themes', 'ff7', 'fx', f'lily-{mode}.svg')
    open(p, 'w').write(svg(mode))
    print(p, os.path.getsize(p), 'bytes')
