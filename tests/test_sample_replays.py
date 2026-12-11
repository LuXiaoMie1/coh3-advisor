import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import sample_replays as s  # noqa: E402

H = "0123456789abcdef0123456789abcdef"  # asset hash stand-in
RIFF_WEBP = b"RIFF\x10\x00\x00\x00WEBPVP8 "


def img(key):
    return f'<img class="w-8" alt="" src="/assets/{key}-{H}.webp" />'


LEADERBOARD = f"""
<div>Rank #1</div><div>Player</div>{img("ui/flags/kr")}
<a class="x" href="/players/871">Rei</a><div>ELO</div><div>2,172</div><div>Record 1195 – 180</div>
<div>Rank #1</div><div>Player</div>{img("ui/flags/kr")}
<a class="x" href="/players/871">Rei</a><div>ELO</div><div>2,172</div>
<div>Rank #2</div><div>Player</div><a href="/players/3022">FeriG</a><div>ELO</div><div>2,128</div>
"""

REPLAY = f"""
<title>cohdb – Match 93599833</title><h1>Match 93599833</h1>
<span>Mode</span><span>1v1</span><span>Map</span><span>(2) Pachino Stalemate</span>
<span>Duration</span><span>26:03</span><span>Uploaded</span><span> System · Dec 2, 2026 </span>
<span>Patch</span><span>v3.0.4</span>
<div>Victor</div><span class="hidden"> Axis </span><button>Reveal</button>
<h3>Allies</h3><div>Player</div>{img("common/factions/british_mipped")}
<a href="/players/229969">CHMA | one</a><div>Faction</div>{img("common/factions/british_mipped")}<span>British</span>
<div>ELO</div><div>1,042</div><div>cohdb Rating</div><div>1,114</div>
<div>Battlegroup</div>{img("races/british/battlegroups/armored_uk_icon_mipped")}<span>Heavy Armor</span>
{img("races/british/battlegroups/armored_uk_icon_mipped")}<div>Battlegroup</div><span>Heavy Armor</span>
<h3>Axis</h3><div>Player</div>
<a href="/players/684029">two</a><div>Faction</div>{img("common/factions/afrika_korps_mipped")}<span>DAK</span>
<div>ELO</div><div>—</div>
"""


def tip(left, value, src="a"):
    return (f'<div style="left: {left}%" data-controller="tooltip" '
            f'data-tooltip-content-value="{value}" ><img alt="x" src="/assets/{src}-{H}.webp" /></div>')


def row(label, *tips):
    return (f'<div><span class="text-xs text-gray-500 uppercase tracking-wide">{label}</span></div>'
            + "".join(tips))


BUILDS = (
    '<span class="text-sm font-semibold text-lime-400">CHMA | one</span> '
    '<span class="text-xs text-gray-400">Company Command</span>'
    '<span class="uppercase">Bldgs</span>' + tip(1, "0:08 &amp;mdash; ignored compact row")
    + row("Units", tip(9, "0:58 &amp;mdash; Royal Engineer Section"), tip(2, "0:31 &amp;mdash; Dingo Light Scout Car"))
    + row("Structures", tip(1, "0:08 &amp;mdash; Construct Section Command Post"))
    + row("Upgrades")
    + row("Battlegroup", tip(1, "0:14 &amp;mdash; Selects Heavy Armor Battlegroup"),
          tip(30, "7:45 &amp;mdash; Selects Vehicle Refit&lt;br&gt;7:45 &amp;mdash; Selects Radio Net"))
    + '<span class="text-sm font-semibold text-orange-400">two</span> '
      '<span class="text-xs text-gray-400">Fire Support — Panzer Followup</span>'
    + row("Units", tip(3, "1:05 &amp;mdash; Panzergrenadier Squad"))
)


class LeaderboardTest(unittest.TestCase):
    def test_each_player_once_with_rank_and_elo(self):
        self.assertEqual(s.parse_leaderboard(LEADERBOARD), [
            {"rank": 1, "player_id": 871, "name": "Rei", "elo": 2172},
            {"rank": 2, "player_id": 3022, "name": "FeriG", "elo": 2128},
        ])


