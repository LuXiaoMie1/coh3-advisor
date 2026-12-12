"""Tests for scripts/import_cohdb.py, driven by the saved real HTML in tests/fixtures."""
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIX = ROOT / "tests" / "fixtures"
sys.path.insert(0, str(ROOT / "scripts"))

import import_cohdb as ic  # noqa: E402


def read(name):
    return (FIX / name).read_text(encoding="utf-8")


class ArchetypePageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.a = ic.parse_archetype(read("build_orders_americans_barracks_motor_pool.html"))

    def test_name_and_patch(self):
        self.assertEqual(self.a["name"], "Barracks Motor Pool")
        self.assertEqual(self.a["patch"], "3.0.4")

    def test_modes(self):
        m = self.a["modes"]
        self.assertEqual(set(m), {"all", "1v1", "2v2", "3v3", "4v4"})
        self.assertEqual(m["all"]["games"], 19987)
        self.assertEqual(m["all"]["wins"], 10744)
        self.assertEqual(m["all"]["losses"], 9243)
        self.assertAlmostEqual(m["all"]["winrate"], 0.538, places=3)
        self.assertEqual(m["1v1"]["games"], 2809)
        self.assertEqual(m["1v1"]["wins"], 1485)

    def test_bands(self):
        b = self.a["bands"]
        self.assertEqual(set(b), {"all", "1v1", "2v2", "3v3", "4v4"})
        self.assertEqual(set(b["all"]),
                         {"lt1000", "1000-1200", "1200-1400", "1400-1600", "1600-1800", "1800+"})
        self.assertEqual(b["1v1"]["1800+"]["games"], 83)
        self.assertIsNone(b["3v3"]["1800+"])
        self.assertEqual(b["4v4"]["lt1000"], {"winrate": 0.544, "games": 3920})
        self.assertEqual(b["4v4"]["1600-1800"]["games"], 380)

    def test_openers(self):
        o = self.a["openers"]
        self.assertEqual(o[0]["label"], "Most Common")
        self.assertEqual(o[0]["games"], 9949)
        self.assertEqual(o[0]["steps"][0],
                         {"name": "Construct Barracks", "icon": "american/buildings/barracks_us"})
        self.assertEqual(len(o[0]["steps"]), 7)
        self.assertEqual(o[1]["label"], "Variant 1")
        self.assertEqual(o[1]["games"], 6133)

    def test_followups(self):
        f = self.a["followups"]
        self.assertEqual(f[0]["games"], 14)
        self.assertEqual(f[0]["steps"][0]["name"], "M8 Greyhound Armored Car")
        self.assertNotIn("label", f[0])

    def test_tech_paths(self):
        t = self.a["tech_paths"]
        self.assertEqual(t[0]["path"], ["Barracks", "Motor Pool", "Tank Depot"])
        self.assertEqual(t[0]["games"], 11271)
        self.assertAlmostEqual(t[0]["share"], 0.561, places=3)
        self.assertEqual(t[3]["path"],
                         ["Barracks", "Motor Pool", "Weapon Support Center", "Tank Depot"])

    def test_broken_html_raises(self):
        with self.assertRaises(ic.ParseError):
            ic.parse_archetype("<html><body><h1>Oops</h1></body></html>")


class IndexPageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.idx = ic.parse_index(read("build_orders.html"))

    def test_archetype_slugs_deduped_no_query(self):
        slugs = self.idx["archetype_slugs"]
        self.assertEqual(len(slugs), len(set(slugs)))
        self.assertEqual(len(slugs), 15)
        self.assertIn("americans/barracks_motor_pool", slugs)
        self.assertIn("british_africa/platoon_command", slugs)
        self.assertTrue(all("?" not in s for s in slugs))

    def test_variant_row(self):
        row = [v for v in self.idx["variants"]
               if v["parent_slug"] == "british_africa/platoon_command" and v["variant"] == "Humber"]
        self.assertEqual(len(row), 1)
        row = row[0]
        self.assertEqual(row["games"], 10010)
        self.assertEqual(row["wins"], 5125)
        self.assertEqual(row["losses"], 4885)
        self.assertEqual(row["faction"], "british")
        self.assertEqual(row["name"], "Platoon Command · Humber")

    def test_url_encoded_variant(self):
        v = [x for x in self.idx["variants"] if x["variant"] == "Section Upgrades"]
        self.assertEqual(len(v), 1)
        self.assertEqual(v[0]["parent_slug"], "british_africa/platoon_command")

    def test_broken_html_raises(self):
        with self.assertRaises(ic.ParseError):
            ic.parse_index("<html></html>")


class BattlegroupPageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.res = ic.parse_battlegroups(read("battlegroups.html"))
        cls.bgs = cls.res["battlegroups"]

    def find(self, faction, name):
        r = [b for b in self.bgs if b["faction"] == faction and b["name"] == name]
        self.assertEqual(len(r), 1, (faction, name))
        return r[0]

    def test_patch(self):
        self.assertEqual(self.res["patch"], "3.0.4")

    def test_airborne(self):
        b = self.find("usf", "Airborne Battlegroup")
        self.assertEqual(b["wins"], 4902)
        self.assertEqual(b["losses"], 4230)
        self.assertEqual(b["games"], 9132)
        self.assertAlmostEqual(b["winrate"], 0.537, places=3)
        self.assertEqual(b["adjusted"], 4.82)
        self.assertEqual(b["selections"], 9132)

    def test_negative_adjusted_unicode_minus(self):
        self.assertEqual(self.find("usf", "Armored Battlegroup")["adjusted"], -0.28)

    def test_factions_from_structure(self):
        self.assertEqual(self.find("british", "Heavy Armor Battlegroup")["faction"], "british")
        self.assertEqual(self.find("wehrmacht", "Mechanized Battlegroup")["faction"], "wehrmacht")
        self.assertEqual(self.find("dak", "Italian Infantry")["faction"], "dak")
        self.assertEqual({b["faction"] for b in self.bgs}, {"usf", "british", "wehrmacht", "dak"})
        self.assertGreaterEqual(len(self.bgs), 20)

    def test_broken_html_raises(self):
        with self.assertRaises(ic.ParseError):
            ic.parse_battlegroups("<html><body>nothing</body></html>")


