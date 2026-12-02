"""Tests for scripts/import_gamedata.py (fixtures: tests/fixtures/gamedata/, cut from coh3-data v3.0.4-1)."""
import copy
import io
import json
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import import_gamedata as ig  # noqa: E402

FIX = ROOT / "tests" / "fixtures" / "gamedata"
UPGRADE_RACES = ("american", "british", "german", "afrika_korps")


def load(name):
    return json.loads((FIX / name).read_text(encoding="utf-8"))


def build(bg=None, en=None, zh=None, maps=None):
    ups = {r: load(f"upgrade_{r}.json") for r in UPGRADE_RACES}
    return ig.build_gamedata(
        bg if bg is not None else load("battlegroup.json"),
        en if en is not None else load("locstring.json"),
        zh if zh is not None else load("zh-hant-locstring.json"),
        lambda race: ups.get(race, {}),
        maps if maps is not None else load("mp-maps.json"),
        tag="v3.0.4-1",
        retrieved_at="2026-12-01T00:00:00Z",
    )


class ParseTests(unittest.TestCase):
    def setUp(self):
        self.data, self.warnings = build()
        self.bgs = {(b["faction"], b["id"]): b for b in self.data["battlegroups"]}

    def test_meta(self):
        m = self.data["meta"]
        self.assertEqual(m["source"], "github.com/cohstats/coh3-data")
        self.assertEqual(m["license"], "MIT")
        self.assertEqual(m["tag"], "v3.0.4-1")
        self.assertEqual(m["patch"], "3.0.4")

    def test_factions(self):
        f = self.data["factions"]
        self.assertEqual(f["usf"], {"name_en": "US Forces", "name_zh": "美國軍隊"})
        self.assertEqual(f["wehrmacht"]["name_zh"], "國防軍")
        self.assertEqual(f["dak"]["name_zh"], "非洲軍團")
        self.assertEqual(f["british"]["name_en"], "British Forces")

    def test_battlegroup_names_and_branches(self):
        bg = self.bgs[("wehrmacht", "mechanized")]
        self.assertEqual(bg["name_en"], "Mechanized Battlegroup")
        self.assertEqual(bg["name_zh"], "機械化戰鬥群")
        self.assertEqual(len(bg["branches"]), 2)
        self.assertEqual(bg["branches"][0]["name_en"], "Mechanized Armor")
        self.assertEqual(bg["branches"][0]["name_zh"], "機械化裝甲")
        self.assertEqual(len(bg["branches"][0]["upgrades"]), 4)

    def test_upgrade_name_and_cp(self):
        up = {u["id"]: u for u in self.bgs[("wehrmacht", "mechanized")]["branches"][0]["upgrades"]}
        raid = up["mechanized_left_1a_raid_package"]
        self.assertEqual(raid["name_en"], "Raid Package")
        self.assertEqual(raid["name_zh"], "突襲裝備包")
        self.assertEqual(raid["cp"], 2)
        right = {u["id"]: u for u in self.bgs[("wehrmacht", "mechanized")]["branches"][1]["upgrades"]}
        self.assertEqual(right["mechanized_right_2b_encirclement_barrage"]["cp"], 3)
        self.assertEqual(right["mechanized_right_2b_encirclement_barrage"]["name_zh"], "火炮彈幕校準")

    def test_prerequisites_and_cumulative_cp(self):
        # 遊戲裡第二層要先解鎖第一層：八輪裝甲車本身 2 點，前一層突襲裝備包 2 點 → 最少累計 4 點
        bg = self.bgs[("wehrmacht", "mechanized")]
        left = {u["id"]: u for u in bg["branches"][0]["upgrades"]}
        right = {u["id"]: u for u in bg["branches"][1]["upgrades"]}
        self.assertEqual(left["mechanized_left_1a_raid_package"]["requires"], [])
        self.assertEqual(left["mechanized_left_1a_raid_package"]["cp_total"], 2)
        self.assertEqual(left["mechanized_left_2b_8_rad"]["requires"], [["mechanized_left_1a_raid_package"]])
        self.assertEqual(left["mechanized_left_2b_8_rad"]["cp_total"], 4)
        # 右邊：id 的數字不是層數（3a 衝鋒隊其實在第二層），要照前置條件算
        # 衝鋒隊 1 ＋ 第一層最便宜 1 ＝ 2；彈幕 3 ＋ 第二層最便宜那條（衝鋒隊累計 2）＝ 5
        self.assertEqual(right["mechanized_right_3a_stosstruppen_package"]["cp_total"], 2)
        self.assertEqual(right["mechanized_right_2b_encirclement_barrage"]["cp_total"], 5)
        self.assertEqual(right["mechanized_right_3b_wespe"]["cp_total"], 4)

    def test_upgrade_without_cp_requirement_is_free(self):
        # 戰鬥群第一層常有免費升級（遊戲資料沒有資源條件或 command 為 0）→ 0 點，下層照常累計
        ups = {r: load(f"upgrade_{r}.json") for r in UPGRADE_RACES}
        raid = ups["german"]["battlegroups"]["mechanized"]["mechanized_left_1a_raid_package"]["upgrade_bag"]
        raid["requirements"] = [r for r in raid["requirements"]
                                if not r["required"]["template_reference"]["value"].endswith("required_player_resources")]
        data, _ = ig.build_gamedata(load("battlegroup.json"), load("locstring.json"), load("zh-hant-locstring.json"),
                                    lambda race: ups.get(race, {}), load("mp-maps.json"),
                                    tag="t", retrieved_at="2026-12-01T00:00:00Z")
        bg = next(b for b in data["battlegroups"] if b["id"] == "mechanized")
        left = {u["id"]: u for u in bg["branches"][0]["upgrades"]}
        self.assertEqual(left["mechanized_left_1a_raid_package"]["cp"], 0)
        self.assertEqual(left["mechanized_left_2b_8_rad"]["cp_total"], 2)

    def test_upgrade_without_name_is_null(self):
        up = {u["id"]: u for u in self.bgs[("wehrmacht", "mechanized")]["branches"][0]["upgrades"]}
        pan = up["mechanized_left_panther_production_unlock_ger"]
        self.assertIsNone(pan["name_en"])
        self.assertIsNone(pan["name_zh"])

    def test_faction_mapping(self):
        self.assertIn(("usf", "airborne"), self.bgs)
        self.assertIn(("british", "british_armored"), self.bgs)
        self.assertIn(("dak", "subterfuge"), self.bgs)

    def test_cohdb_names(self):
        self.assertEqual(self.bgs[("usf", "airborne")]["cohdb_name"], "Airborne Battlegroup")
        self.assertEqual(self.bgs[("usf", "special_weapons")]["cohdb_name"], "Heavy Weapons")
        self.assertEqual(self.bgs[("british", "british_armored")]["cohdb_name"], "Heavy Armor Battlegroup")
        self.assertEqual(self.bgs[("dak", "subterfuge")]["cohdb_name"], "Battlefield Espionage Battlegroup")
        self.assertEqual(self.bgs[("wehrmacht", "mechanized")]["cohdb_name"], "Mechanized Battlegroup")
        self.assertEqual(self.warnings, [])

    def test_cohdb_name_rule(self):
        self.assertEqual(ig.cohdb_name_for("Armored Support"), "Armored Support Battlegroup")
        self.assertEqual(ig.cohdb_name_for("Italian Infantry"), "Italian Infantry")
        self.assertEqual(ig.cohdb_name_for("Special Service Battlegroup"), "Special Service Battlegroup")
        self.assertIsNone(ig.cohdb_name_for("Totally New Battlegroup"))
        self.assertIsNone(ig.cohdb_name_for(None))

    def test_unmatched_cohdb_name_warns_and_is_null(self):
        en = load("locstring.json")
        en["11182421"] = "Brand New Battlegroup"
        data, warnings = build(en=en)
        bg = next(b for b in data["battlegroups"] if b["id"] == "mechanized")
        self.assertIsNone(bg["cohdb_name"])
        self.assertTrue(any("mechanized" in w and "cohdb" in w for w in warnings))

    def test_maps(self):
        m = self.data["maps"]["faymonville"]
        self.assertEqual(m["name_en"], "Faymonville")
        self.assertEqual(m["name_zh"], "費蒙維爾")
        self.assertEqual(m["players"], 2)
        self.assertIn("angoville_farms_2p", self.data["maps"])
        self.assertNotIn("__meta", self.data["maps"])


