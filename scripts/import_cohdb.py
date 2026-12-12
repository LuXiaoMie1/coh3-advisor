#!/usr/bin/env python3
"""Import public cohdb.com pages into site/data/cohdb.json (schema: docs/schema.md section 1).

Usage:
    python scripts/import_cohdb.py --output site/data/cohdb.json [--fixtures-dir DIR]

Network mode requests ONLY query-less URLs (robots.txt of cohdb forbids parameters):
    /build_orders, /build_orders/{slug}, /battlegroups
with >= 3 s between requests, a fixed User-Agent and a 30 s timeout.

Fixtures mode (--fixtures-dir) reads local HTML instead of the network. File names:
    build_orders.html                    index page
    battlegroups.html                    battlegroup page
    build_orders_<slug with / -> _>.html archetype page, e.g.
                                         build_orders_americans_barracks_motor_pool.html

Empty index: for a few days after a patch /build_orders says "No build order data
available for this patch" while the archetype pages already have data. Then the
archetype slugs of the existing output file are fetched and index_variants is [].

Fail-closed: any fetch/parse failure, fewer than 10 archetypes or fewer than 20
battlegroups -> nothing is written (an existing output file is left untouched),
the reason goes to stderr and the exit code is 1. Output is written to a temp
file in the target directory and then renamed into place.

Parsing (parse_index / parse_archetype / parse_battlegroups) is pure: HTML str in, dict out.
Python 3.12 standard library only.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

BASE = "https://cohdb.com"
USER_AGENT = "coh3-advisor-importer/1 (+https://github.com/)"
DELAY_SECONDS = 3.0
TIMEOUT_SECONDS = 30
IMPORTER_VERSION = "1"
MIN_ARCHETYPES = 10
MIN_BATTLEGROUPS = 20
INDEX_EMPTY_TEXT = "No build order data available for this patch"

SLUG_FACTION = {
    "americans": "usf",
    "british_africa": "british",
    "germans": "wehrmacht",
    "afrika_korps": "dak",
}
ICON_FACTION = {  # /assets/common/factions/<key>_mipped-...
    "american": "usf",
    "british": "british",
    "german": "wehrmacht",
    "afrika_korps": "dak",
    "afrika_corps": "dak",
}
PANEL_MODE = {"all": "all", "ones": "1v1", "twos": "2v2", "threes": "3v3", "fours": "4v4"}
BANDS = ("lt1000", "1000-1200", "1200-1400", "1400-1600", "1600-1800", "1800+")


class ParseError(Exception):
    """Page fetched but not in the expected shape (or a request was refused)."""


class IndexEmpty(ParseError):
    """Index page is intact but cohdb lists no build orders for the latest patch yet."""


# --------------------------------------------------------------------------
# Minimal DOM + token stream
# --------------------------------------------------------------------------
VOID = {"img", "br", "hr", "input", "meta", "link", "source", "wbr", "col", "area", "base", "embed"}


class Node:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag, attrs=None, parent=None):
        self.tag = tag
        self.attrs = dict(attrs or {})
        self.children = []  # Node or str
        self.parent = parent

    def iter(self):
        yield self
        for c in self.children:
            if isinstance(c, Node):
                yield from c.iter()

    def text(self):
        out = []
        for c in self.children:
            out.append(c if isinstance(c, str) else c.text())
        return "".join(out)

    def tokens(self):
        """Document-order tokens: ('text', str) for non-blank text, ('img', attrs) for images."""
        for c in self.children:
            if isinstance(c, str):
                s = " ".join(c.split())
                if s:
                    yield ("text", s)
            else:
                if c.tag == "img":
                    yield ("img", c.attrs)
                elif c.tag in ("script", "style"):
                    continue
                else:
                    yield from c.tokens()


class _Builder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#root")
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        n = Node(tag, [(k, v if v is not None else "") for k, v in attrs], self.cur)
        self.cur.children.append(n)
        if tag not in VOID:
            self.cur = n

    def handle_startendtag(self, tag, attrs):
        n = Node(tag, [(k, v if v is not None else "") for k, v in attrs], self.cur)
        self.cur.children.append(n)

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        n = self.cur
        while n is not None and n.tag != tag:
            n = n.parent
        if n is not None and n.parent is not None:
            self.cur = n.parent

    def handle_data(self, data):
        self.cur.children.append(data)


def parse_dom(html: str) -> Node:
    b = _Builder()
    b.feed(html)
    b.close()
    return b.root


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------
def to_int(s: str) -> int:
    return int(s.replace(",", "").strip())


def to_rate(pct: str) -> float:
    m = re.fullmatch(r"\s*([\d.]+)\s*%\s*", pct)
    if not m:
        raise ParseError(f"not a percentage: {pct!r}")
    return round(float(m.group(1)) / 100, 4)


def make_rec(wins: int, losses: int, pct: str) -> dict:
    return {"wins": wins, "losses": losses, "games": wins + losses, "winrate": to_rate(pct)}


def normalize_dashes(s: str) -> str:
    return s.replace("−", "-").replace("–", "-").replace("—", "-")


def parse_signed(s: str) -> float:
    """'+ 4.82', '− 0.28', '- 1.74' -> float."""
    t = normalize_dashes(s).replace(" ", "")
    if not re.fullmatch(r"[+-]?\d+(?:\.\d+)?", t):
        raise ParseError(f"not a signed number: {s!r}")
    return float(t)


def parse_patch(root: Node) -> str:
    for n in root.iter():
        if n.tag == "a":
            t = " ".join(n.text().split())
            m = re.fullmatch(r"(\S+) \(latest\)", t)
            if m:
                return m.group(1)
    raise ParseError("patch label '(latest)' not found")


def icon_key(src: str) -> str:
    path = urlsplit(src).path
    path = re.sub(r"^/assets/races/", "", path)
    path = path.lstrip("/")
    path = re.sub(r"-[0-9a-f]{16,}(?=\.\w+$)", "", path)
    return re.sub(r"\.\w+$", "", path)


def find_section(root: Node, heading: str, required=True):
    for n in root.iter():
        if n.tag == "h3" and " ".join(n.text().split()).lower() == heading.lower():
            return n.parent
    if required:
        raise ParseError(f"section {heading!r} not found")
    return None


GAMES_RE = re.compile(r"^([\d,]+) games$")


def parse_step_cards(section: Node, label_required: bool):
    """Cards = a '<label> / N games' header followed by (img, step name) pairs."""
    cards = []
    prev_text = None
    pending_icon = None
    for kind, val in section.tokens():
        if kind == "img":
            pending_icon = icon_key(val.get("src", ""))
            continue
        m = GAMES_RE.match(val)
        if m:
            card = {"games": to_int(m.group(1)), "steps": []}
            if label_required:
                card = {"label": prev_text, **card}
            cards.append(card)
            prev_text = None
            pending_icon = None
            continue
        if pending_icon is not None and cards:
            cards[-1]["steps"].append({"name": val, "icon": pending_icon})
            pending_icon = None
        prev_text = val
    return cards


# --------------------------------------------------------------------------
# Archetype page
# --------------------------------------------------------------------------
def parse_archetype(html: str) -> dict:
    root = parse_dom(html)
    # the site header also has an <h1>; the archetype title sits beside the "Games Analyzed" stat
    h1 = next((n for n in root.iter()
               if n.tag == "h1" and "Games Analyzed" in n.parent.text()), None)
    if h1 is None:
        raise ParseError("archetype page: title <h1> with 'Games Analyzed' not found")
    name = " ".join(h1.text().split())
    patch = parse_patch(root)

    # --- modes (tab buttons) ---
    modes = {}
    for n in root.iter():
        panel = n.attrs.get("data-tab-panel")
        if n.tag == "button" and panel in PANEL_MODE:
            t = " ".join(n.text().split())
            g = re.search(r"([\d,]+) games", t)
            w = re.search(r"([\d,]+)W", t)
            l = re.search(r"([\d,]+)L\b", t)
            p = re.search(r"([\d.]+%)", t)
            if g and w and l and p:
                modes[PANEL_MODE[panel]] = make_rec(to_int(w.group(1)), to_int(l.group(1)), p.group(1))
            elif "No data" in t:
                modes[PANEL_MODE[panel]] = None
            else:
                raise ParseError(f"archetype {name}: cannot parse mode tab {panel}: {t!r}")
    if set(modes) != set(PANEL_MODE.values()):
        raise ParseError(f"archetype {name}: mode tabs found {sorted(modes)}")
    if modes["all"] is None:
        raise ParseError(f"archetype {name}: 'all' mode has no data")

    # --- bands (panels) ---
    bands = {}
    for n in root.iter():
        panel = n.attrs.get("data-panel")
        if panel in PANEL_MODE and "data-tab-target" in n.attrs:
            cells = {}
            for cell in n.iter():
                cls = cell.attrs.get("class", "")
                if cell.tag == "div" and "rounded-xl" in cls and "p-3" in cls:
                    toks = [v for k, v in cell.tokens() if k == "text"]
                    cells[band_key(toks[0])] = band_value(toks[1:], name, toks[0])
            if set(cells) != set(BANDS):
                raise ParseError(f"archetype {name}: bands in panel {panel}: {sorted(cells)}")
            bands[PANEL_MODE[panel]] = {b: cells[b] for b in BANDS}
    if set(bands) != set(PANEL_MODE.values()):
        raise ParseError(f"archetype {name}: band panels found {sorted(bands)}")

    # --- builds / followups / tech paths ---
    bo = find_section(root, "Build Order")
    openers = parse_step_cards(bo, label_required=True)
    if not openers or openers[0]["label"] != "Most Common" or not openers[0]["steps"]:
        raise ParseError(f"archetype {name}: Build Order block malformed")
    fu_sec = find_section(root, "Common Followups", required=False)
    followups = parse_step_cards(fu_sec, label_required=False) if fu_sec is not None else []

    tp = find_section(root, "Tech Paths")
    texts = [v for k, v in tp.tokens() if k == "text"]
    tech = []
    for i, t in enumerate(texts):
        m = GAMES_RE.match(t)
        if m and i >= 1 and i + 1 < len(texts):
            path = [p.strip() for p in re.split(r"\s+[→⇒➜➔>»›]+\s+|\s+->\s+", texts[i - 1]) if p.strip()]
            tech.append({"path": path, "games": to_int(m.group(1)), "share": to_rate(texts[i + 1])})
    if not tech:
        raise ParseError(f"archetype {name}: no tech paths parsed")

    return {"name": name, "patch": patch, "modes": modes, "bands": bands,
            "openers": openers, "followups": followups, "tech_paths": tech}


def band_key(label: str) -> str:
    s = normalize_dashes(label).strip()
    if s.lower().startswith("under"):
        return "lt1000"
    if s == "1800+":
        return "1800+"
    m = re.fullmatch(r"(\d+)\s*-\s*(\d+)", s)
    if m:
        key = f"{m.group(1)}-{m.group(2)}"
        if key in BANDS:
            return key
    raise ParseError(f"unknown ELO band label: {label!r}")


def band_value(toks, name, label):
    joined = " ".join(toks)
    if "No data" in joined:
        return None
    p = re.search(r"([\d.]+%)", joined)
    g = re.search(r"([\d,]+)g\b", joined)
    if not (p and g):
        raise ParseError(f"archetype {name}: band {label!r} unparsable: {joined!r}")
    return {"winrate": to_rate(p.group(1)), "games": to_int(g.group(1))}


# --------------------------------------------------------------------------
# Index page
# --------------------------------------------------------------------------
def parse_index(html: str) -> dict:
    root = parse_dom(html)
    slugs: list[str] = []
    variants = []
    for a in root.iter():
        href = a.attrs.get("href", "") if a.tag == "a" else ""
        if not href.startswith("/build_orders/"):
            continue
        u = urlsplit(href)
        slug = u.path[len("/build_orders/"):].strip("/")
        if slug.count("/") != 1:
            continue
        prefix = slug.split("/")[0]
        if prefix not in SLUG_FACTION:
            raise ParseError(f"index: unknown faction slug {prefix!r} in {href}")
        if slug not in slugs:
            slugs.append(slug)
        q = parse_qs(u.query)
        if "variant" in q:
            toks = [v for k, v in a.tokens() if k == "text"]
            joined = " ".join(toks)
            m = re.search(r"Record\s+([\d,]+)\s+\S+\s+([\d,]+)", joined)
            g = re.search(r"Games\s+([\d,]+)", joined)
            if not (toks and m and g):
                raise ParseError(f"index: cannot read stats for {href}: {joined!r}")
            wins, losses = to_int(m.group(1)), to_int(m.group(2))
            if wins + losses != to_int(g.group(1)):
                raise ParseError(f"index: record/games mismatch for {href}")
            variant = q["variant"][0]
            base = re.split(r"\s+[–—·-]\s+", toks[0])[0]
            variants.append({
                "faction": SLUG_FACTION[prefix], "parent_slug": slug, "variant": variant,
                "name": f"{base} · {variant}", "wins": wins, "losses": losses,
                "games": wins + losses,
            })
    if not slugs:
        if INDEX_EMPTY_TEXT in root.text():
            raise IndexEmpty("index: cohdb lists no build orders for the latest patch yet")
        raise ParseError("index: no archetype links found")
    return {"archetype_slugs": slugs, "variants": variants}


# --------------------------------------------------------------------------
# Battlegroups page
# --------------------------------------------------------------------------
def parse_battlegroups(html: str) -> dict:
    root = parse_dom(html)
    patch = parse_patch(root)
    toks = list(root.tokens())
    faction = None
    out = []
    i = 0
    last_text = None
    while i < len(toks):
        kind, val = toks[i]
        if kind == "img":
            m = re.search(r"/assets/common/factions/([a-z_]+?)_mipped", val.get("src", ""))
            if m:
                if m.group(1) not in ICON_FACTION:
                    raise ParseError(f"battlegroups: unknown faction icon {m.group(1)!r}")
                faction = ICON_FACTION[m.group(1)]
            i += 1
            continue
        if val == "Record" and faction and last_text:
            try:
                wins, losses = to_int(toks[i + 1][1]), to_int(toks[i + 3][1])
                if toks[i + 4][1] != "Win%":
                    raise ValueError("Win% label")
                pct = toks[i + 5][1]
                j = i + 6
                adjusted = None
                if toks[j][1] == "Adjusted":
                    adjusted = parse_signed(toks[j + 1][1])
                    j += 2
                if toks[j][1] != "Selections":
                    raise ValueError("Selections label")
                selections = to_int(toks[j + 1][1])
            except (IndexError, ValueError, ParseError) as e:
                raise ParseError(f"battlegroups: card for {last_text!r} malformed: {e}") from e
            rec = make_rec(wins, losses, pct)
            out.append({"faction": faction, "name": last_text, "wins": wins, "losses": losses,
                        "games": rec["games"], "winrate": rec["winrate"],
                        "adjusted": adjusted, "selections": selections})
            i = j + 2
            continue
        last_text = val
        i += 1
    if not out:
        raise ParseError("battlegroups: no battlegroup cards found")
    return {"patch": patch, "battlegroups": out}


# --------------------------------------------------------------------------
# I/O
# --------------------------------------------------------------------------
class Fetcher:
    """Polite HTTP GET: query-less URLs only, spaced requests, fixed UA, timeout."""

    def __init__(self, delay: float = DELAY_SECONDS):
        self.delay = delay
        self._last = None
        self.urls: list[str] = []

    def __call__(self, url: str) -> str:
        if "?" in url or "#" in url:
            raise ParseError(f"refusing to request URL with query/fragment (robots.txt): {url}")
        if self._last is not None:
            wait = self.delay - (time.monotonic() - self._last)
            if wait > 0:
                time.sleep(wait)
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as r:
                if "?" in r.geturl():
                    raise ParseError(f"redirected to a URL with a query string: {r.geturl()}")
                body = r.read().decode("utf-8", errors="strict")
        except (urllib.error.URLError, TimeoutError, UnicodeDecodeError, OSError) as e:
            raise ParseError(f"fetch failed for {url}: {e}") from e
        finally:
            self._last = time.monotonic()
        self.urls.append(url)
        return body


class FixtureFetcher:
    def __init__(self, directory: Path):
        self.dir = Path(directory)
        self.urls: list[str] = []

    def __call__(self, url: str) -> str:
        path = urlsplit(url).path.strip("/")
        fname = path.replace("/", "_") + ".html"
        f = self.dir / fname
        if not f.is_file():
            raise ParseError(f"fixture missing for {url}: {f}")
        self.urls.append(url)
        return f.read_text(encoding="utf-8")


def build_dataset(fetch, known_slugs=None) -> dict:
    try:
        index = parse_index(fetch(f"{BASE}/build_orders"))
    except IndexEmpty:
        # Right after a patch the index is empty for a while although the archetype pages
        # already have data: fetch the archetypes of the previous output instead.
        if not known_slugs:
            raise
        index = {"archetype_slugs": list(known_slugs), "variants": [], "from_previous_output": True}
    slugs = index["archetype_slugs"]
    if not index.get("from_previous_output") and len(slugs) < MIN_ARCHETYPES:
        raise ParseError(f"only {len(slugs)} archetypes found (< {MIN_ARCHETYPES})")
    bg = parse_battlegroups(fetch(f"{BASE}/battlegroups"))
    if len(bg["battlegroups"]) < MIN_BATTLEGROUPS:
        raise ParseError(f"only {len(bg['battlegroups'])} battlegroups found (< {MIN_BATTLEGROUPS})")
    if int(bg["patch"].split(".")[0]) < 3:  # 本站只收 3.0 之後的資料
        raise ParseError(f"patch {bg['patch']} is before 3.0")

    archetypes = []
    for slug in slugs:
        url = f"{BASE}/build_orders/{slug}"
        a = parse_archetype(fetch(url))
        if a["patch"] != bg["patch"]:
            raise ParseError(f"patch mismatch: {slug} is {a['patch']}, battlegroups is {bg['patch']}")
        archetypes.append({
            "faction": SLUG_FACTION[slug.split("/")[0]], "slug": slug, "name": a["name"], "url": url,
            "modes": a["modes"], "bands": a["bands"], "openers": a["openers"],
            "followups": a["followups"], "tech_paths": a["tech_paths"],
        })

    return {
        "meta": {
            "source": "cohdb.com",
            "source_urls": list(fetch.urls) if hasattr(fetch, "urls") and fetch.urls else
            [f"{BASE}/build_orders", f"{BASE}/battlegroups"] + [f"{BASE}/build_orders/{s}" for s in slugs],
            "retrieved_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "patch": bg["patch"],
            "importer_version": IMPORTER_VERSION,
        },
        "archetypes": archetypes,
        "index_variants": index["variants"],
        "battlegroups": bg["battlegroups"],
    }


def write_atomic(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
            f.write("\n")
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def slugs_of(path: Path) -> list[str]:
    """Archetype slugs of an earlier output file; [] when there is none or it is unreadable."""
    try:
        old = json.loads(path.read_text(encoding="utf-8"))
        slugs = [a["slug"] for a in old["archetypes"]]
    except (OSError, ValueError, KeyError, TypeError):
        return []
    return [s for s in slugs if isinstance(s, str) and s.split("/")[0] in SLUG_FACTION and s.count("/") == 1]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--output", required=True, help="e.g. site/data/cohdb.json")
    ap.add_argument("--fixtures-dir", help="read local HTML instead of the network")
    args = ap.parse_args(argv)
    fetch = FixtureFetcher(args.fixtures_dir) if args.fixtures_dir else Fetcher()
    try:
        data = build_dataset(fetch, known_slugs=slugs_of(Path(args.output)) or None)
        write_atomic(Path(args.output), data)
    except ParseError as e:
        print(f"import_cohdb: FAILED, nothing written: {e}", file=sys.stderr)
        return 1
    except Exception as e:  # fail-closed on anything unexpected
        print(f"import_cohdb: FAILED, nothing written: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    print(f"import_cohdb: wrote {args.output}: patch {data['meta']['patch']}, "
          f"{len(data['archetypes'])} archetypes, {len(data['index_variants'])} index variants, "
          f"{len(data['battlegroups'])} battlegroups")
    return 0


if __name__ == "__main__":
    sys.exit(main())
