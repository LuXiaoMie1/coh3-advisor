# CoH3 Advisor 資料來源調查

調查日期：2026-12-01（所有 curl 皆當天實打）。遊戲最新 patch：3.0.4（cohdb 下拉選單標 "3.0.4 (latest)"；coh3-data 最新 tag `v3.0.4-1`；coh3stats 頁尾仍寫 Game Patch 3.0.3）。
樣本檔在 `docs\samples\`（各 <=30 行）。標「查無」＝實際找過、沒有找到，不推測。

## 1. coh3stats.com 與 cohstats 組織

### 1.1 網站本身：沒有公開 API
- `https://coh3stats.com/api`、`/api/docs` 皆 404。`robots.txt` 對一般爬蟲 `Disallow: /api/`、`/steam/`、`/xboxlive/`、`/r/`、`/players/`（含各語系）、`/leaderboards?*start=`（https://coh3stats.com/robots.txt）。
- 站上統計頁 `https://coh3stats.com/stats/games`（Faction Winrates & Charts）：篩選為 patch／日期／ELO／1v1~4v4，但只有**陣營勝率，頁面文字無 battlegroup**；資料由 Firebase cloud function `getAnalysisStatsHttp` 提供（src/apis/coh3stats-api.ts 第 104 行，來源：https://github.com/cohstats/coh3-stats/blob/master/src/apis/coh3stats-api.ts），未文件化、不在 open-data 頁承諾範圍內，不建議依賴。
- 結論：**coh3stats 查無 battlegroup 勝率／選取率**（依模式或 ELO 區間皆查無）。地圖勝率：有（`pages/api/getLatestPatchMapStats.ts` 存在），但同為未文件化內部 API，且被 robots 的 `/api/` 涵蓋；本次未實打。

### 1.2 官方 Open Data（有文件、鼓勵使用）
頁面：https://coh3stats.com/other/open-data
- 每日排行榜 dump：`https://storage.coh3stats.com/leaderboards/{unixTs}/{unixTs}_{1v1|2v2|3v3|4v4}_{american|british|german|dak}.json`（每天 04:00 UTC 產生，2023-05-10 起）。實打 `.../1795910400/1795910400_1v1_american.json` → 200、796 KB。樣本：`samples\storage_leaderboard.sample.json`（已去除玩家名稱）。
- 每日對戰 dump：`https://storage.coh3stats.com/matches/matches-{unixTs}.json`（06:00 UTC 產生，2023-07-01 起）。實打 `matches-1795910400.json`（2026-11-29）→ 200、**142 MB**、21,914 場；matchtype_id 20~23 是自動配對 1v1~4v4（見 coh3-stats `src/coh3/coh3-raw-data.ts`），1~4 為排名賽。樣本：`samples\storage_matches.sample.json`。
- 欄位含 mapname、勝負（matchhistoryreportresults.resulttype）、race_id、oldrating／newrating、`counters`（字串化 JSON，如 gt 遊戲時間、bprod）。**battlegroup 選擇：未驗證**。`matchhistoryitems` 有 itemdefinition_id（例 452654）、itemlocation_id 只出現 2 與 6，但文件稱「已濾掉 cosmetic」，本次沒找到 itemdefinition_id 對 battlegroup 的對照，**不可據此宣稱有 battlegroup 資料**。
- 條款：頁面只寫「If you plan to utilize the data, kindly acknowledge the data source」，無正式 license 文字；頁尾「COH Images and other assets are owned by Relic Entertainment」。

### 1.3 GitHub 組織 cohstats（https://github.com/cohstats）
| repo | 授權 | 最近 push | 用途 |
|---|---|---|---|
| coh3-data | **MIT**（Copyright 2023 COH Stats） | 2026-11-26 | 遊戲資料 JSON |
| coh3-stats（網站） | GPL-3.0 | 2026-11-30 | 網站原始碼（複製程式碼會傳染 GPL） |
| coh3-image-extractor | MIT | 2025-11-28 | 圖示抽取腳本 |
| coh3-stats-desktop-app | GPL-3.0 | 2026-12-01 | 桌面 app |
| coh3-cdn、coh3-mod-tools | 無／MIT | | |

