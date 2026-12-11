"""Sample recent matches of top-ladder players from cohdb.com into site/data/replays.json.

Walk: /leaderboards (default board) -> /players/<id>/matches (20 most recent) ->
/replays/<id> (mode, map, date, players, battlegroups) + /replays/<id>/builds
(unit / structure / upgrade / battlegroup pick order with timestamps).

Only query-less pages (allowed by robots.txt), fixed User-Agent, >= 3 s between
requests. This is a SAMPLE of a few hundred matches, not site-wide statistics.
Python 3.12 standard library only.
"""
from __future__ import annotations

import argparse
import html as htmllib
import json
import re
import sys
import time
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fetch_icons import SAFE_KEY_RE, PoliteGet, is_webp
from import_cohdb import BASE, icon_key

FACTIONS = {"USF": "usf", "British": "british", "Wehrmacht": "wehrmacht", "DAK": "dak"}
ROWS = {"Units": "units", "Structures": "structures", "Upgrades": "upgrades", "Battlegroup": "battlegroup"}

_DROP_RE = re.compile(r"(?s)<(script|style|svg)\b.*?</\1>")
_LINK_RE = re.compile(r'<a\b[^>]*href="(/(?:replays|players)/\d+)"[^>]*>')
_IMG_RE = re.compile(r'<img\b[^>]*src="/assets/([^"]+?)-[0-9a-f]{20,}\.\w+"[^>]*>')
_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def flatten(page: str) -> str:
    """HTML -> one line of text; links become ' [/players/1] ', images ' {asset/key} '."""
    s = _DROP_RE.sub(" ", page)
    s = _LINK_RE.sub(r" [\1] ", s)
    s = _IMG_RE.sub(r" {\1} ", s)
    return _WS_RE.sub(" ", htmllib.unescape(_TAG_RE.sub(" ", s))).strip()


def _num(s: str) -> int | None:
    s = s.replace(",", "")
    return int(s) if s.isdigit() else None


_LB_RE = re.compile(r"Rank #(\d+) Player (?:\{[^}]*\} )*\[/players/(\d+)\] (.+?) ELO ([\d,]+)")


def parse_leaderboard(page: str) -> list[dict]:
    out, seen = [], set()
    for rank, pid, name, elo in _LB_RE.findall(flatten(page)):
        if pid in seen:
            continue
        seen.add(pid)
        out.append({"rank": int(rank), "player_id": int(pid), "name": name, "elo": _num(elo)})
    return out


_MATCH_ROW_RE = re.compile(r'data-href="/replays/(\d+)"|>\s*(\dv\d)\s*<')
TEAM_MODES = ("3v3", "4v4")


def parse_player_matches(page: str) -> list[dict]:
    """/players/<id>/matches rows (20 most recent): replay id and its mode."""
    out: list[dict] = []
    for rid, mode in _MATCH_ROW_RE.findall(page):
        if rid:
            out.append({"replay_id": int(rid), "mode": None})
        elif out and out[-1]["mode"] is None:
            out[-1]["mode"] = mode
    return out


def team_seeds(replays: list[dict], visited: set[int], limit: int) -> list[int]:
    """Players seen in sampled 3v3/4v4 games, highest ELO first: whose match lists to walk next."""
    best: dict[int, int] = {}
    for r in replays:
        if r["mode"] not in TEAM_MODES:
            continue
        for p in r["players"]:
            if p.get("elo") and p["player_id"] not in visited:
                best[p["player_id"]] = max(best.get(p["player_id"], 0), p["elo"])
    return sorted(best, key=lambda pid: -best[pid])[:limit]


def within_budget(items, deadline: float, clock=time.monotonic):
    """Hand out items until the deadline passes, so a slow source still leaves time to save."""
    for item in items:
        if clock() >= deadline:
            return
        yield item


def prune(replays: list[dict], today: str, days: int) -> list[dict]:
    cutoff = (datetime.fromisoformat(today) - timedelta(days=days)).date().isoformat()
    keep = [r for r in replays if str(r.get("date", "")) >= cutoff]
    return sorted(keep, key=lambda r: (r["date"], r["replay_id"]), reverse=True)


_META_RE = re.compile(
    r"Mode (\dv\d) Map (.+?) Duration ([\d:]+) Uploaded (.+?) Patch v?(\S+)")
_PLAYER_SPLIT_RE = re.compile(r"\[/players/(\d+)\] ")
_FACTION_RE = re.compile(r"^(.*?) Faction (?:\{[^}]*\} )*(USF|British|Wehrmacht|DAK)\b")
_ELO_RE = re.compile(r"\bELO ([\d,]+)")
_BG_RE = re.compile(r"Battlegroup \{[^}]*/battlegroups/[^}]*\} (.+?) \{")


