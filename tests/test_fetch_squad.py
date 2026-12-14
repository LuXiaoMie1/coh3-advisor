"""Tests for scripts/fetch_squad.py, driven by a trimmed real API response in tests/fixtures."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIX = ROOT / "tests" / "fixtures" / "squad_history.json"
sys.path.insert(0, str(ROOT / "scripts"))

import fetch_squad as fs  # noqa: E402

MIE, LE, JACK = 276669, 251957, 63495
SQUAD = [MIE, LE, JACK]


def raw():
    return json.loads(FIX.read_text(encoding="utf-8"))


class NormalizeTests(unittest.TestCase):
    def setUp(self):
        self.data = fs.normalize(raw(), SQUAD)
        self.by_id = {m["id"]: m for m in self.data["matches"]}

    def test_players_keep_requested_order_with_alias(self):
        self.assertEqual(self.data["players"], [
            {"id": MIE, "name": "LuXiaoMie"}, {"id": LE, "name": "LuXiaoLe"}, {"id": JACK, "name": "Jack449"}])

    def test_matches_newest_first(self):
        self.assertEqual([m["id"] for m in self.data["matches"]],
                         [94597879, 82302423, 77857397, 77561818, 22562344])

    def test_pvp_match(self):
        m = self.by_id[94597879]
        self.assertEqual((m["kind"], m["size"], m["map"], m["start"], m["duration"]),
                         ("pvp", 4, "oliveto_citra_8p", 1797096867, 921))
        self.assertEqual(len(m["players"]), 8)
        jack = next(p for p in m["players"] if p["id"] == JACK)
        self.assertEqual(jack, {"id": JACK, "team": 1, "faction": "wehrmacht", "win": False,
                                "dmg": 2864, "kills": 40, "deaths": 62, "sqkill": 2, "sqlost": 4,
                                "vkill": 0, "vlost": 0, "pcap": 4, "plost": 2, "cmds": 593,
                                "vprod": 1, "sqprod": 10, "bprod": 8, "abil": 39, "cabil": 0, "rein": 30})

    def test_strangers_are_anonymous(self):
        m = self.by_id[94597879]
        self.assertEqual(sorted(p["id"] for p in m["players"] if p["id"]), sorted(SQUAD))
        self.assertEqual(sum(1 for p in m["players"] if p["id"] is None), 5)

    def test_kinds(self):
        self.assertEqual({i: (m["kind"], m["size"]) for i, m in self.by_id.items()}, {
            94597879: ("pvp", 4), 77561818: ("pvp", 3), 77857397: ("ai", 4),
            22562344: ("pvp", 2), 82302423: ("custom", 3)})

    def test_win_flag(self):
        mie = next(p for p in self.by_id[77561818]["players"] if p["id"] == MIE)
        self.assertIs(mie["win"], True)
        self.assertEqual((mie["faction"], mie["dmg"], mie["deaths"]), ("wehrmacht", 444, 11))

    def test_same_match_reported_once_per_profile_is_kept_once(self):
        r = raw()
        r["matchHistoryStats"] = r["matchHistoryStats"] + r["matchHistoryStats"][:2]
        self.assertEqual([m["id"] for m in fs.normalize(r, SQUAD)["matches"]],
                         [94597879, 82302423, 77857397, 77561818, 22562344])

    def test_bad_result_code_raises(self):
        r = raw()
        r["result"] = {"code": 1, "message": "nope"}
        with self.assertRaisesRegex(fs.FetchError, "nope"):
            fs.normalize(r, SQUAD)


class MergeTests(unittest.TestCase):
    def test_keeps_old_matches_and_new_wins_on_same_id(self):
        new = fs.normalize(raw(), SQUAD)
        old = {"players": [{"id": MIE, "name": "OldName"}],
               "matches": [{"id": 1, "start": 5, "players": []}, {"id": 94597879, "start": 1797096867, "players": [], "stale": True}]}
        out = fs.merge(old, new)
        self.assertEqual([m["id"] for m in out["matches"]], [94597879, 82302423, 77857397, 77561818, 22562344, 1])
        self.assertNotIn("stale", out["matches"][0])
        self.assertEqual(out["players"][0]["name"], "LuXiaoMie")

    def test_no_old_file(self):
        new = fs.normalize(raw(), SQUAD)
        self.assertEqual(fs.merge(None, new)["matches"], new["matches"])


class MainTests(unittest.TestCase):
    def test_writes_output_from_fixture(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "squad.json"
            rc = fs.main(["--profiles", "276669,251957,63495", "--output", str(out), "--fixture", str(FIX)])
            self.assertEqual(rc, 0)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(len(data["matches"]), 5)
            self.assertEqual(data["meta"]["source"], "coh3-api.reliclink.com")
            self.assertRegex(data["meta"]["retrieved_at"], r"^\d{4}-\d\d-\d\dT")

    def test_failure_keeps_existing_file(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "squad.json"
            out.write_text('{"old": true}', encoding="utf-8")
            rc = fs.main(["--profiles", "1", "--output", str(out), "--fixture", str(Path(d) / "nope.json")])
            self.assertEqual(rc, 1)
            self.assertEqual(out.read_text(encoding="utf-8"), '{"old": true}')


if __name__ == "__main__":
    unittest.main()