### 1.4 coh3-data 內容（default branch 為 `master`；tag `v3.0.4-1`）
下載位址（README 指定）：`https://data.coh3stats.com/cohstats/coh3-data/${tag}/data/${file}`；也可用 raw.githubusercontent。實打 `v3.0.4-1/data/battlegroup.json` → 200、143 KB。
`data/` 檔案（大小）：battlegroup.json 144KB、abilities 69MB、ebps 100MB（單位／建築）、sbps 65MB（squad）、upgrade 38MB、weapon 41MB、veterancy 1.6MB、formations、fs-perks、fs-technologies、mp-maps 1.9MB、ingame-tips、locstring.json（英文）、`locales/*-locstring.json`；另有 `data/chunked/{abilities,battlegroup,ebps,sbps,upgrade,...}` 分塊版（較小，適合 Action 只抓需要的）。
- 結構：`battlegroup.json` → `races.{afrika_korps|american|british|german}.{bg_key}` = `{pbgid, techtree_bag{branches[].branch.upgrades[].upgrade.instance_reference, name{locstring.value=ID}, ...}}`。**名稱是 locstring ID，不是文字**，要查 locstring。樣本：`samples\coh3-data_battlegroup.sample.json`。
- 圖示：coh3-data 本身不含圖片 PNG（檔案清單只有 json／xml）；圖示需 coh3-image-extractor 從遊戲檔抽取，或使用 coh3stats 的資產。**圖片版權屬 Relic／SEGA**，MIT 只涵蓋 repo 內容。（「coh3-data 無圖示」依檔案樹判斷，未逐檔確認。）
- 資料來自遊戲檔，遊戲內容本身著作權屬 SEGA／Relic；MIT 授權不改變這點。

## 2. cohdb.com
- 全站為 server-side 渲染 HTML（Rails／Turbo），**未找到 JSON 端點**：`/battlegroups.json` 回 406 text/html；`/api` 404 且 robots `Disallow: /api`。
- robots.txt（https://cohdb.com/robots.txt）：`Allow: /`，但 Disallow `/admin /api /dashboard /oauth /users /sign_in`，並**禁止所有帶 `sort= page= map= mode= faction= patch= rating= rating_range= matchup= variant= ...` 查詢參數的網址**（註解說明是為了防組合爆炸）。含意：**只有無參數的 canonical 頁面允許抓取**。
- 使用條款／隱私頁：`/terms`、`/privacy` 皆 404，頁面也未找到條款連結 → **查無使用條款**（不等於可自由使用）。
- 網址格式：
  - Battlegroup 表：`/battlegroups`（預設最新 patch，頁面含 Record／Win%／Adjusted／Selections，分 USF／British／Wehrmacht／DAK，含 "No Battlegroup" 列）。篩選網址 `?patch=<id>&mode=ones|twos|threes|fours&rating_range=bal:all|avg:under_1000|avg:1000_1200|...|avg:1800_plus&map=<map_id>` 存在，但**全被 robots 禁止**。ggGerrit15 的 import_cohdb.py 正是請求這些篩選頁，且程式註解提到 Cloudflare 挑戰（我未驗證）。
  - Build order：索引 `/build_orders`；個別頁 `/build_orders/{faction_slug}/{archetype}`，slug 例：`americans/barracks_motor_pool`、`germans/panzergrenadier_kompanie`、`afrika_korps/mechanized`、`british_africa/platoon_command`（共約 25 個 archetype，`?variant=` 變體頁被 robots 禁）。
  - 單頁內容（實測 barracks_motor_pool）：總場數 19,987、勝率 53.8%、1v1~4v4 各勝率與場數、各 ELO 區間勝率與場數、Most Common 開局序列與 Variant 1~3 場數、Common Followups、Tech Paths。樣本：`samples\cohdb_battlegroups.sample.txt`、`samples\cohdb_build_order.sample.txt`。
- 實測 `/battlegroups`、`/build_orders`、單一 build order 頁皆 200（UA 為自訂字串，當下無 Cloudflare 挑戰）。
- 參考 repo ggGerrit15/coh3-build-advisor：未找到 LICENSE（API 回 404），故其程式碼不可複製（你本就不打算複製）；本調查只借用網址格式事實。

## 3. Relic 官方 community API
- 仍可用。`https://coh3-api.reliclink.com/community/leaderboard/getAvailableLeaderboards?title=coh3` → 200 JSON（14 KB，含 leaderboards、matchTypes、races、factions、leaderboardRegions）。樣本：`samples\relic_getAvailableLeaderboards.sample.json`。
- `getRecentMatchHistoryByProfileId?title=coh3&profile_id=155147` → 200，回 `matchHistoryStats`（含 mapname、matchtype_id、options 等）。
- `getLeaderboard2` 我用 `leaderboard_id=2130256&start=1&count=2&sortBy=1` 回空陣列（參數可能不對；規格見下），**未驗證成功回傳排行榜**。
- 其他端點：`getPersonalStat`。非官方規格（COH3 Stats 整理）：https://github.com/cohstats/coh3-stats/blob/master/public/relic-api-spec.yaml ；內容寫「建議 5 req/s，濫用可能被 Relic 封鎖」「非官方文件」。無 Relic 官方開放條款（查無）。
- 注意：Relic API 不含 battlegroup 勝率，且玩家資料含個資（暱稱）。

