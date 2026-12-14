#!/usr/bin/env python3
"""Fetch the recent match history of a few players (a "squad") into site/data/squad.json.

Usage:
    python scripts/fetch_squad.py --profiles 276669,251957,63495 --output site/data/squad.json

Source: Relic's community API (one request per run, all profiles at once)
    https://coh3-api.reliclink.com/community/leaderboard/getRecentMatchHistory?title=coh3&profile_ids=[...]
The API only returns a rolling window of recent matches (about 30 per match type), so every run
is merged into the existing output by match id: history accumulates as long as the script keeps running.

Output (docs/schema.md section 5):
    players  the requested profiles, in the order given, with their current alias
    matches  newest first; every player of the match with a few counters.  Players outside the
             squad are kept for team totals but anonymous ("id": null).

kind: "pvp" = automatch against players (matchtype_id 1-4 and 20-23), "ai" = co-op automatch against
the AI (other AUTOMATCH ids, only one team reports), "custom" = everything else.
size: the largest team.  Mappings of race_id / resulttype: see scripts/import_matchstats.py.

Fail-closed: on any fetch or shape error nothing is written and the exit code is 1.
Python 3.12 standard library only.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import os
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://coh3-api.reliclink.com/community/leaderboard/getRecentMatchHistory"
USER_AGENT = "coh3-advisor-importer/1"
TIMEOUT_SECONDS = 60
IMPORTER_VERSION = "1"
RACES = {129494: "usf", 137123: "wehrmacht", 198437: "dak", 203852: "british", 197345: "british"}
PVP_MATCHTYPES = {1, 2, 3, 4, 20, 21, 22, 23}
# output key -> key in the API's per-player "counters" JSON
COUNTERS = {"dmg": "dmgdone", "kills": "ekills", "deaths": "edeaths", "sqkill": "sqkill", "sqlost": "sqlost",
            "vkill": "vkill", "vlost": "vlost", "pcap": "pcap", "plost": "plost", "cmds": "totalcmds",
            # produced vehicles / squads / buildings, abilities and commander abilities used, models reinforced
            "vprod": "vprod", "sqprod": "sqprod", "bprod": "bprod", "abil": "abil", "cabil": "cabil", "rein": "erein"}


class FetchError(Exception):
    """The API could not be reached or answered in an unexpected shape."""


def normalize(raw: dict, squad: list[int]) -> dict:
    result = raw.get("result") or {}
    if result.get("code") != 0:
        raise FetchError(f"API result: {result.get('message') or result}")
    alias = {p["profile_id"]: p["alias"] for p in raw.get("profiles", [])}
    members = set(squad)
    matches, seen = [], set()
    for m in raw["matchHistoryStats"]:
        if m["id"] in seen:  # the API repeats a match once per requested profile that played it
            continue
        seen.add(m["id"])
        players, duration = [], 0
        for r in m["matchhistoryreportresults"]:
            c = json.loads(r["counters"])
            duration = max(duration, int(c.get("gt", 0)))
            res = r.get("resulttype")
            players.append({
                "id": r["profile_id"] if r["profile_id"] in members else None,
                "team": r["teamid"], "faction": RACES.get(r["race_id"]),
                "win": True if res == 1 else False if res == 0 else None,
                **{k: int(c.get(src, 0)) for k, src in COUNTERS.items()},
            })
        if not players:
            continue
        if m["matchtype_id"] in PVP_MATCHTYPES:
            kind = "pvp"
        elif m.get("description") == "AUTOMATCH":
            kind = "ai"
        else:
            kind = "custom"
        matches.append({
            "id": m["id"], "start": m["startgametime"], "duration": duration, "kind": kind,
            "size": max(collections.Counter(p["team"] for p in players).values()),
            "map": m["mapname"], "players": players,
        })
    matches.sort(key=lambda x: (-x["start"], -x["id"]))
    return {"players": [{"id": i, "name": alias.get(i, str(i))} for i in squad], "matches": matches}


def merge(old: dict | None, new: dict) -> dict:
    """Union by match id; a match present in both is taken from `new`."""
    seen = {m["id"] for m in new["matches"]}
    kept = [m for m in (old or {}).get("matches", []) if m.get("id") not in seen]
    matches = sorted(new["matches"] + kept, key=lambda x: (-x.get("start", 0), -x["id"]))
    return {"players": new["players"], "matches": matches}


def fetch(squad: list[int]) -> dict:
    url = API + "?" + urllib.parse.urlencode({"title": "coh3", "profile_ids": json.dumps(squad)})
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as r:
            return json.load(r)
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as e:
        raise FetchError(f"fetch failed: {e}") from e


def write_atomic(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
            f.write("\n")
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--profiles", required=True, help="comma separated Relic profile ids, e.g. 276669,251957,63495")
    ap.add_argument("--output", required=True, help="e.g. site/data/squad.json")
    ap.add_argument("--fixture", help="read a saved API response instead of the network")
    args = ap.parse_args(argv)
    out = Path(args.output)
    try:
        squad = [int(x) for x in args.profiles.split(",") if x.strip()]
        raw = json.loads(Path(args.fixture).read_text(encoding="utf-8")) if args.fixture else fetch(squad)
        new = normalize(raw, squad)
        old = json.loads(out.read_text(encoding="utf-8")) if out.is_file() else None
        data = merge(old if isinstance(old, dict) else None, new)
        data = {"meta": {"source": "coh3-api.reliclink.com",
                         "retrieved_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                         "importer_version": IMPORTER_VERSION}, **data}
        write_atomic(out, data)
    except Exception as e:  # fail-closed on anything
        print(f"fetch_squad: FAILED, nothing written: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    print(f"fetch_squad: wrote {out}: {len(data['matches'])} matches "
          f"({len(new['matches'])} from this run), players {[p['name'] for p in data['players']]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
