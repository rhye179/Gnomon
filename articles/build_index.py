"""Build the static card catalog from list.txt and the article template."""
from pathlib import Path
import re

root = Path(__file__).resolve().parent
cards = {}
for line in (root / "list.txt").read_text(encoding="utf-8-sig").splitlines():
    name = line.partition("#")[0].strip().removesuffix(".html")
    if not name:
        continue
    if not re.fullmatch(r"[A-Za-z0-9_-]+", name) or name in cards:
        raise ValueError(f"Invalid or duplicate article ID: {name}")
    source = (root / f"{name}.html").read_text(encoding="utf-8")
    # Keep inline markup (including TeX) intact, stopping before the body.
    start = source.index('<section class="post"')
    end = source.index('<div class="post-body">', start)
    header = source[start:source.index('</h1>', start, end) + len('</h1>')]
    if 'class="post-title"' not in header or '</section>' in header:
        raise ValueError(f"Check the article header in {name}.html")
    cards[name] = header.replace('<section ', f'<section id="{name}" ', 1) + '\n</section>\n'

(root / "catalog.html").write_text("".join(cards.values()), encoding="utf-8")
