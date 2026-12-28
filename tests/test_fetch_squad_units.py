"""Tests for scripts/fetch_squad_units.py: the reduction of a cohdb replay to the squad's units, and the walk."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import fetch_squad_units as fu  # noqa: E402

A, B = 276669, 251957


def ev(*names):
    return [{"t": i * 10, "name": n} for i, n in enumerate(names)]


def replay(match_id, **players):
    """players: a=(units, bg_picks) for squad member A, stranger=... for somebody else."""
    ids = {"a": A, "b": B, "stranger": 999}
    return {"match_id": match_id, "mode": "4v4", "players": [
        {"player_id": ids[k], "name": k, "faction": "dak", "units": ev(*u), "battlegroup": None,
         "structures": [], "upgrades": [], "bg_picks": ev(*bg)}
        for k, (u, bg) in players.items()]}


class ReduceTest(unittest.TestCase):
    def test_counts_units_and_ability_uses_of_squad_members_only(self):
        rec = replay(77, a=(["Tiger Heavy Tank", "Grenadier Squad", "Grenadier Squad"],
                            ["Selects Luftwaffe Battlegroup", "Selects Flak 38 Anti-Air Emplacement", "Stuka Loiter",
                             "Selects Support Bunkers", "Selects Flak 38 Anti-Air Emplacement", "Stuka Loiter", "Player dropped"]),
                     stranger=(["Riflemen Squad"], []))
        self.assertEqual(fu.reduce(rec, {A, B}), {str(A): {
            "units": {"Tiger Heavy Tank": 1, "Grenadier Squad": 2}, "uses": {"Stuka Loiter": 2},
            "emp": ["Flak 38 Anti-Air Emplacement", "Support Bunkers"], "bg": None}})

    def test_keeps_the_battlegroup_and_null_when_none_was_picked(self):
        rec = replay(77, a=(["Grenadier Squad"], []), b=(["Grenadier Squad"], []))
        rec["players"][0]["battlegroup"] = "Luftwaffe"
        out = fu.reduce(rec, {A, B})
        self.assertEqual((out[str(A)]["bg"], out[str(B)]["bg"]), ("Luftwaffe", None))

    def test_player_without_build_rows_is_left_out(self):
        rec = replay(77, a=(["Grenadier Squad"], []))
        rec["players"].append({"player_id": B, "name": "b", "faction": "usf"})  # cohdb had no builds for B
        self.assertEqual(list(fu.reduce(rec, {A, B})), [str(A)])

    def test_no_squad_member_gives_nothing(self):
        self.assertEqual(fu.reduce(replay(77, stranger=(["Riflemen Squad"], [])), {A, B}), {})


class CollectTest(unittest.TestCase):
    def setUp(self):
        self.lists = {A: [501, 502, 503], B: [502, 504]}
        self.replays = {
            501: replay(11, a=(["Grenadier Squad"], [])),
            502: replay(12, a=(["Pioneer Squad"], []), b=(["Wespe Self-propelled Artillery"], [])),
            503: None,                                        # page could not be parsed
            504: replay(None, b=(["Riflemen Squad"], [])),    # cohdb shows no match id
        }
        self.asked = []

    def get_replay(self, rid):
        self.asked.append(rid)
        return self.replays[rid]

    def test_fetches_each_new_replay_once_and_keys_by_match_id(self):
        out, failed = fu.collect([A, B], lambda pid: self.lists[pid], self.get_replay, None, limit=10)
        self.assertEqual(self.asked, [501, 502, 503, 504])
        self.assertEqual(sorted(out["matches"]), ["11", "12"])
        self.assertEqual(out["matches"]["12"], {"replay_id": 502, "players": {
            str(A): {"units": {"Pioneer Squad": 1}, "uses": {}, "emp": [], "bg": None},
            str(B): {"units": {"Wespe Self-propelled Artillery": 1}, "uses": {}, "emp": [], "bg": None}}})
        self.assertEqual(out["seen"], [501, 502, 504])        # 503 failed: tried again next run
        self.assertEqual(len(failed), 1)

    def test_keeps_old_matches_and_skips_replays_already_seen(self):
        old = {"seen": [501, 400], "matches": {"11": {"replay_id": 501, "players": {}}, "9": {"replay_id": 400, "players": {}}}}
        out, _ = fu.collect([A, B], lambda pid: self.lists[pid], self.get_replay, old, limit=10)
        self.assertNotIn(501, self.asked)
        self.assertEqual(sorted(out["matches"]), ["11", "12", "9"])
        self.assertEqual(out["seen"], [400, 501, 502, 504])

    def test_limit_caps_new_replays_per_run(self):
        fu.collect([A, B], lambda pid: self.lists[pid], self.get_replay, None, limit=2)
        self.assertEqual(self.asked, [501, 502])

    def test_player_list_failure_is_reported_and_the_others_still_run(self):
        def lists(pid):
            if pid == A:
                raise OSError("boom")
            return self.lists[pid]
        _out, failed = fu.collect([A, B], lists, self.get_replay, None, limit=10)
        self.assertEqual(self.asked, [502, 504])
        self.assertTrue(any("boom" in f for f in failed))

    def test_every_player_list_failing_raises(self):
        def lists(pid):
            raise OSError("boom")
        with self.assertRaises(fu.FetchError):
            fu.collect([A, B], lists, self.get_replay, None, limit=10)


class MainTest(unittest.TestCase):
    def test_failure_keeps_existing_file(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "squad_units.json"
            out.write_text('{"old": true}', encoding="utf-8")

            def boom(path):
                raise OSError("offline")
            rc = fu.main(["--profiles", "1,2", "--output", str(out)], get=boom)
            self.assertEqual(rc, 1)
            self.assertEqual(json.loads(out.read_text(encoding="utf-8")), {"old": True})


if __name__ == "__main__":
    unittest.main()
