import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import fetch_icons  # noqa: E402

FIXTURE = ROOT / "tests" / "fixtures" / "build_orders_americans_barracks_motor_pool.html"


class IconUrlsTest(unittest.TestCase):
    def test_maps_icon_key_to_full_hashed_asset_url(self):
        urls = fetch_icons.icon_urls(FIXTURE.read_text(encoding="utf-8"))
        self.assertEqual(
            urls["american/infantry/riflemen_us"],
            "https://cohdb.com/assets/races/american/infantry/riflemen_us-"
            "a6126faec074ff384bd4cf6c3f4d2735ec00e3b4d8b616fcc1780cd28c51a879.webp",
        )

    def test_legacy_assets_keep_their_prefixed_key(self):
        html = '<img alt="" src="/assets/legacy/upgrades/icon_upgrade_x-0123456789abcdef0123.webp" />'
        self.assertEqual(fetch_icons.icon_urls(html), {
            "assets/legacy/upgrades/icon_upgrade_x":
                "https://cohdb.com/assets/legacy/upgrades/icon_upgrade_x-0123456789abcdef0123.webp",
        })

    def test_ignores_images_outside_races_assets(self):
        html = '<img src="/assets/favicon-abc.ico"><img src="/assets/common/factions/x-0123456789abcdef0123.webp">'
        self.assertEqual(fetch_icons.icon_urls(html), {})

    def test_rejects_keys_that_could_escape_the_output_directory(self):
        html = '<img src="/assets/races/../../evil-0123456789abcdef0123.webp">'
        self.assertEqual(fetch_icons.icon_urls(html), {})

    def test_keeps_icon_names_with_hyphens(self):
        html = '<img src="/assets/races/american/abilities/155mm_off-map-0123456789abcdef0123.webp">'
        self.assertEqual(fetch_icons.icon_urls(html), {
            "american/abilities/155mm_off-map":
                "https://cohdb.com/assets/races/american/abilities/155mm_off-map-0123456789abcdef0123.webp",
        })

    def test_is_webp_checks_the_file_signature(self):
        self.assertTrue(fetch_icons.is_webp(b"RIFF\x10\x00\x00\x00WEBPVP8 "))
        self.assertFalse(fetch_icons.is_webp(b"<!DOCTYPE html>"))


if __name__ == "__main__":
    unittest.main()
