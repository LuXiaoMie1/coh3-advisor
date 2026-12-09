import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import build_i18n as B  # noqa: E402

EN = {"1": "Barracks", "2": "Tank Depot", "3": "Riflemen Squad", "4": "Riflemen Squad",
      "5": "Motor Pool", "6": "Untranslated Thing"}
ZH = {"1": "兵營", "2": "坦克庫", "3": "步槍兵小隊", "4": "步槍兵班", "5": "車輛調配場",
      "6": "Untranslated Thing"}
OVR = {"WSC": "武器支援中心", "Panzer Followup": "後續轉裝甲", "Platoon Command": "排指揮所"}


class TranslateTest(unittest.TestCase):
    def setUp(self):
        self.d = B.official_dict(EN, ZH)

    def test_official_exact_match(self):
        self.assertEqual(B.translate("Tank Depot", self.d, OVR), "坦克庫")

    def test_ambiguous_official_picks_most_common_then_first(self):
        # two ids share the English text; a tie keeps the lower id's translation
        self.assertEqual(B.translate("Riflemen Squad", self.d, OVR), "步槍兵小隊")

    def test_untranslated_official_row_is_not_used(self):
        self.assertIsNone(B.translate("Untranslated Thing", self.d, OVR))

    def test_override_wins_over_official(self):
        self.assertEqual(B.translate("Tank Depot", self.d, {"Tank Depot": "X"}), "X")

    def test_composite_name_is_tokenized_in_order(self):
        self.assertEqual(B.translate("Barracks Tank Depot", self.d, OVR), "兵營→坦克庫")
        self.assertEqual(B.translate("WSC Motor Pool", self.d, OVR), "武器支援中心→車輛調配場")

    def test_variant_separator_translates_each_part(self):
        self.assertEqual(B.translate("Platoon Command · Panzer Followup", self.d, OVR), "排指揮所・後續轉裝甲")

    def test_unknown_returns_none(self):
        self.assertIsNone(B.translate("Barracks Spaceship", self.d, OVR))

    def test_collect_strings_from_cohdb(self):
        cohdb = {"archetypes": [{"name": "A", "openers": [{"steps": [{"name": "S1"}]}],
                                 "followups": [{"steps": [{"name": "S2"}]}], "tech_paths": [{"path": ["T1"]}]}],
                 "index_variants": [{"name": "V", "variant": "v"}], "battlegroups": [{"name": "BG"}]}
        self.assertEqual(B.collect_strings(cohdb), {"A", "S1", "S2", "T1", "V", "v", "BG"})

    def test_collect_strings_from_replays_drops_action_prefixes(self):
        replays = {"replays": [{"map": "Twin Beaches", "players": [{
            "battlegroup": "Heavy Armor", "archetype": "Barracks",
            "units": [{"t": 1, "name": "Riflemen Squad"}],
            "structures": [{"t": 2, "name": "Construct Tank Depot"}],
            "upgrades": [{"t": 3, "name": "Not Shown"}, {"t": 3, "name": "Medical Bunker"},
                         {"t": 3, "name": "Construct Resource Cache"}],
            "bg_picks": [{"t": 4, "name": "Selects Radio Net"}, {"t": 5, "name": "Recon Loiter"}]},
            {"battlegroup": None}]}]}
        self.assertEqual(B.collect_replay_strings(replays), {
            "Twin Beaches", "Barracks", "Riflemen Squad", "Tank Depot", "Radio Net", "Medical Bunker", "Resource Cache",
            "Not Shown", "Recon Loiter"})

    def test_unlock_production_names_read_as_one_phrase(self):
        d = B.official_dict({"1": "Panther Heavy Tank", "2": "Unlock", "3": "Production"},
                            {"1": "豹式重型坦克", "2": "解鎖", "3": "生產"})
        self.assertEqual(B.translate("Unlock Panther Heavy Tank Production", d, {}), "解鎖豹式重型坦克生產")
        self.assertEqual(B.translate("Unlock Panther Heavy Tank", d, {}), "解鎖豹式重型坦克")
        self.assertIsNone(B.translate("Unlock Nothing Known Production", d, {}))

    def test_maps_cohdb_does_not_know_keep_their_name_without_the_unknown_wrapper(self):
        d = B.official_dict({"1": "Day 101"}, {"1": "一零一"})
        self.assertEqual(B.translate("UNKNOWN ((2) Ansaldo Genova)", d, {}), "Ansaldo Genova（cohdb 未收錄的地圖）")
        self.assertEqual(B.translate("UNKNOWN (San Marino Hills)", d, {}), "San Marino Hills（cohdb 未收錄的地圖）")
        self.assertEqual(B.translate("UNKNOWN (Day 101)", d, {}), "一零一")
        self.assertEqual(B.translate("UNKNOWN (c6ede32c4a1d4a4c818550c0a8915bc5:2)", d, {}), "cohdb 未收錄的地圖")

    def test_map_names_match_official_rows_that_carry_a_player_count_prefix(self):
        d = B.official_dict({"1": "(2) Villa Fiore", "2": "(4) Day 101", "3": "Day 101"},
                            {"1": "(2)費歐蕾別墅", "2": "（4）第101天", "3": "一零一"})
        self.assertEqual(B.translate("Villa Fiore", d, {}), "費歐蕾別墅")
        self.assertEqual(B.translate("Day 101", d, {}), "一零一")  # an exact row wins over a prefixed one

    def test_build_translates_replay_names_too(self):
        out = B.build({"archetypes": [], "index_variants": [], "battlegroups": []}, EN, ZH, OVR, "t",
                      replays={"replays": [{"map": "Nowhere", "players": [
                          {"structures": [{"t": 2, "name": "Construct Tank Depot"}]}]}]})
        self.assertEqual(out["names"], {"Tank Depot": "坦克庫"})
        self.assertEqual(out["missing"], ["Nowhere"])

    def test_build_reports_missing(self):
        out = B.build({"archetypes": [], "index_variants": [], "battlegroups": [{"name": "Barracks Spaceship"}, {"name": "Barracks"}]},
                      EN, ZH, OVR, "2026-12-01T00:00:00Z")
        self.assertEqual(out["names"], {"Barracks": "兵營"})
        self.assertEqual(out["missing"], ["Barracks Spaceship"])

    def test_build_merges_extra_keys(self):
        out = B.build({"archetypes": [], "index_variants": [], "battlegroups": []},
                      EN, ZH, OVR, "t", extra={"hill_400_8p": "400高地"})
        self.assertEqual(out["names"], {"hill_400_8p": "400高地"})


if __name__ == "__main__":
    unittest.main()
