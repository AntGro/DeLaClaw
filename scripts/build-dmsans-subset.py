#!/usr/bin/env python3
"""Build the DM Sans subset embedded in screenshots/lists.svg.

The Lists SVG renderer (scripts/generate-lists-svg.js) lays text out
with real DM Sans advances, so the SVG embeds the typeface itself —
one variable subset (wght axis kept) as a data-URI @font-face — or
every viewer without DM Sans installed (which is every README
viewer; it is not a system font anywhere) gets a wider fallback and
the precisely positioned text collides.

Usage:
    python3 scripts/build-dmsans-subset.py /path/to/DMSansVar.ttf

The source is the DM Sans variable font (wght axis only) as served
by Google Fonts for family=DM+Sans:wght@400;500;600;700 — the exact
font the app loads and the source of scripts/font-metrics.json.
Requires fontTools (pip install fonttools brotli). Dev-only tool:
nothing at app or generator runtime depends on Python.

Outputs (both committed, regenerated together):
    scripts/data/dmsans-subset.woff2  the subset font
    scripts/data/dmsans-subset.json   its codepoint list — the suite
        checks both canonical renders (demo + showcase) use only
        covered codepoints, so a dataset change that outgrows the
        subset fails the suite instead of silently falling back.
        Extend UNICODES below and re-run when that happens.
"""
import json
import os
import sys

from fontTools import subset

# Every codepoint the demo and showcase renders paint as text
# (measured from the lists, todos and habits renders, 2026-12-07).
# Keep sorted.
UNICODES = [
    32, 33, 34, 37, 38, 39, 40, 41, 43, 44, 45, 46, 47, 48, 49, 50,
    51, 52, 53, 54, 55, 56, 57, 58, 62, 63, 65, 66, 67, 68, 69, 70, 71,
    72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87,
    88, 89, 92, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108,
    109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121,
    122, 169, 183, 231, 232, 233, 241, 252, 8212, 8226, 8230, 8364,
]

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_WOFF2 = os.path.join(HERE, "data", "dmsans-subset.woff2")
OUT_JSON = os.path.join(HERE, "data", "dmsans-subset.json")


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = sys.argv[1]
    opts = subset.Options(flavor="woff2",
                          layout_features=["kern", "liga", "tnum", "calt"])
    font = subset.load_font(src, opts)
    ss = subset.Subsetter(opts)
    ss.populate(unicodes=UNICODES)
    ss.subset(font)
    covered = sorted(font.getBestCmap().keys())
    if covered != UNICODES:
        sys.exit(f"subset coverage mismatch: missing "
                 f"{sorted(set(UNICODES) - set(covered))}, extra "
                 f"{sorted(set(covered) - set(UNICODES))}")
    font.save(OUT_WOFF2)
    meta = {"font": "DM Sans", "codepoints": UNICODES,
            "bytes": os.path.getsize(OUT_WOFF2)}
    with open(OUT_JSON, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=1)
        fh.write("\n")
    print(f"wrote {OUT_WOFF2} ({meta['bytes']} bytes, "
          f"{len(UNICODES)} codepoints) and {OUT_JSON}")


if __name__ == "__main__":
    main()
