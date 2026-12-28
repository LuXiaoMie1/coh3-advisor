#!/usr/bin/env python3
"""Fetch what each squad member fielded in their recent matches from cohdb.com into site/data/squad_units.json.

Usage:
    python scripts/fetch_squad_units.py --profiles 276669,251957,63495 --output site/data/squad_units.json

The Relic API behind fetch_squad.py only reports totals (vehicles produced, squads produced).  cohdb has
the uploaded replays, which list every unit by name, including battlegroup call-ins, and every use of a
battlegroup ability.  cohdb player ids are Relic profile ids and its "Match" number is the Relic match
id, so the output joins site/data/squad.json by match id.

Walk: /players/<id>/matches (the 20 most recent uploaded matches of each profile) -> for every replay not
seen before, /replays/<id> and /replays/<id>/builds.  Same manners as sample_replays.py: query-less pages
only, fixed User-Agent, >= 3 s between requests.  Only matches somebody uploaded exist on cohdb, and only
20 per profile are listed, so this covers recent matches and accumulates from run to run.

Output (docs/schema.md section 6):
    seen     replay ids already handled (not fetched again)
    matches  {match id: {replay_id, players: {profile id: {units: {name: count}, uses: {ability: count}, emp: [name],
                                                                 bg: name or null}}}}
             squad members only.  uses = battlegroup abilities used ("Selects ..." unlocks are left out).
             emp = the emplacement / bunker battlegroup items the player picked.  How many were built is
             unknown (things built by engineers are not in cohdb's build rows), but in such a match the
             Relic counter "vlost" also counts lost emplacements, so it must not be read as vehicles.
             bg = the battlegroup the player chose, null when none was picked.

Fail-closed: when no player list can be fetched nothing is written and the exit code is 1.
Python 3.12 standard library only.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import re
import sys
import urllib.error
from pathlib import Path

import sample_replays as sr
from fetch_squad import write_atomic

IMPORTER_VERSION = "1"
NOT_A_USE = {"Player dropped"}
EMPLACEMENT_RE = re.compile(r"Emplacement|Bunker")
ERRORS = (urllib.error.URLError, TimeoutError, OSError, ValueError, UnicodeDecodeError)


class FetchError(Exception):
    """cohdb could not be reached at all."""


def _count(names) -> dict[str, int]:
    return dict(collections.Counter(names))


def reduce(rec: dict, squad: set[int]) -> dict:
    """A parsed replay (sample_replays.merge) -> {profile id: {units, uses, emp, bg}} for the squad members in it."""
    out = {}
    for p in rec.get("players", []):
        if p.get("player_id") not in squad or "units" not in p:
            continue
        out[str(p["player_id"])] = {
            "units": _count(e["name"] for e in p["units"]),
            "uses": _count(e["name"] for e in p.get("bg_picks", [])
                           if not e["name"].startswith("Selects ") and e["name"] not in NOT_A_USE),
            "emp": sorted({e["name"][len("Selects "):] for e in p.get("bg_picks", [])
                           if e["name"].startswith("Selects ") and EMPLACEMENT_RE.search(e["name"])}),
            "bg": p.get("battlegroup"),
        }
    return out


def collect(squad: list[int], player_replays, get_replay, old: dict | None, limit: int) -> tuple[dict, list[str]]:
    """player_replays(profile id) -> [replay id]; get_replay(replay id) -> parsed replay or None."""
    matches = dict((old or {}).get("matches", {}))
    seen = set((old or {}).get("seen", []))
    failed, todo, lists_ok = [], [], 0
    for pid in squad:
        try:
            todo += player_replays(pid)
            lists_ok += 1
        except ERRORS as e:
            failed.append(f"/players/{pid}/matches: {e}")
    if not lists_ok:
        raise FetchError("; ".join(failed) or "no profiles")
    members = set(squad)
    for rid in [r for r in dict.fromkeys(todo) if r not in seen][:limit]:
        try:
            rec = get_replay(rid)
        except ERRORS as e:
            failed.append(f"/replays/{rid}: {e}")
            continue
        if not rec:
            failed.append(f"/replays/{rid}: could not parse match header")
            continue
        seen.add(rid)
        players = reduce(rec, members)
        if rec.get("match_id") and players:
            matches[str(rec["match_id"])] = {"replay_id": rid, "players": players}
    return {"seen": sorted(seen), "matches": matches}, failed


def main(argv=None, get=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--profiles", required=True, help="comma separated Relic profile ids")
    ap.add_argument("--output", required=True, help="e.g. site/data/squad_units.json")
    ap.add_argument("--limit", type=int, default=80, help="max new replays per run (two requests each)")
    ap.add_argument("--cache", default=None, help="directory for fetched HTML (optional)")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    out = Path(args.output)
    get = get or sr.CachedGet(Path(args.cache) if args.cache else None)
    try:
        squad = [int(x) for x in args.profiles.split(",") if x.strip()]
        old = json.loads(out.read_text(encoding="utf-8")) if out.is_file() else None
        data, failed = collect(
            squad,
            lambda pid: [m["replay_id"] for m in sr.parse_player_matches(get(f"/players/{pid}/matches"))],
            lambda rid: (lambda rec: rec and sr.merge(rec, sr.parse_builds(get(f"/replays/{rid}/builds"))))(
                sr.parse_replay(get(f"/replays/{rid}"))),
            old if isinstance(old, dict) else None, args.limit)
        data = {"meta": {"source": "cohdb.com",
                         "retrieved_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                         "importer_version": IMPORTER_VERSION}, **data}
        write_atomic(out, data)
    except Exception as e:  # fail-closed on anything
        print(f"fetch_squad_units: FAILED, nothing written: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    print(f"fetch_squad_units: wrote {out}: {len(data['matches'])} matches with units, "
          f"{len(data['seen'])} replays seen, failed: {len(failed)}")
    for f in failed:
        print(f"  FAILED {f}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
