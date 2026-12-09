"""Download the step icons referenced by site/data/cohdb.json into site/img/.

Source: cohdb.com archetype pages (query-less, allowed by robots.txt) and the
/assets/races/... images they embed. Same etiquette as import_cohdb.py: fixed
User-Agent, >= 3 s between requests, 30 s timeout. Existing files are skipped,
so re-running only fetches icons that are new.

Icons are game art owned by Relic Entertainment / SEGA; this is an unofficial fan site.
Python 3.12 standard library only.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from import_cohdb import BASE, DELAY_SECONDS, TIMEOUT_SECONDS, USER_AGENT, icon_key

IMG_SRC_RE = re.compile(r'<img\b[^>]*?\bsrc="(/assets/(?:races|legacy)/[^"?#]+)"')
SAFE_KEY_RE = re.compile(r"^[a-z0-9_-]+(/[a-z0-9_-]+)*$")


def icon_urls(html: str) -> dict[str, str]:
    """icon key (as stored in cohdb.json Step.icon) -> absolute image URL."""
    out = {}
    for src in IMG_SRC_RE.findall(html):
        key = icon_key(src)
        if SAFE_KEY_RE.match(key):
            out[key] = BASE + src
    return out


def is_webp(data: bytes) -> bool:
    return data[:4] == b"RIFF" and data[8:12] == b"WEBP"


class PoliteGet:
    def __init__(self, delay: float = DELAY_SECONDS):
        self.delay = delay
        self._last = None

    def __call__(self, url: str) -> bytes:
        if "?" in url or "#" in url:
            raise ValueError(f"refusing URL with query/fragment: {url}")
        if self._last is not None:
            wait = self.delay - (time.monotonic() - self._last)
            if wait > 0:
                time.sleep(wait)
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as r:
                return r.read()
        finally:
            self._last = time.monotonic()


def wanted_icons(cohdb: dict) -> set[str]:
    keys = set()
    for a in cohdb.get("archetypes", []):
        for group in (a.get("openers") or []) + (a.get("followups") or []):
            for s in group.get("steps", []):
                if s.get("icon"):
                    keys.add(s["icon"])
    return keys


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="site/data/cohdb.json")
    ap.add_argument("--out", default="site/img")
    args = ap.parse_args(argv)

    cohdb = json.loads(Path(args.data).read_text(encoding="utf-8"))
    out = Path(args.out)
    want = sorted(k for k in wanted_icons(cohdb) if SAFE_KEY_RE.match(k))
    todo = [k for k in want if not (out / f"{k}.webp").exists()]
    print(f"icons referenced: {len(want)}, already present: {len(want) - len(todo)}, to fetch: {len(todo)}")
    if not todo:
        return 0

    get = PoliteGet()
    urls: dict[str, str] = {}
    failed: list[tuple[str, str]] = []
    for a in cohdb["archetypes"]:
        if all(k in urls for k in todo):
            break
        try:
            urls.update(icon_urls(get(a["url"]).decode("utf-8")))
        except (urllib.error.URLError, TimeoutError, OSError, ValueError, UnicodeDecodeError) as e:
            print(f"page failed: {a['url']}: {e}", file=sys.stderr)

    saved = 0
    for k in todo:
        url = urls.get(k)
        if not url:
            failed.append((k, "no image URL found on archetype pages"))
            continue
        try:
            data = get(url)
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
            failed.append((k, str(e)))
            continue
        if not is_webp(data):
            failed.append((k, "response is not a WebP image"))
            continue
        dest = out / f"{k}.webp"
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        saved += 1

    print(f"saved: {saved}, failed: {len(failed)}")
    for k, why in failed:
        print(f"  FAILED {k}: {why}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
