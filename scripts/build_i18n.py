"""產生 site/data/i18n.json：把 cohdb.json 裡的英文名稱對照成繁體中文。

對照順序：
  1. site/data/i18n-overrides.json（本站手寫，依遊戲官方譯名組合）
  2. 遊戲官方 zh-hant locstring（cohstats/coh3-data），英文完全相同者取最常見譯名
  3. 變體名稱 "A · B"：各段分別翻譯，以「・」連接
  4. 組合名稱 "Barracks Tank Depot"：依序最長比對成已知詞，以「→」連接
都對不上的留在 missing，前端顯示英文原文。

用法：python scripts/build_i18n.py [--cohdb site/data/cohdb.json] [--output site/data/i18n.json]
"""
import argparse
import collections
import datetime
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from import_gamedata import SOURCE_FILES, Source  # noqa: E402

SEP = re.compile(r"\s+[·•–—]\s+")
MAX_WORDS = 6


def official_dict(loc_en, loc_zh):
    """英文（小寫）→ 繁中。同一英文對到多個譯名時取出現最多者；同數取 id 最小者。"""
    rev = collections.defaultdict(collections.Counter)
    for k in sorted(loc_en, key=lambda x: int(x) if str(x).isdigit() else 10**12):
        en, zh = loc_en[k], loc_zh.get(k)
        if isinstance(en, str) and isinstance(zh, str) and en.strip() and zh.strip() and zh != en:
            rev[en.strip().lower()][zh.strip()] += 1
    return {k: c.most_common(1)[0][0] for k, c in rev.items()}


def _lookup(text, official, overrides):
    if text in overrides:
        return overrides[text]
    low = {k.lower(): v for k, v in overrides.items()}
    return low.get(text.lower()) or official.get(text.lower())


def _tokenize(text, official, overrides):
    words = text.split()
    out, i = [], 0
    while i < len(words):
        for n in range(min(MAX_WORDS, len(words) - i), 0, -1):
            zh = _lookup(" ".join(words[i:i + n]), official, overrides)
            if zh:
                out.append(zh)
                i += n
                break
        else:
            return None
    return out


def translate(text, official, overrides):
    text = text.strip()
    zh = _lookup(text, official, overrides)
    if zh:
        return zh
    parts = SEP.split(text)
    if len(parts) > 1:
        zs = [translate(p, official, overrides) for p in parts]
        return "・".join(zs) if all(zs) else None
    toks = _tokenize(text, official, overrides)
    if toks and len(toks) > 1:
        return "→".join(toks)
    return None


def collect_strings(cohdb):
    s = set()
    for a in cohdb.get("archetypes", []):
        s.add(a["name"])
        for o in a.get("openers", []) + a.get("followups", []):
            s.update(step["name"] for step in o.get("steps", []))
        for t in a.get("tech_paths", []):
            s.update(t["path"])
    for v in cohdb.get("index_variants", []):
        s.update([v["name"], v["variant"]])
    for b in cohdb.get("battlegroups", []):
        s.add(b["name"])
    return s


def build(cohdb, loc_en, loc_zh, overrides, retrieved_at, extra=None):
    official = official_dict(loc_en, loc_zh)
    names, missing = dict(extra or {}), []
    for s in sorted(collect_strings(cohdb)):
        zh = translate(s, official, overrides)
        if zh:
            names[s] = zh
        else:
            missing.append(s)
    return {"meta": {"source": "cohstats/coh3-data zh-hant locstring + 本站 i18n-overrides.json",
                     "retrieved_at": retrieved_at, "importer_version": "1"},
            "names": names, "missing": missing}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--cohdb", default="site/data/cohdb.json")
    ap.add_argument("--overrides", default="site/data/i18n-overrides.json")
    ap.add_argument("--output", default="site/data/i18n.json")
    ap.add_argument("--tag", default=None, help="coh3-data tag；預設讀 gamedata.json 的 meta.tag")
    ap.add_argument("--cache-dir", default=".cache")
    a = ap.parse_args(argv)
    try:
        cohdb = json.loads(Path(a.cohdb).read_text(encoding="utf-8"))
        ovr_file = json.loads(Path(a.overrides).read_text(encoding="utf-8"))
        overrides, extra = ovr_file["names"], ovr_file.get("extra", {})
        tag = a.tag or json.loads(Path("site/data/gamedata.json").read_text(encoding="utf-8"))["meta"]["tag"]
        src = Source(tag, a.cache_dir)
        en = src.get_json("locstring.json", SOURCE_FILES["en"])
        zh = src.get_json("zh-hant-locstring.json", SOURCE_FILES["zh"])
    except Exception as e:  # fail-closed：不覆寫既有輸出
        print(f"build_i18n failed: {e}", file=sys.stderr)
        return 1
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out = build(cohdb, en, zh, overrides, now, extra)
    tmp = a.output + ".tmp"
    Path(tmp).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, a.output)
    print(f"translated {len(out['names'])}, missing {len(out['missing'])}: {out['missing']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