def parse_replay(page: str) -> dict | None:
    text = flatten(page)
    m = _META_RE.search(text)
    if not m:
        return None
    mode, map_name, duration, uploaded, patch = m.groups()
    date = uploaded.split("·")[-1].strip()
    try:
        date = datetime.strptime(date, "%b %d, %Y").date().isoformat()
    except ValueError:
        pass
    match = re.search(r"Match (\d+)", text)
    victor = re.search(r"Victor (Axis|Allies)", text)
    body = text[victor.end():] if victor else text
    parts = _PLAYER_SPLIT_RE.split(body)
    players = []
    for pid, seg in zip(parts[1::2], parts[2::2]):
        fm = _FACTION_RE.match(seg)
        if not fm:
            continue
        elo = _ELO_RE.search(seg)
        bg = _BG_RE.search(seg)
        players.append({
            "player_id": int(pid), "name": fm.group(1).strip(), "faction": FACTIONS[fm.group(2)],
            "elo": _num(elo.group(1)) if elo else None,
            "battlegroup": bg.group(1).strip() if bg else None,
        })
    return {
        "match_id": int(match.group(1)) if match else None, "mode": mode,
        "map": re.sub(r"^\(\d\) ", "", map_name), "duration": duration, "date": date, "patch": patch,
        "victor": victor.group(1).lower() if victor else None, "players": players,
    }


_SECTION_RE = re.compile(
    r'<span class="text-sm font-semibold text-[a-z]+-\d+">([^<]*)</span>\s*'
    r'(?:<span class="text-xs text-gray-400">([^<]*)</span>)?')  # no label when cohdb could not classify
_ROW_RE = re.compile(r'tracking-wide">\s*(Units|Structures|Upgrades|Battlegroup)\s*</span>')
_TIP_RE = re.compile(r'data-tooltip-content-value="([^"]*)"')
_EVENT_RE = re.compile(r"^(\d+):(\d\d)\s*(?:—|&mdash;)\s*(.+)$")
_ICON_SRC_RE = re.compile(r'<img\b[^>]*?\bsrc="(/assets/[^"?#]+)"')


def _icons(chunk: str) -> dict[str, str]:
    """First event name of each timeline marker -> the image path cohdb shows on that marker."""
    out = {}
    tips = list(_TIP_RE.finditer(chunk))
    for i, m in enumerate(tips):
        ev = _events(m.group(0))
        img = _ICON_SRC_RE.search(chunk, m.end(), tips[i + 1].start() if i + 1 < len(tips) else len(chunk))
        if ev and img:
            out.setdefault(ev[0]["name"], img.group(1))
    return out


def _events(chunk: str) -> list[dict]:
    out = []
    for tip in _TIP_RE.findall(chunk):
        for line in re.split(r"<br\s*/?>", htmllib.unescape(tip)):
            m = _EVENT_RE.match(htmllib.unescape(line).strip())
            if m:
                out.append({"t": int(m.group(1)) * 60 + int(m.group(2)), "name": m.group(3).strip()})
    return sorted(out, key=lambda e: e["t"])


def parse_builds(page: str) -> list[dict]:
    """One entry per player, in page order: archetype label and timed event rows."""
    heads = list(_SECTION_RE.finditer(page))
    out = []
    for i, h in enumerate(heads):
        sec = page[h.end(): heads[i + 1].start() if i + 1 < len(heads) else len(page)]
        entry = {"name": htmllib.unescape(h.group(1)).strip(),
                 "archetype": htmllib.unescape(h.group(2)).strip() if h.group(2) else None,
                 "units": [], "structures": [], "upgrades": [], "battlegroup": [], "icons": {}}
        rows = list(_ROW_RE.finditer(sec))
        for j, r in enumerate(rows):
            chunk = sec[r.end(): rows[j + 1].start() if j + 1 < len(rows) else len(sec)]
            entry[ROWS[r.group(1)]] = _events(chunk)
            entry["icons"].update(_icons(chunk))  # the site lists every row
        out.append(entry)
    return out


def merge(replay: dict, builds: list[dict], icons: dict | None = None) -> dict:
    """Attach each player's build rows to the replay record (matched by page order + name).

    icons, when given, collects {faction: {event name: image path}} (same name, other art per faction).
    """
    for i, p in enumerate(replay["players"]):
        b = builds[i] if i < len(builds) and builds[i]["name"] == p["name"] else \
            next((x for x in builds if x["name"] == p["name"]), None)
        if b:
            p.update({k: b[k] for k in ("archetype", "units", "structures", "upgrades")})
            p["bg_picks"] = b["battlegroup"]
            if icons is not None:
                icons.setdefault(p["faction"], {}).update(b.get("icons", {}))
    return replay


def save_icons(srcs, img_dir: Path, get) -> tuple[int, list[tuple[str, str]]]:
    """Download the images not yet in img_dir as <icon key>.webp. Returns (saved, [(key, why)])."""
    saved, failed = 0, []
    for src in sorted(srcs):
        key = icon_key(src)
        dest = img_dir / f"{key}.webp"
        if not SAFE_KEY_RE.match(key) or dest.exists():
            continue
        try:
            data = get(BASE + src)
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
            failed.append((key, str(e)))
            continue
        if not is_webp(data):
            failed.append((key, "response is not a WebP image"))
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        saved += 1
    return saved, failed


