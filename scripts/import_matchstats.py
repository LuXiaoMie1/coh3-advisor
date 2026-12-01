#!/usr/bin/env python3
"""Aggregate coh3stats Open Data daily match dumps into site/data/matchstats.json.

Source: https://coh3stats.com/other/open-data  (please acknowledge the data source).
Dump URL: https://storage.coh3stats.com/matches/matches-{unixTs}.json  (ts = 00:00 UTC of the day).
Output contract: docs/schema.md section 3.  Standard library only.

Mappings verified against the coh3stats source:
  https://github.com/cohstats/coh3-stats/blob/master/src/coh3/coh3-raw-data.ts
  (raw: https://raw.githubusercontent.com/cohstats/coh3-stats/master/src/coh3/coh3-raw-data.ts)
  matchtype_id 20/21/22/23 = automatch 1v1/2v2/3v3/4v4 (1-4 are ranked, others are custom/AI/etc.).
  race_id 129494 = Americans        -> usf
  race_id 137123 = Germans          -> wehrmacht
  race_id 198437 = Afrika_Korps     -> dak
  race_id 203852 = British_Africa   -> british
  race_id 197345 = British (older)  -> british
  (campaign races 181726/196502/211661/2057043 are not automatch races -> counted as unknown_race)
resulttype: 1 = win, 0 = loss.  Not stated in raw-data.ts; confirmed from the data itself:
  in the 2026-11-29 dump every resulttype=1 row has matchhistorymember.outcome=1 (and 0 <-> 0),
  and the importer requires the two teams of a match to have opposite results (else the match is
  skipped as inconsistent_outcome); any other resulttype (draw, drop, ...) is skipped as bad_result.
"""
import argparse
import datetime as dt
import json
import os
import sys
import tempfile
import urllib.error
import urllib.request

IMPORTER_VERSION = "1"
USER_AGENT = "coh3-advisor-importer/1"  # urllib's default UA gets 403
DUMP_URL = "https://storage.coh3stats.com/matches/matches-{ts}.json"

RACES = {129494: "usf", 137123: "wehrmacht", 198437: "dak", 203852: "british", 197345: "british"}
FACTIONS = ["usf", "british", "wehrmacht", "dak"]
MATCHTYPES = {20: "1v1", 21: "2v2", 22: "3v3", 23: "4v4"}
MODES = ["1v1", "2v2", "3v3", "4v4"]
BANDS = ["lt1000", "1000-1200", "1200-1400", "1400-1600", "1600-1800", "1800+"]
# Patch 3.0.0 went live 2026-11-05 (coh3stats config.ts statsPatchSelector "3.0.2": from 2026-11-05).
# Only matches started on or after this moment are counted.
PATCH_3_0_DATE = "2026-11-05"
PATCH_3_0_START = int(dt.datetime(2026, 11, 5, tzinfo=dt.timezone.utc).timestamp())


def band_of(rating):
    if rating < 1000:
        return "lt1000"
    if rating >= 1800:
        return "1800+"
    lo = rating // 200 * 200
    return "%d-%d" % (lo, lo + 200)


class Stats:
    def __init__(self):
        self.faction = {}   # (mode, band, faction) -> [w, l]   (band "all" added at output via both keys)
        self.matchup = {}   # (band, mine, theirs) -> [w, l]
        self.maps = {}      # (mode, map, faction) -> [w, l]
        self.matches = 0
        self.by_mode = {m: 0 for m in MODES}
        self.skipped = {}
        self.ignored_other_matchtype = 0

    def skip(self, reason):
        self.skipped[reason] = self.skipped.get(reason, 0) + 1

    @staticmethod
    def _add(d, key, win):
        c = d.setdefault(key, [0, 0])
        c[0 if win else 1] += 1

    def add_match(self, match):
        mode = MATCHTYPES.get(match.get("matchtype_id"))
        if mode is None:
            self.ignored_other_matchtype += 1
            return
        start = _int(match.get("startgametime"))
        if start is None:
            return self.skip("missing_time")
        if start < PATCH_3_0_START:
            return self.skip("before_3_0")
        results = match.get("matchhistoryreportresults")
        n = int(mode[0])
        if not isinstance(results, list) or len(results) != 2 * n:
            return self.skip("bad_player_count")
        players = []
        for r in results:
            race = RACES.get(_int(r.get("race_id")))
            if race is None:
                return self.skip("unknown_race")
            member = r.get("matchhistorymember")
            rating = _int(member.get("oldrating")) if isinstance(member, dict) else None
            if rating is None:
                return self.skip("missing_rating")
            res = _int(r.get("resulttype"))
            if res not in (0, 1):
                return self.skip("bad_result")
            players.append((_int(r.get("teamid")), race, rating, res == 1))
        teams = {}
        for team, _race, _rating, win in players:
            teams.setdefault(team, set()).add(win)
        if len(teams) != 2 or any(len(v) != 1 for v in teams.values()):
            return self.skip("inconsistent_outcome")
        a, b = (next(iter(v)) for v in teams.values())
        if a == b:
            return self.skip("inconsistent_outcome")

        mapname = match.get("mapname") or "unknown"
        self.matches += 1
        self.by_mode[mode] += 1
        for _team, race, rating, win in players:
            band = band_of(rating)
            for m in (mode, "all"):
                for bd in (band, "all"):
                    self._add(self.faction, (m, bd, race), win)
                self._add(self.maps, (m, mapname, race), win)
        if n == 1:
            (_, race0, rating0, win0), (_, race1, rating1, win1) = players
            for mine, theirs, rating, win in ((race0, race1, rating0, win0), (race1, race0, rating1, win1)):
                for bd in (band_of(rating), "all"):
                    self._add(self.matchup, (bd, mine, theirs), win)