## 4. 繁體中文名稱
- **有**。coh3-data `data/locales/zh-hant-locstring.json`（2.9 MB，約 41,948 筆，id→字串），另有 zh-hans、ja、ko 等 14 語系（官方 GitHub workflow 從遊戲 .sga 抽取 zh-hant；來源 README）。實打 `https://data.coh3stats.com/cohstats/coh3-data/v3.0.4-1/data/locales/zh-hant-locstring.json` → 200。
- 檔案為 UTF-8（Windows 主控台顯示會亂碼，請以 utf-8 讀）。
- 驗證：battlegroup.json 的 `techtree_bag.name.locstring.value` 可直接查到 zh-hant，28 個 battlegroup 全對得上，例：
  - german/mechanized → 機械化戰鬥群；american/airborne → 空中戰鬥群；british/british_armored → 重型裝甲戰鬥群；afrika_korps/kriegsmarine → 戰爭海軍戰鬥群；
  - 分支名 11245088 "Support and Airpower" → 支援與空中力量。
  完整 28 筆：`samples\battlegroup_names_zh-hant.sample.txt`。
- 陣營名：locstring 有 "Wehrmacht"→國防軍、"US Forces"→美國軍隊、"British Forces"→英國軍隊（部分 id 的 zh-hant 欄位仍是英文，如 11248297）。DAK 的中文名未專門查，**未驗證**。
- 單位名稱：sbps/ebps 內同樣是 locstring ID，可用同法查；本次未逐單位驗證。
- 注意：cohdb 顯示的 battlegroup 名稱是英文；需以英文名（locstring en）對 coh3-data 做名稱映射，例如 cohdb "Heavy Weapons" = coh3-data american/special_weapons（en "Heavy Weapons"）；"Italian Infantry"、"Armored Support" 等在兩邊一致。cohdb 的 "Battlefield Espionage Battlegroup" 對 afrika_korps/subterfuge 同名。（對照靠名稱比對，需寫映射測試。）

## 建議

**MVP 統計層（battlegroup 勝率／選取率）**：目前唯一找到的是 cohdb `/battlegroups` 的 HTML。但 robots 只允許無參數的預設頁（最新 patch、全模式、balanced 全區間），**模式／ELO／地圖分層全被禁止**。建議 MVP 只抓這個預設頁（每日 1 次、低頻、清楚 UA、標註來源與連結），並在前端標示「資料來源：cohdb，patch X」。若要 1v1~4v4／ELO 分層，需先向 cohdb 作者取得書面許可。coh3stats 沒有 battlegroup 統計可用。
替代路線（較重）：自己從 `storage.coh3stats.com/matches` 算陣營／地圖勝率（每日 142 MB，Action 可跑但吃流量）；battlegroup 選擇是否在 dump 中**未驗證**，不能保證做得出來。

**Build order 資料**：cohdb `/build_orders/{faction}/{archetype}` 無參數頁（同樣只能抓預設頁，variant 被禁）。同樣建議低頻、標註來源。若不想依賴 cohdb，唯一替代是自己從 Relic 的對戰歷史／replay 解析，成本高，本次未評估。

**名稱／單位／battlegroup 科技樹／中文**：用 coh3-data（MIT），以 tag 鎖版本（`v3.0.4-1`）。優先用 `data/chunked/*` 與 `locales/zh-hant-locstring.json`，在匯入器內只抽出需要的欄位再輸出小 JSON，避免把數十 MB 檔案放進 Pages。

**授權／條款風險**
1. cohdb：無使用條款頁（查無），robots 禁止篩選參數頁；統計為其彙整成果，再散布可能有資料庫權利爭議。ggGerrit15 的 importer 請求被 robots 禁止的 URL，不要沿用。
2. HTML 結構無版本保證，改版即壞；匯入器要 fail-closed（結構不符就不輸出），並保留上次成功的 JSON。
3. 遊戲名稱、圖示、單位資料著作權／商標屬 Relic／SEGA；coh3-data 的 MIT 只涵蓋整理過的 repo，圖示用途請限於粉絲站並標「非官方」。coh3stats 頁尾亦聲明此點。
4. coh3stats open-data 要求「kindly acknowledge the data source」；GPL-3.0 的 coh3-stats 網站程式碼不要複製進專案。
5. Relic API：非官方文件、建議 <=5 req/s、可能被封；不建議納入 MVP（與 battlegroup 統計無關，且含玩家個資）。
6. GitHub Action 對 cohdb 抓取前請先用 `urllib.robotparser` 檢查 robots，並對 cohdb 設 >=數秒間隔、UA 帶聯絡方式。