class ErrorPathTests(unittest.TestCase):
    def test_missing_locstring_id_gives_null_not_crash(self):
        zh = load("zh-hant-locstring.json")
        en = load("locstring.json")
        del zh["11182421"]
        del en["11245097"]
        del zh["11245097"]
        data, _ = build(en=en, zh=zh)
        bg = next(b for b in data["battlegroups"] if b["id"] == "mechanized")
        self.assertEqual(bg["name_en"], "Mechanized Battlegroup")
        self.assertIsNone(bg["name_zh"])
        self.assertIsNone(bg["branches"][0]["name_en"])
        self.assertIsNone(bg["branches"][0]["name_zh"])

    def test_zh_identical_to_en_counts_as_untranslated(self):
        zh = load("zh-hant-locstring.json")
        zh["11182421"] = "Mechanized Battlegroup"
        data, _ = build(zh=zh)
        bg = next(b for b in data["battlegroups"] if b["id"] == "mechanized")
        self.assertIsNone(bg["name_zh"])

    def test_missing_upgrade_definition_gives_null_cp(self):
        bg = load("battlegroup.json")
        bg["races"]["german"]["mechanized"]["techtree_bag"]["branches"][0]["branch"]["upgrades"].append(
            {"upgrade": {"instance_reference": "upgrade/german/battlegroups/mechanized/does_not_exist"}}
        )
        data, warnings = build(bg=bg)
        b = next(x for x in data["battlegroups"] if x["id"] == "mechanized")
        last = b["branches"][0]["upgrades"][-1]
        self.assertEqual(last["id"], "does_not_exist")
        self.assertIsNone(last["cp"])
        self.assertIsNone(last["cp_total"])
        self.assertIsNone(last["name_en"])
        self.assertTrue(any("does_not_exist" in w for w in warnings))

    def test_unknown_race_is_skipped_with_warning(self):
        bg = copy.deepcopy(load("battlegroup.json"))
        bg["races"]["martian"] = {"x": {"pbgid": 1.0, "techtree_bag": {"branches": []}}}
        data, warnings = build(bg=bg)
        self.assertFalse(any(b["id"] == "x" for b in data["battlegroups"]))
        self.assertTrue(any("martian" in w for w in warnings))


class CliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.cache = self.tmp / "cache"
        d = self.cache / "coh3-data-v3.0.4-1"
        d.mkdir(parents=True)
        for f in FIX.iterdir():
            shutil.copy(f, d / f.name)
        self.cachedir = d
        self.out = self.tmp / "out" / "gamedata.json"

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_cli(self):
        err, out = io.StringIO(), io.StringIO()
        with redirect_stderr(err), redirect_stdout(out):
            code = ig.main(["--output", str(self.out), "--cache-dir", str(self.cache), "--tag", "v3.0.4-1"])
        return code, err.getvalue()

    def test_success_writes_file(self):
        code, _ = self.run_cli()
        self.assertEqual(code, 0)
        data = json.loads(self.out.read_text(encoding="utf-8"))
        self.assertEqual(data["meta"]["tag"], "v3.0.4-1")
        self.assertEqual(len(data["battlegroups"]), 5)
        self.assertEqual(list(self.out.parent.glob("*.tmp")), [])

    def test_bad_json_exits_1_and_keeps_existing_output(self):
        self.out.parent.mkdir(parents=True)
        self.out.write_text('{"old": true}', encoding="utf-8")
        (self.cachedir / "battlegroup.json").write_text("{not json", encoding="utf-8")
        code, err = self.run_cli()
        self.assertEqual(code, 1)
        self.assertEqual(self.out.read_text(encoding="utf-8"), '{"old": true}')
        self.assertIn("battlegroup.json", err)


if __name__ == "__main__":
    unittest.main()