def _int(v):
    try:
        if isinstance(v, bool) or v is None:
            return None
        return int(v)
    except (TypeError, ValueError):
        return None


def _rec(c):
    if not c:
        return None
    w, l = c
    return {"wins": w, "losses": l, "games": w + l, "winrate": round(w / (w + l), 4)}


def build_output(stats, days, source_urls):
    bands = BANDS + ["all"]
    factions = {
        m: {bd: {f: _rec(stats.faction.get((m, bd, f))) for f in FACTIONS} for bd in bands}
        for m in MODES + ["all"]
    }
    matchups = {}
    for bd in bands:
        d = {}
        for mine in FACTIONS:
            row = {t: _rec(stats.matchup.get((bd, mine, t))) for t in FACTIONS}
            row = {t: r for t, r in row.items() if r}
            if row:
                d[mine] = row
        matchups[bd] = d
    maps = {}
    for m in MODES + ["all"]:
        mm = {}
        for (mode, name, fac), c in sorted(stats.maps.items()):
            if mode == m:
                mm.setdefault(name, {})[fac] = _rec(c)
        maps[m] = mm
    return {
        "meta": {
            "source": "coh3stats.com open data",
            "source_urls": source_urls,
            "retrieved_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "importer_version": IMPORTER_VERSION,
            "days": days,
            "since": PATCH_3_0_DATE,
            "matches": stats.matches,
            "matches_by_mode": stats.by_mode,
            "skipped": stats.skipped,
            "ignored_non_automatch_matches": stats.ignored_other_matchtype,
        },
        "factions": factions,
        "matchups_1v1": matchups,
        "maps": maps,
    }


def download(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as resp, open(dest, "wb") as f:
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)


def day_label_from_path(path):
    base = os.path.basename(path)
    if base.startswith("matches-") and base.endswith(".json"):
        try:
            ts = int(base[len("matches-"):-len(".json")])
            return dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return base


def process_file(path, stats):
    """Load one dump and add it to stats. Raises on unreadable / malformed files."""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    matches = data["matches"]
    if not isinstance(matches, list):
        raise ValueError("'matches' is not a list")
    for m in matches:
        if isinstance(m, dict):
            stats.add_match(m)
        else:
            stats.skip("malformed_match")


def atomic_write(path, obj):
    out_dir = os.path.dirname(os.path.abspath(path))
    os.makedirs(out_dir, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=out_dir, prefix=".matchstats-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--output", required=True)
    ap.add_argument("--days", type=int, default=7)
    ap.add_argument("--files", nargs="+", help="local dump files instead of downloading")
    ap.add_argument("--min-matches", type=int, default=1000,
                    help="fail closed (exit 1, no file) below this many counted matches")
    args = ap.parse_args(argv)

    stats = Stats()
    days_ok, failures = [], []
    urls = []

    if args.files:
        for p in args.files:
            try:
                process_file(p, stats)
                days_ok.append(day_label_from_path(p))
            except Exception as e:  # noqa: BLE001 - reported below, fail-closed decision at the end
                failures.append("%s: %s: %s" % (p, type(e).__name__, e))
    else:
        today = dt.datetime.now(dt.timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
        for i in range(1, args.days + 1):  # today's file may not exist yet: start from yesterday
            day = today - dt.timedelta(days=i)
            if day.timestamp() < PATCH_3_0_START:
                break
            url = DUMP_URL.format(ts=int(day.timestamp()))
            label = day.strftime("%Y-%m-%d")
            fd, tmp = tempfile.mkstemp(prefix="matches-", suffix=".json")
            os.close(fd)
            try:
                download(url, tmp)
                process_file(tmp, stats)
                days_ok.append(label)
                urls.append(url)
            except Exception as e:  # noqa: BLE001
                failures.append("%s: %s: %s" % (label, type(e).__name__, e))
            finally:
                if os.path.exists(tmp):
                    os.remove(tmp)

    for f in failures:
        print("FAILED day/file -> " + f, file=sys.stderr)
    print("days ok: %s; matches: %d; skipped: %s" % (days_ok, stats.matches, stats.skipped))

    if not days_ok:
        print("no day processed successfully; not writing output", file=sys.stderr)
        return 1
    if stats.matches < args.min_matches:
        print("only %d matches (< %d); not writing output" % (stats.matches, args.min_matches),
              file=sys.stderr)
        return 1
    if failures:
        print("WARNING: partial success, %d of %d days failed" % (len(failures), len(failures) + len(days_ok)),
              file=sys.stderr)

    atomic_write(args.output, build_output(stats, sorted(days_ok), urls or ["https://storage.coh3stats.com/matches/"]))
    print("wrote " + args.output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
