# CoH3 戰術參謀

非官方 Company of Heroes 3 開局（build order）與戰鬥群組分析網站：依陣營、模式（1v1–4v4）、ELO 區間、敵方陣營與地圖給出推薦，並列出統計依據與信心等級。

## 結構

- `site/`：靜態網站（GitHub Pages 直接部署此目錄，無 build 步驟）
  - `js/advisor.js`：推薦引擎（純函式，有測試）
  - `js/app.js`：介面
  - `data/*.json`：匯入器產出的資料，與手工維護的 `curated.json`
- `scripts/`：資料匯入器（Python 3.12 標準函式庫，fail-closed）
- `tests/`：Python unittest 與 Node 測試
- `docs/schema.md`：資料格式契約；`docs/data-sources.md`：來源與條款調查

## 本機執行

```bash
python -m unittest discover -s tests -v
npm test
python scripts/import_cohdb.py --output site/data/cohdb.json
python scripts/import_matchstats.py --output site/data/matchstats.json --days 7
python scripts/import_gamedata.py --output site/data/gamedata.json
python scripts/fetch_icons.py        # 補抓 cohdb.json 用到、site/img/ 還沒有的步驟圖示（手動執行，不在每日排程內）
python scripts/sample_replays.py     # 抽樣高名次玩家近期對局到 site/data/replays.json（手動執行；會累積、已存的不重抓，首次約 1,000 個請求；同時把步驟圖示存進 site/img/。跑完再跑 build_i18n.py 補中文名）
python scripts/fetch_squad.py --profiles 276669,251957,63495,1324233 --output site/data/squad.json   # 「戰友對照」分頁的資料：幾位隊友的近期對戰紀錄（Relic 社群 API，一次一個請求，會累積）
python scripts/fetch_squad_units.py --profiles 276669,251957,63495,1324233 --output site/data/squad_units.json   # 戰友的出場單位（cohdb 上傳的 replay，每人最近 20 場，只抓沒看過的，會累積）：火炮、含呼叫進場的載具
python -m http.server -d site 8000   # 開 http://localhost:8000
```

## 資料來源與禮節

- [cohdb.com](https://cohdb.com)：只請求 robots.txt 允許的無參數頁面，每頁間隔 ≥3 秒，每日一次。
- [coh3stats.com Open Data](https://coh3stats.com/other/open-data)：每日對戰 dump，依其要求標註來源。
- [cohstats/coh3-data](https://github.com/cohstats/coh3-data)（MIT）：戰鬥群組、科技樹、繁中名稱。

遊戲名稱與素材版權屬 Relic Entertainment／SEGA。本站與上述網站及原開發商無關。

## 手工註記（curated.json）

- `archetypes[cohdb slug]`：`note_zh`（必填）、`bias`（-2～+2）、`bgs`（cohdb 戰鬥群組英文名）、`vs`（{敵方陣營: 註記}）
- `creators[]`：`title`、`creator`、`faction`、`mode`、`patch`、`steps`、`summary_zh`、`source_url`（必填）、`cohdb_slug`