class PlayerMatchesTest(unittest.TestCase):
    def test_each_row_gives_replay_id_and_mode(self):
        page = ('<tr data-href="/replays/7851663" onclick="x"><td><span> 1v1 </span></td></tr>'
                '<tr data-href="/replays/7851000" onclick="x"><td><span>4v4</span></td>'
                '<a href="/replays/7851000">Download</a></tr>')
        self.assertEqual(s.parse_player_matches(page), [
            {"replay_id": 7851663, "mode": "1v1"}, {"replay_id": 7851000, "mode": "4v4"}])


class TeamSeedsTest(unittest.TestCase):
    def test_highest_elo_players_of_team_games_excluding_already_visited(self):
        replays = [
            {"mode": "1v1", "players": [{"player_id": 1, "elo": 2100}, {"player_id": 2, "elo": 2000}]},
            {"mode": "4v4", "players": [{"player_id": 3, "elo": 1500}, {"player_id": 4, "elo": 1900},
                                        {"player_id": 5, "elo": None}, {"player_id": 9, "elo": 1990}]},
            {"mode": "3v3", "players": [{"player_id": 4, "elo": 1700}, {"player_id": 6, "elo": 1600}]},
        ]
        self.assertEqual(s.team_seeds(replays, visited={9}, limit=3), [4, 6, 3])


class BudgetTest(unittest.TestCase):
    def test_stops_handing_out_work_once_the_deadline_has_passed(self):
        ticks = iter([0, 10, 20, 30, 40])
        self.assertEqual(list(s.within_budget(["a", "b", "c", "d"], deadline=25, clock=lambda: next(ticks))), ["a", "b", "c"])


class PruneTest(unittest.TestCase):
    def test_keeps_only_recent_matches_newest_first(self):
        replays = [{"replay_id": 1, "date": "2026-11-01"}, {"replay_id": 2, "date": "2026-12-01"},
                   {"replay_id": 3, "date": "2026-11-20"}]
        self.assertEqual([r["replay_id"] for r in s.prune(replays, today="2026-12-02", days=14)], [2, 3])


class ReplayTest(unittest.TestCase):
    def test_match_header(self):
        r = s.parse_replay(REPLAY)
        self.assertEqual(
            {k: r[k] for k in ("match_id", "mode", "map", "duration", "date", "patch", "victor")},
            {"match_id": 93599833, "mode": "1v1", "map": "Pachino Stalemate", "duration": "26:03",
             "date": "2026-12-02", "patch": "3.0.4", "victor": "axis"})

    def test_players_with_faction_elo_and_battlegroup(self):
        self.assertEqual(s.parse_replay(REPLAY)["players"], [
            {"player_id": 229969, "name": "CHMA | one", "faction": "british", "elo": 1042,
             "battlegroup": "Heavy Armor"},
            {"player_id": 684029, "name": "two", "faction": "dak", "elo": None, "battlegroup": None},
        ])

    def test_page_without_match_header_is_rejected(self):
        self.assertIsNone(s.parse_replay("<html><title>Just a moment...</title></html>"))


class BuildsTest(unittest.TestCase):
    def test_rows_are_time_ordered_and_multi_line_tooltips_split(self):
        b = s.parse_builds(BUILDS)[0]
        self.assertEqual((b["name"], b["archetype"]), ("CHMA | one", "Company Command"))
        self.assertEqual(b["units"], [
            {"t": 31, "name": "Dingo Light Scout Car"}, {"t": 58, "name": "Royal Engineer Section"}])
        self.assertEqual(b["structures"], [{"t": 8, "name": "Construct Section Command Post"}])
        self.assertEqual(b["upgrades"], [])
        self.assertEqual(b["battlegroup"], [
            {"t": 14, "name": "Selects Heavy Armor Battlegroup"},
            {"t": 465, "name": "Selects Vehicle Refit"}, {"t": 465, "name": "Selects Radio Net"}])

    def test_second_player_does_not_inherit_first_players_rows(self):
        b = s.parse_builds(BUILDS)[1]
        self.assertEqual(b["archetype"], "Fire Support — Panzer Followup")
        self.assertEqual(b["units"], [{"t": 65, "name": "Panzergrenadier Squad"}])
        self.assertEqual(b["battlegroup"], [])

    def test_player_without_archetype_label_still_gets_a_section(self):
        page = ('<div class="flex items-baseline gap-2"> '
                '<span class="text-sm font-semibold text-lime-400">Rei</span> </div> '
                '<div class="text-xs text-gray-600">Barracks</div>'
                + row("Units", tip(2, "0:07 &amp;mdash; M29 Weasel Recon Vehicle"))
                + '<span class="text-sm font-semibold text-orange-400">two</span> '
                  '<span class="text-xs text-gray-400">Fire Support</span>'
                + row("Units", tip(3, "1:05 &amp;mdash; Panzergrenadier Squad")))
        b = s.parse_builds(page)
        self.assertEqual([(x["name"], x["archetype"]) for x in b], [("Rei", None), ("two", "Fire Support")])
        self.assertEqual(b[0]["units"], [{"t": 7, "name": "M29 Weasel Recon Vehicle"}])

    def test_merge_attaches_builds_to_matching_player(self):
        r = s.merge(s.parse_replay(REPLAY), s.parse_builds(BUILDS))
        self.assertEqual(r["players"][1]["archetype"], "Fire Support — Panzer Followup")
        self.assertEqual(r["players"][0]["bg_picks"][0]["name"], "Selects Heavy Armor Battlegroup")