class CachedGet:
    """PoliteGet with an optional on-disk cache (so a re-run does not refetch)."""

    def __init__(self, cache: Path | None):
        self.cache, self.get, self.fetched = cache, PoliteGet(), 0

    def __call__(self, path: str) -> str:
        f = self.cache / (path.strip("/").replace("/", "_") + ".html") if self.cache else None
        if f and f.exists():
            return f.read_text(encoding="utf-8")
        text = self.get(BASE + path).decode("utf-8")
        self.fetched += 1
        if f:
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(text, encoding="utf-8")
        return text


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", default="site/data/replays.json")
    ap.add_argument("--players", type=int, default=20, help="leaderboard players to walk")
    ap.add_argument("--team-players", type=int, default=30, help="extra players walked for 3v3/4v4")
    ap.add_argument("--team-replays", type=int, default=150, help="max 3v3/4v4 replays added per run")
    ap.add_argument("--keep-days", type=int, default=30)
    ap.add_argument("--budget-minutes", type=float, default=35,
                    help="stop fetching after this long and save what was fetched (job limit is 45)")
    ap.add_argument("--cache", default=None, help="directory for fetched HTML (optional)")
    ap.add_argument("--img", default="site/img", help="where step icons are saved")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")

    deadline = time.monotonic() + args.budget_minutes * 60
    out_path = Path(args.output)
    # Accumulate: matches already saved are kept and not fetched again.
    old = json.loads(out_path.read_text(encoding="utf-8")) if out_path.exists() else {}
    known = {r["replay_id"]: r for r in old.get("replays", [])}
    icon_keys: dict = old.get("icons", {})  # {faction: {event name: icon key}}
    icon_srcs: dict = {}
    get = CachedGet(Path(args.cache) if args.cache else None)
    errors = (urllib.error.URLError, TimeoutError, OSError, ValueError, UnicodeDecodeError)
    failed: list[str] = []

    def player_matches(pid: int) -> list[dict]:
        try:
            return parse_player_matches(get(f"/players/{pid}/matches"))
        except errors as e:
            failed.append(f"/players/{pid}/matches: {e}")
            return []

    def fetch(ids: list[int], label: str) -> None:
        todo = [i for i in dict.fromkeys(ids) if i not in known]
        print(f"{label}: {len(todo)} new replays to fetch", flush=True)
        done = 0
        for n, rid in enumerate(within_budget(todo, deadline), 1):
            done = n
            try:
                rec = parse_replay(get(f"/replays/{rid}"))
                if not rec:
                    failed.append(f"/replays/{rid}: could not parse match header")
                    continue
                rec = merge(rec, parse_builds(get(f"/replays/{rid}/builds")), icon_srcs)
            except errors as e:
                failed.append(f"/replays/{rid}: {e}")
                continue
            rec["replay_id"], rec["url"] = rid, f"{BASE}/replays/{rid}"
            known[rid] = rec
            if n % 20 == 0:
                print(f"  {label} {n}/{len(todo)}", flush=True)
        if done < len(todo):
            print(f"  {label}: time budget used up after {done}/{len(todo)}; the rest waits for the next run", flush=True)

    board = parse_leaderboard(get("/leaderboards"))[: args.players]
    print(f"leaderboard players: {len(board)}", flush=True)
    fetch([m["replay_id"] for p in board for m in player_matches(p["player_id"])], "ladder round")

    # 3v3 / 4v4 are rare in top-1v1 players' lists: walk the strongest players met in team games.
    seeds = team_seeds(list(known.values()), {p["player_id"] for p in board}, args.team_players)
    team_ids = [m["replay_id"] for pid in within_budget(seeds, deadline) for m in player_matches(pid) if m["mode"] in TEAM_MODES]
    fetch([i for i in dict.fromkeys(team_ids) if i not in known][: args.team_replays], "team round")

    today = datetime.now(timezone.utc).date().isoformat()
    replays = prune(list(known.values()), today, args.keep_days)
    out = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": BASE, "leaderboard": board, "replays": replays,
    }
    for faction, names in icon_srcs.items():
        icon_keys.setdefault(faction, {}).update((n, icon_key(src)) for n, src in names.items())
    out["icons"] = icon_keys
    saved, icon_failed = save_icons({src for names in icon_srcs.values() for src in names.values()},
                                    Path(args.img), get.get)
    print(f"icons saved: {saved}, failed: {len(icon_failed)}")
    failed += [f"icon {k}: {why}" for k, why in icon_failed]
    out_path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"replays saved: {len(replays)}, failed: {len(failed)}, requests: {get.fetched}")
    for f in failed:
        print(f"  FAILED {f}", file=sys.stderr)
    return 1 if failed and not replays else 0


if __name__ == "__main__":
    raise SystemExit(main())
