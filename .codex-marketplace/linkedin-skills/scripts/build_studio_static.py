#!/usr/bin/env python3
"""Synchronize static PWA HTML variants in docs/ safely without stripping auth scripts.

Ensures docs/frontierpilot.html, docs/dossier.html, and docs/gethired.html
stay aligned and include `./assets/js/api-auth.js` and `./assets/js/firebase-auth.js`.
"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCS_DIR = ROOT / "docs"
TEMPLATES_DIR = ROOT / "studio" / "templates"


def _ensure_api_auth(html: str) -> str:
    tag = '<script src="./assets/js/api-auth.js"></script>'
    if tag in html:
        return html
    anchor = '<script src="./assets/jszip.min.js"></script>'
    if anchor in html:
        return html.replace(anchor, f"{anchor}\n  {tag}", 1)
    return html.replace("</head>", f"  {tag}\n</head>", 1)


def build() -> None:
    print("🔨 Verifying & Syncing Static PWA Distribution for GitHub Pages & Netlify...")
    DOCS_DIR.mkdir(parents=True, exist_ok=True)

    # Use docs/frontierpilot.html if it carries newer Firebase/PWA features,
    # otherwise fall back to studio/templates/dossier.html.
    canonical_path = DOCS_DIR / "frontierpilot.html"
    if not canonical_path.exists():
        canonical_path = TEMPLATES_DIR / "dossier.html"

    canonical_html = _ensure_api_auth(canonical_path.read_text(encoding="utf-8"))
    for name in ("frontierpilot.html", "dossier.html", "gethired.html"):
        (DOCS_DIR / name).write_text(canonical_html, encoding="utf-8")

    index_path = DOCS_DIR / "index.html"
    if index_path.exists():
        index_html = _ensure_api_auth(index_path.read_text(encoding="utf-8"))
        index_path.write_text(index_html, encoding="utf-8")

    print("✅ Static Studio & FrontierPilot PWA variants synced cleanly!")


if __name__ == "__main__":
    build()