class IconsTest(unittest.TestCase):
    PAGE = (
        '<span class="text-sm font-semibold text-lime-400">CHMA | one</span> '
        + row("Units", tip(2, "0:31 &amp;mdash; Dingo Light Scout Car&lt;br&gt;0:40 &amp;mdash; Infantry Section",
                           "races/british/vehicles/dingo_uk"))
        + row("Structures", tip(1, "0:08 &amp;mdash; Construct Section Command Post", "races/british/buildings/hq_uk"))
        + row("Upgrades", tip(5, "2:00 &amp;mdash; Grenade Package", "races/british/abilities/grenade"),
              tip(6, "2:30 &amp;mdash; Construct Resource Cache", "races/british/buildings/cache_uk"))
        + row("Battlegroup", tip(1, "0:14 &amp;mdash; Selects Radio Net", "common/battlegroups/radio_net"),
              tip(9, "3:00 &amp;mdash; Recon Loiter", "common/abilities/recon")))

    def test_icons_pair_first_event_of_marker_with_its_image_for_rows_the_site_shows(self):
        self.assertEqual(s.parse_builds(self.PAGE)[0]["icons"], {
            "Dingo Light Scout Car": f"/assets/races/british/vehicles/dingo_uk-{H}.webp",
            "Construct Section Command Post": f"/assets/races/british/buildings/hq_uk-{H}.webp",
            "Grenade Package": f"/assets/races/british/abilities/grenade-{H}.webp",
            "Construct Resource Cache": f"/assets/races/british/buildings/cache_uk-{H}.webp",
            "Selects Radio Net": f"/assets/common/battlegroups/radio_net-{H}.webp",
            "Recon Loiter": f"/assets/common/abilities/recon-{H}.webp"})

    def test_merge_collects_icons_per_faction(self):
        icons = {}
        s.merge(s.parse_replay(REPLAY), s.parse_builds(BUILDS), icons)
        first = s.parse_replay(REPLAY)["players"][0]["faction"]
        self.assertEqual(icons[first]["Dingo Light Scout Car"], f"/assets/a-{H}.webp")

    def test_save_icons_skips_existing_and_rejects_non_webp(self):
        import tempfile
        webp = RIFF_WEBP
        asked = []

        def get(url):
            asked.append(url)
            return b"<html>" if url.endswith(f"bad-{H}.webp") else webp
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "have.webp").write_bytes(webp)
            saved, failed = s.save_icons({f"/assets/races/have-{H}.webp", f"/assets/races/x/new-{H}.webp",
                                          f"/assets/races/bad-{H}.webp"}, Path(d), get)
            self.assertEqual((saved, [k for k, _ in failed]), (1, ["bad"]))
            self.assertTrue((Path(d) / "x" / "new.webp").exists())
            self.assertFalse(any("have" in u for u in asked))

    def test_save_icons_keeps_hyphenated_names(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            saved, failed = s.save_icons({f"/assets/races/afrika_corps/abilities/anti-tank_barrage-{H}.webp"},
                                         Path(d), lambda url: RIFF_WEBP)
            self.assertEqual((saved, failed), (1, []))
            self.assertTrue((Path(d) / "afrika_corps" / "abilities" / "anti-tank_barrage.webp").exists())


if __name__ == "__main__":
    unittest.main()
