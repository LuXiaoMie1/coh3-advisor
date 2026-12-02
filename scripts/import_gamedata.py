#!/usr/bin/env python3
"""Import faction / battlegroup / map data from cohstats/coh3-data (MIT) into site/data/gamedata.json.

Output format: docs/schema.md section 2. Standard library only.
Fail-closed: any download or parse failure writes nothing and exits 1.
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

IMPORTER_VERSION = "1"
DEFAULT_TAG = "v3.0.4-1"
RAW_BASE = "https://raw.githubusercontent.com/cohstats/coh3-data/{tag}/data/{path}"
TAGS_API = "https://api.github.com/repos/cohstats/coh3-data/tags?per_page=100"
USER_AGENT = "coh3-advisor-gamedata-importer/1 (fan site build script)"
TIMEOUT = 60

# coh3-data race key -> our faction key (docs/schema.md "共用鍵")
RACE_TO_FACTION = {
    "american": "usf",
    "british": "british",
    "british_africa": "british",
    "german": "wehrmacht",
    "afrika_korps": "dak",
}
# Faction display-name locstring ids (verified in v3.0.4-1 en / zh-hant locstring files).
FACTION_LOCSTRING = {
    "usf": "11154247",        # US Forces
    "british": "11180058",    # British Forces
    "wehrmacht": "11154248",  # Wehrmacht
    "dak": "11181964",        # Afrikakorps
}

# Battlegroup names as displayed on cohdb.com/battlegroups (fixture tests/fixtures/battlegroups.html).
# cohdb shows the English name, normally ending in " Battlegroup"; these two are shown without it.
COHDB_NO_SUFFIX = {"Heavy Weapons", "Italian Infantry"}
COHDB_KNOWN_NAMES = {
    "Airborne Battlegroup", "Advanced Infantry Battlegroup", "Special Operations Battlegroup",
    "Armored Battlegroup", "Heavy Weapons", "Free French Battlegroup", "Italian Partisan Battlegroup",
    "Heavy Armor Battlegroup", "Indian Artillery Battlegroup", "Air and Sea Battlegroup",
    "Australian Defense Battlegroup", "Canadian Shock Battlegroup", "Polish Cavalry Battlegroup",
    "Special Service Battlegroup",
    "Mechanized Battlegroup", "Breakthrough Battlegroup", "Italian Coastal Battlegroup",
    "Terror Battlegroup", "Luftwaffe Battlegroup", "Siege Breaker Battlegroup", "Last Stand Battlegroup",
    "Elite Forces Battlegroup", "Italian Infantry", "Italian Combined Arms Battlegroup",
    "Armored Support Battlegroup", "Panzerjäger Kommand Battlegroup", "Kriegsmarine Battlegroup",
    "Battlefield Espionage Battlegroup",
}

SOURCE_FILES = {
    "battlegroup": "battlegroup.json",
    "en": "locstring.json",
    "zh": "locales/zh-hant-locstring.json",
    "maps": "mp-maps.json",
}


class ImportError_(Exception):
    """Fatal import problem (download / parse / structure)."""


# ---------------------------------------------------------------- pure parsing

def cohdb_name_for(name_en):
    """cohdb display name for a coh3-data English battlegroup name, or None if it is not a known cohdb name.

    Rule: name as-is if it already ends in "Battlegroup" or is in COHDB_NO_SUFFIX, else append " Battlegroup";
    the result must be one of the names cohdb is known to show, otherwise None (caller warns).
    """
    if not name_en:
        return None
    cand = name_en if (name_en.endswith("Battlegroup") or name_en in COHDB_NO_SUFFIX) else name_en + " Battlegroup"
    return cand if cand in COHDB_KNOWN_NAMES else None


def _loc(table, loc_id):
    if loc_id is None:
        return None
    loc_id = str(loc_id)
    if loc_id in ("", "0"):
        return None
    v = table.get(loc_id)
    return v if isinstance(v, str) and v != "" else None


def _name_pair(loc_en, loc_zh, loc_id):
    en = _loc(loc_en, loc_id)
    zh = _loc(loc_zh, loc_id)
    # coh3-data leaves untranslated zh-hant rows equal to the English text -> treat as missing.
    if zh is not None and zh == en:
        zh = None
    return en, zh


def _locstring_value(node):
    try:
        return node["locstring"]["value"]
    except (KeyError, TypeError):
        return None


def _upgrade_node(upgrades, ref):
    """Resolve 'upgrade/<race>/a/b/c' to the upgrade dict inside the chunked upgrade file for <race>."""
    seg = ref.split("/")
    if len(seg) < 3 or seg[0] != "upgrade":
        return None
    node = upgrades(seg[1])
    for s in seg[2:]:
        if not isinstance(node, dict) or s not in node:
            return None
        node = node[s]
    return node if isinstance(node, dict) and "upgrade_bag" in node else None


def _upgrade_cp(bag):
    """CP unlock requirement: the 'required_player_resources' requirement's command amount.
    No resource requirement or command 0 means free (0): battlegroups often have a free first-tier upgrade."""
    for r in bag.get("requirements") or []:
        req = (r or {}).get("required") or {}
        if str(req.get("template_reference", {}).get("value", "")).endswith("required_player_resources"):
            cmd = (req.get("resource") or {}).get("command")
            if isinstance(cmd, (int, float)) and cmd > 0:
                return int(cmd) if float(cmd).is_integer() else cmd
    return 0


def _present_upgrade_ref(req):
    """instance_reference of a required_player_upgrade with is_present True, else None."""
    if not str(req.get("template_reference", {}).get("value", "")).endswith("required_player_upgrade"):
        return None
    if str(req.get("is_present")) != "True":
        return None
    return (req.get("upgrade_name") or {}).get("instance_reference")


def _upgrade_prereq_refs(bag):
    """Prerequisite groups as instance_references: every group must be met, any one entry meets a group."""
    groups = []
    for r in bag.get("requirements") or []:
        req = (r or {}).get("required") or {}
        if str(req.get("template_reference", {}).get("value", "")).endswith("required_any_in_list"):
            refs = [_present_upgrade_ref((x or {}).get("requirement") or {}) for x in req.get("requirements") or []]
            groups.append([x for x in refs if x])
        else:
            ref = _present_upgrade_ref(req)
            if ref:
                groups.append([ref])
    return groups


def _fill_cp_total(ups):
    """cp_total = 自己的 cp ＋ 每組前置裡最便宜那條路的累計 cp（遊戲裡要先解鎖上一層）；任何一環未知就是 None。"""
    by_id = {u["id"]: u for u in ups}
    memo = {}

    def total(uid, seen=()):
        if uid in memo:
            return memo[uid]
        u = by_id[uid]
        t = u["cp"]
        if t is not None and uid not in seen:
            for g in u["requires"]:
                opts = [total(x, seen + (uid,)) for x in g]
                if any(o is None for o in opts):
                    t = None
                    break
                t += min(opts)
        else:
            t = None
        memo[uid] = t
        return t

    for u in ups:
        u["cp_total"] = total(u["id"])


_MAP_PREFIX = re.compile(r"^[(（]\d+[)）]\s*")


def _map_name(s):
    return _MAP_PREFIX.sub("", s) if s else s


def build_gamedata(battlegroup_json, loc_en, loc_zh, upgrades, maps_json, tag, retrieved_at):
    """Pure transform. `upgrades(race) -> dict` returns the chunked upgrade file for a race.

    Returns (data, warnings)."""
    warnings = []
    if not isinstance(battlegroup_json, dict) or not isinstance(battlegroup_json.get("races"), dict):
        raise ImportError_("battlegroup.json: missing 'races' object")
    if not isinstance(loc_en, dict) or not isinstance(loc_zh, dict):
        raise ImportError_("locstring files must be JSON objects")

    factions = {}
    for fk, lid in FACTION_LOCSTRING.items():
        en, zh = _name_pair(loc_en, loc_zh, lid)
        factions[fk] = {"name_en": en, "name_zh": zh}

    bgs = []
    for race, entries in battlegroup_json["races"].items():
        faction = RACE_TO_FACTION.get(race)
        if faction is None:
            warnings.append(f"skipped unknown race '{race}' in battlegroup.json")
            continue
        for bg_id, bg in entries.items():
            bag = (bg or {}).get("techtree_bag") or {}
            name_en, name_zh = _name_pair(loc_en, loc_zh, _locstring_value(bag.get("name")))
            cohdb = cohdb_name_for(name_en)
            if cohdb is None:
                warnings.append(f"cohdb_name: no match for {faction}/{bg_id} (name_en={name_en!r}); set null")
            branches = []
            prereq_refs = {}  # upgrade id -> 前置條件 instance_reference 群組
            for br in bag.get("branches") or []:
                b = br.get("branch") or {}
                b_en, b_zh = _name_pair(loc_en, loc_zh, _locstring_value(b.get("name")))
                ups = []
                for u in b.get("upgrades") or []:
                    ref = (u.get("upgrade") or {}).get("instance_reference") or ""
                    up_id = ref.rsplit("/", 1)[-1]
                    node = _upgrade_node(upgrades, ref)
                    if node is None:
                        warnings.append(f"upgrade definition not found: {ref}")
                        ups.append({"id": up_id, "name_en": None, "name_zh": None, "cp": None})
                        continue
                    ub = node["upgrade_bag"]
                    sid = _locstring_value(((ub.get("ui_info") or {}).get("screen_name")))
                    u_en, u_zh = _name_pair(loc_en, loc_zh, sid)
                    ups.append({"id": up_id, "name_en": u_en, "name_zh": u_zh, "cp": _upgrade_cp(ub)})
                    prereq_refs[up_id] = _upgrade_prereq_refs(ub)
                branches.append({"name_en": b_en, "name_zh": b_zh, "upgrades": ups})
            # 前置條件只留同一戰鬥群樹裡的升級（戰鬥群本身的啟用升級、總部研究等不算）
            all_ups = [u for b in branches for u in b["upgrades"]]
            tree_ids = {u["id"] for u in all_ups}
            for u in all_ups:
                groups = [[r.rsplit("/", 1)[-1] for r in g] for g in prereq_refs.get(u["id"], [])]
                u["requires"] = [g for g in ([x for x in g if x in tree_ids] for g in groups) if g]
            _fill_cp_total(all_ups)
            bgs.append({"faction": faction, "id": bg_id, "name_en": name_en, "name_zh": name_zh,
                        "cohdb_name": cohdb, "branches": branches})

    maps = {}
    for key, m in (maps_json or {}).items():
        if key.startswith("__") or not isinstance(m, dict):
            continue
        nm = m.get("name") if isinstance(m.get("name"), dict) else {}
        en, zh = _name_pair(loc_en, loc_zh, nm.get("locstring"))
        en = en or nm.get("en")
        mp = m.get("maxPlayers")
        try:
            players = int(mp) if mp is not None else None
        except (TypeError, ValueError):
            players = None
        maps[key] = {"name_en": _map_name(en), "name_zh": _map_name(zh), "players": players}

    pm = re.match(r"v?(\d+\.\d+\.\d+)", tag)
    data = {
        "meta": {"source": "github.com/cohstats/coh3-data", "license": "MIT",
                 "source_urls": [RAW_BASE.format(tag=tag, path=p) for p in SOURCE_FILES.values()],
                 "retrieved_at": retrieved_at, "patch": pm.group(1) if pm else None,
                 "importer_version": IMPORTER_VERSION, "tag": tag},
        "factions": factions,
        "battlegroups": bgs,
        "maps": maps,
    }
    return data, warnings


# ---------------------------------------------------------------- I/O

def _http_get(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.read()
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise ImportError_(f"download failed: {url}: {e}") from e


def latest_tag():
    tags = json.loads(_http_get(TAGS_API).decode("utf-8"))

    def key(t):
        m = re.match(r"v(\d+)\.(\d+)\.(\d+)(?:-(\d+))?$", t)
        return tuple(int(x or 0) for x in m.groups()) if m else None

    cands = [(key(t["name"]), t["name"]) for t in tags if key(t["name"])]
    if not cands:
        raise ImportError_("no parsable tags from GitHub API")
    return max(cands)[1]


class Source:
    """Cached downloader for one coh3-data tag."""

    def __init__(self, tag, cache_dir):
        self.tag = tag
        self.dir = Path(cache_dir) / f"coh3-data-{tag}"

    def get_json(self, cache_name, remote_path):
        path = self.dir / cache_name
        if not path.exists():
            body = _http_get(RAW_BASE.format(tag=self.tag, path=remote_path))
            self.dir.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(path.name + ".part")
            tmp.write_bytes(body)
            os.replace(tmp, path)
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as e:
            raise ImportError_(f"invalid JSON in {cache_name} ({path}): {e}") from e

    def upgrades(self, race):
        # tolerate a missing chunk (e.g. race with no battlegroup upgrades): caller warns per upgrade
        return self.get_json(f"upgrade_{race}.json", f"chunked/upgrade/{race}.json")


def write_atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def run(output, cache_dir, tag):
    src = Source(tag, cache_dir)
    bg = src.get_json("battlegroup.json", SOURCE_FILES["battlegroup"])
    en = src.get_json("locstring.json", SOURCE_FILES["en"])
    zh = src.get_json("zh-hant-locstring.json", SOURCE_FILES["zh"])
    maps = src.get_json("mp-maps.json", SOURCE_FILES["maps"])
    memo = {}

    def upgrades(race):
        if race not in memo:
            memo[race] = src.upgrades(race)
        return memo[race]

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    data, warnings = build_gamedata(bg, en, zh, upgrades, maps, tag, now)
    for w in warnings:
        print(f"WARNING: {w}", file=sys.stderr)
    write_atomic(output, data)
    return data, warnings


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--output", required=True)
    ap.add_argument("--cache-dir", default=".cache")
    ap.add_argument("--tag", default=DEFAULT_TAG)
    ap.add_argument("--latest", action="store_true", help="resolve newest tag via GitHub API (overrides --tag)")
    a = ap.parse_args(argv)
    try:
        tag = latest_tag() if a.latest else a.tag
        data, _ = run(a.output, a.cache_dir, tag)
    except (ImportError_, json.JSONDecodeError, KeyError, TypeError, AttributeError) as e:
        print(f"ERROR: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    bgs = data["battlegroups"]
    print(f"wrote {a.output}: tag={tag} battlegroups={len(bgs)} maps={len(data['maps'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
