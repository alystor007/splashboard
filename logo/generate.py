#!/usr/bin/env python3
"""splashboard logo generator — oscilloscope-pulse mark in a rounded tile.

Metaphor: the hero scope. A quiet baseline that erupts into one spike = the
engine firing. Reads at 16px (favicon) because it is ONE stroke, no fine detail.

Parametric: tweak the constants, re-run, re-check ASCII, re-emit the SVG.
"""
import base64
import io
import os

# ── geometry (viewBox 0 0 100 100) ──
VB = 100
TILE_R = 20          # background corner radius
TRACE = [(16, 66), (34, 66), (46, 30), (58, 66), (84, 66)]  # y-down coords
STROKE = 7
DOT_R = 4.2          # head dot at the trace end
GRID_Y = 66          # faint baseline graticule line

BG = "#12151a"       # panel
LINE = "#232a34"     # hairline (tile edge + graticule)
ACC = "#45d68a"      # accent (matches mockup --acc)

HERE = os.path.dirname(os.path.abspath(__file__))


def segments():
    """(a, b) for each polyline leg — for the ASCII harness."""
    return list(zip(TRACE, TRACE[1:]))


def stroke_d():
    return "M" + " L".join(f"{x} {y}" for x, y in TRACE)


def build():
    """Return (strokes, fills) in the shape the ASCII harness expects."""
    strokes = [(TRACE, float(STROKE))]
    fills = []
    return strokes, fills


def bbox(st, fi):
    return 0, 0, VB, VB


def svg():
    grid = (f'<line x1="13" y1="{GRID_Y}" x2="{VB-13}" y2="{GRID_Y}" '
            f'stroke="{LINE}" stroke-width="2"/>')
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {VB} {VB}">
  <defs>
    <filter id="g" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="4" result="b"/>
      <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>
  <rect width="{VB}" height="{VB}" rx="{TILE_R}" fill="{BG}"/>
  <rect x="1" y="1" width="{VB-2}" height="{VB-2}" rx="{TILE_R-1}" fill="none"
        stroke="{LINE}" stroke-width="1.5" opacity="0.7"/>
  {grid}
  <path d="{stroke_d()}" fill="none" stroke="{ACC}" stroke-width="{STROKE}"
        stroke-linecap="round" stroke-linejoin="round" filter="url(#g)"/>
  <circle cx="{TRACE[-1][0]}" cy="{TRACE[-1][1]}" r="{DOT_R}" fill="{ACC}"/>
</svg>'''


def favicon_uri():
    raw = base64.b64encode(svg().encode()).decode()
    return "data:image/svg+xml;base64," + raw


def main():
    out = os.path.join(HERE, "logo.svg")
    with io.open(out, "w") as f:
        f.write(svg())
    uri = favicon_uri()
    with io.open(os.path.join(HERE, "icon-uri.txt"), "w") as f:
        f.write(uri)
    print(f"wrote {out} ({os.path.getsize(out)} bytes)")
    print(f"wrote icon-uri.txt ({len(uri)} chars)")


if __name__ == "__main__":
    main()
