import importlib.util
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "tests" / "fixtures" / "matchstats_small.json"


def load_module():
    spec = importlib.util.spec_from_file_location(
        "import_matchstats", ROOT / "scripts" / "import_matchstats.py"
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def rec(w, l):
    return {"wins": w, "losses": l, "games": w + l, "winrate": round(w / (w + l), 4)}


class ImportMatchstatsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_module()
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = Path(cls.tmp.name) / "out.json"
        with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            # min_matches lowered via env-free CLI flag for the tiny fixture
            code = cls.mod.main(
                ["--output", str(cls.out), "--files", str(FIXTURE), "--min-matches", "1"]
            )
        assert code == 0, code
        cls.data = json.loads(cls.out.read_text(encoding="utf-8"))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_meta_counts(self):
        meta = self.data["meta"]
        self.assertEqual(meta["matches"], 4)
        self.assertEqual(meta["matches_by_mode"], {"1v1": 3, "2v2": 1, "3v3": 0, "4v4": 0})
        self.assertEqual(
            meta["skipped"],
            {"unknown_race": 1, "missing_rating": 1, "bad_result": 1, "inconsistent_outcome": 1},
        )
        self.assertEqual(meta["source"], "coh3stats.com open data")

    def test_faction_all_bands(self):
        f = self.data["factions"]["1v1"]["all"]
        self.assertEqual(f["usf"], rec(2, 2))
        self.assertEqual(f["wehrmacht"], rec(1, 1))
        self.assertIsNone(f["dak"])
        self.assertIsNone(f["british"])

    def test_faction_by_band(self):
        f = self.data["factions"]["1v1"]
        self.assertEqual(f["lt1000"]["usf"], rec(1, 0))
        self.assertEqual(f["1000-1200"]["usf"], rec(0, 1))
        self.assertEqual(f["1000-1200"]["wehrmacht"], rec(1, 0))
        self.assertEqual(f["1200-1400"]["wehrmacht"], rec(0, 1))
        self.assertEqual(f["1800+"]["usf"], rec(1, 1))
        self.assertIsNone(f["1400-1600"]["usf"])

    def test_faction_mode_all(self):
        f = self.data["factions"]["all"]["all"]
        self.assertEqual(f["usf"], rec(2, 3))
        self.assertEqual(f["wehrmacht"], rec(1, 2))
        self.assertEqual(f["british"], rec(1, 0))
        self.assertEqual(f["dak"], rec(1, 0))
        self.assertEqual(self.data["factions"]["2v2"]["1400-1600"]["british"], rec(1, 0))

    def test_matchups_1v1(self):
        m = self.data["matchups_1v1"]
        self.assertEqual(m["all"]["usf"]["wehrmacht"], rec(1, 1))
        self.assertEqual(m["all"]["wehrmacht"]["usf"], rec(1, 1))
        # mirror: both perspectives counted, exactly 50%
        self.assertEqual(m["all"]["usf"]["usf"], rec(1, 1))
        self.assertEqual(m["lt1000"]["usf"]["wehrmacht"], rec(1, 0))
        self.assertEqual(m["1200-1400"]["wehrmacht"]["usf"], rec(0, 1))
        # the 2v2 game must not leak into 1v1 matchups
        self.assertNotIn("british", m["all"])

    def test_maps(self):
        mp = self.data["maps"]
        self.assertEqual(mp["1v1"]["map_a"]["usf"], rec(1, 1))
        self.assertEqual(mp["1v1"]["map_b"]["usf"], rec(1, 1))
        self.assertNotIn("british", mp["1v1"]["map_a"])
        self.assertEqual(mp["2v2"]["map_a"]["british"], rec(1, 0))
        self.assertEqual(mp["all"]["map_a"]["usf"], rec(1, 2))
        self.assertEqual(mp["all"]["map_a"]["wehrmacht"], rec(1, 2))

    def _run_expect_fail(self, payload):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        src = Path(d.name) / "in.json"
        src.write_text(payload, encoding="utf-8")
        out = Path(d.name) / "out.json"
        with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            code = self.mod.main(["--output", str(out), "--files", str(src), "--min-matches", "1"])
        self.assertEqual(code, 1)
        self.assertFalse(out.exists())
        self.assertEqual([p.name for p in Path(d.name).iterdir() if p.name != "in.json"], [])

    def test_empty_file_fails_closed(self):
        self._run_expect_fail("")

    def test_all_skipped_fails_closed(self):
        self._run_expect_fail(json.dumps({"matches": [
            {"mapname": "x", "matchtype_id": 20, "matchhistoryreportresults": [
                {"resulttype": 1, "teamid": 0, "race_id": 999, "matchhistorymember": {"oldrating": 1}},
                {"resulttype": 0, "teamid": 1, "race_id": 999, "matchhistorymember": {"oldrating": 1}}]}]}))

    def test_only_matches_since_patch_3_0_are_counted(self):
        def match(ts):
            m = {"mapname": "x", "matchtype_id": 20, "matchhistoryreportresults": [
                {"resulttype": 1, "teamid": 0, "race_id": 129494, "matchhistorymember": {"oldrating": 1100}},
                {"resulttype": 0, "teamid": 1, "race_id": 137123, "matchhistorymember": {"oldrating": 1100}}]}
            if ts is not None:
                m["startgametime"] = ts
            return m
        s = self.mod.Stats()
        for ts in (self.mod.PATCH_3_0_START - 1, None, self.mod.PATCH_3_0_START):
            s.add_match(match(ts))
        self.assertEqual(s.matches, 1)
        self.assertEqual(s.skipped, {"before_3_0": 1, "missing_time": 1})
        self.assertEqual(self.data["meta"]["since"], "2026-11-05")

    def test_default_min_matches_fails_closed(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        out = Path(d.name) / "out.json"
        with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            code = self.mod.main(["--output", str(out), "--files", str(FIXTURE)])
        self.assertEqual(code, 1)
        self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main()