class PipelineTests(unittest.TestCase):
    def fake_fetch(self, url):
        self.assertNotIn("?", url)
        if url.endswith("/build_orders"):
            return read("build_orders.html")
        if url.endswith("/battlegroups"):
            return read("battlegroups.html")
        return read("build_orders_americans_barracks_motor_pool.html")

    def test_build_dataset_shape(self):
        data = ic.build_dataset(self.fake_fetch)
        self.assertEqual(set(data), {"meta", "archetypes", "index_variants", "battlegroups"})
        self.assertEqual(data["meta"]["patch"], "3.0.4")
        self.assertEqual(data["meta"]["source"], "cohdb.com")
        self.assertEqual(data["meta"]["importer_version"], "1")
        self.assertEqual(len(data["archetypes"]), 15)
        a = [x for x in data["archetypes"] if x["slug"] == "americans/barracks_motor_pool"][0]
        self.assertEqual(a["faction"], "usf")
        self.assertEqual(a["url"], "https://cohdb.com/build_orders/americans/barracks_motor_pool")
        self.assertEqual(a["modes"]["all"]["games"], 19987)
        json.dumps(data)  # serialisable

    def test_fail_closed_too_few_archetypes(self):
        def fetch(url):
            if url.endswith("/build_orders"):
                # index keeping only one archetype link
                return re.sub(r'href="/build_orders/(?!americans/barracks_wsc")[^"]*"',
                              'href="#"', read("build_orders.html"))
            return self.fake_fetch(url)
        with self.assertRaises(ic.ParseError):
            ic.build_dataset(fetch)

    def test_fail_closed_before_patch_3_0(self):
        def fetch(url):
            return self.fake_fetch(url).replace("3.0.4", "2.5.6")
        with self.assertRaisesRegex(ic.ParseError, "3.0"):
            ic.build_dataset(fetch)

    def test_main_broken_html_writes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            fx = Path(d) / "fx"
            fx.mkdir()
            (fx / "build_orders.html").write_text("<html>broken</html>", encoding="utf-8")
            (fx / "battlegroups.html").write_text(read("battlegroups.html"), encoding="utf-8")
            out = Path(d) / "out" / "cohdb.json"
            rc = ic.main(["--output", str(out), "--fixtures-dir", str(fx)])
            self.assertEqual(rc, 1)
            self.assertFalse(out.exists())
            self.assertEqual([p for p in out.parent.glob("*")] if out.parent.exists() else [], [])

    def test_main_failure_keeps_existing_file(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "cohdb.json"
            out.write_text('{"old": true}', encoding="utf-8")
            rc = ic.main(["--output", str(out), "--fixtures-dir", str(Path(d) / "nope")])
            self.assertEqual(rc, 1)
            self.assertEqual(out.read_text(encoding="utf-8"), '{"old": true}')

    # cohdb 換新 patch 的頭幾天，索引頁是「No build order data available for this patch.」，
    # 但各開局頁已有資料：用上一次輸出檔裡的開局清單直接抓開局頁。
    def empty_index_fetch(self, url):
        if url.endswith("/build_orders"):
            return read("build_orders_empty.html")
        return self.fake_fetch(url)

    def test_empty_index_is_its_own_error(self):
        with self.assertRaises(ic.IndexEmpty):
            ic.parse_index(read("build_orders_empty.html"))
        with self.assertRaises(ic.ParseError) as cm:
            ic.parse_index("<html>broken</html>")
        self.assertNotIsInstance(cm.exception, ic.IndexEmpty)

    def test_empty_index_falls_back_to_known_slugs(self):
        slugs = ["americans/barracks_motor_pool", "germans/luftwaffe_kompanie"]
        data = ic.build_dataset(self.empty_index_fetch, known_slugs=slugs)
        self.assertEqual([a["slug"] for a in data["archetypes"]], slugs)
        self.assertEqual([a["faction"] for a in data["archetypes"]], ["usf", "wehrmacht"])
        self.assertEqual(data["archetypes"][0]["modes"]["all"]["games"], 19987)
        self.assertEqual(data["index_variants"], [])
        self.assertEqual(data["meta"]["patch"], "3.0.4")

    def test_empty_index_without_known_slugs_fails(self):
        with self.assertRaises(ic.IndexEmpty):
            ic.build_dataset(self.empty_index_fetch)

    def test_main_empty_index_reuses_slugs_of_existing_output(self):
        with tempfile.TemporaryDirectory() as d:
            fx = Path(d) / "fx"
            fx.mkdir()
            for src, dst in [("build_orders_empty.html", "build_orders.html"), ("battlegroups.html", "battlegroups.html"),
                             ("build_orders_americans_barracks_motor_pool.html", "build_orders_americans_barracks_motor_pool.html")]:
                (fx / dst).write_text(read(src), encoding="utf-8")
            out = Path(d) / "cohdb.json"
            out.write_text(json.dumps({"archetypes": [{"slug": "americans/barracks_motor_pool"}]}), encoding="utf-8")
            rc = ic.main(["--output", str(out), "--fixtures-dir", str(fx)])
            self.assertEqual(rc, 0)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual([a["slug"] for a in data["archetypes"]], ["americans/barracks_motor_pool"])
            self.assertEqual(data["index_variants"], [])

    def test_fetcher_refuses_query_urls(self):
        f = ic.Fetcher(delay=0)
        with self.assertRaises(ic.ParseError):
            f("https://cohdb.com/build_orders/americans/wsc?variant=x")


if __name__ == "__main__":
    unittest.main()
