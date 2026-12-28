# 資料格式契約（前端與匯入器共用）

所有產出放 `site/data/`，UTF-8 JSON，前端以 `fetch()` 讀取。任何匯入器失敗時**不可覆寫**既有檔案（fail-closed），並以非零 exit code 結束。

## 共用鍵

- 陣營鍵 `faction`：`usf` | `british` | `wehrmacht` | `dak`
  - cohdb slug 對照：`americans`→usf、`british_africa`→british、`germans`→wehrmacht、`afrika_korps`→dak
  - coh3-data race 對照：`american`→usf、`british`/`british_africa`→british、`german`→wehrmacht、`afrika_korps`→dak
  - Relic race_id（coh3stats dump）：由匯入器自 coh3-stats 原始碼或資料確認，**不可猜**
- 模式鍵 `mode`：`all` | `1v1` | `2v2` | `3v3` | `4v4`
- ELO 區間鍵 `band`：`lt1000` | `1000-1200` | `1200-1400` | `1400-1600` | `1600-1800` | `1800+`
- 勝負統計物件 `Rec`：`{"wins": int, "losses": int, "games": int, "winrate": float(0–1)}`；無資料用 `null`

## 每個檔案都有的 meta

```json
"meta": {"source": "cohdb.com", "source_urls": ["..."], "retrieved_at": "ISO8601 UTC", "patch": "3.0.4", "importer_version": "1"}
```

## 1. `site/data/cohdb.json`（scripts/import_cohdb.py）

```json
{
  "meta": {...},
  "archetypes": [
    {"faction": "usf", "slug": "americans/barracks_motor_pool", "name": "Barracks Motor Pool",
     "url": "https://cohdb.com/build_orders/americans/barracks_motor_pool",
     "modes": {"all": Rec, "1v1": Rec, "2v2": Rec, "3v3": Rec, "4v4": Rec},
     "bands": {"all": {"lt1000": {"winrate": 0.549, "games": 6685} | null, "...": ...}, "1v1": {...}, ...},
     "openers": [{"label": "Most Common" | "Variant 1", "games": 9949, "steps": [Step]}],
     "followups": [{"games": 14, "steps": [Step]}],
     "tech_paths": [{"path": ["Barracks", "Motor Pool", "Tank Depot"], "games": 11271, "share": 0.561}]}
  ],
  "index_variants": [
    {"faction": "british", "parent_slug": "british_africa/platoon_command", "variant": "Humber",
     "name": "Platoon Command · Humber", "wins": 5125, "losses": 4885, "games": 10010}
  ],
  "battlegroups": [
    {"faction": "usf", "name": "Airborne Battlegroup", "wins": 4902, "losses": 4230, "games": 9132,
     "winrate": 0.537, "adjusted": 4.82, "selections": 9132}
  ]
}
```

`Step` = `{"name": "Riflemen Squad", "icon": "american/infantry/riflemen_us"}`（icon 為 cohdb 圖片路徑去掉 `/assets/races/` 與雜湊尾碼；前端不直接連 cohdb 圖片）。圖檔由 `scripts/fetch_icons.py` 下載成 `site/img/<icon>.webp`，前端讀本站這份；檔案不存在時只顯示文字。

`index_variants` 來自 `/build_orders` 索引頁（索引頁的連結帶 `?variant=`，**只讀索引頁上的數字，不請求 variant 頁**）。換新 patch 的頭幾天索引頁會是「No build order data available for this patch.」：這時 `index_variants` 是空陣列，開局清單沿用上一次輸出檔裡的 slug、直接抓各開局頁（開局頁已有新 patch 的資料）。

## 2. `site/data/gamedata.json`（scripts/import_gamedata.py，來源 cohstats/coh3-data，MIT）

```json
{
  "meta": {..., "source": "github.com/cohstats/coh3-data", "license": "MIT", "tag": "v3.0.4-1"},
  "factions": {"usf": {"name_en": "US Forces", "name_zh": "..."}, ...},
  "battlegroups": [
    {"faction": "usf", "id": "airborne", "name_en": "Airborne Battlegroup", "name_zh": "...",
     "cohdb_name": "Airborne Battlegroup" | null,
     "branches": [{"name_en": "...", "name_zh": "...",
                   "upgrades": [{"id": "...", "name_en": "...", "name_zh": "...", "cp": 1 | null}]}]}
  ],
  "maps": {"faymonville": {"name_en": "...", "name_zh": "..." | null, "players": 2 | null}}
}
```

`cohdb_name` 用於與 cohdb.json 的 battlegroups[].name 對應；對不上的列在匯入器輸出的警告中，不要硬配。

## 3. `site/data/matchstats.json`（scripts/import_matchstats.py，來源 storage.coh3stats.com 每日對戰 dump）

只算自動配對（matchtype_id 20–23 → 1v1–4v4）。玩家的 band 依該玩家 `oldrating`。預設取最近 7 天。

```json
{
  "meta": {..., "source": "coh3stats.com open data", "days": ["2026-11-24", ...], "matches": 123456},
  "factions": {"1v1": {"all": {"usf": Rec, ...}, "lt1000": {...}, ...}, "2v2": ..., "all": ...},
  "matchups_1v1": {"all": {"usf": {"wehrmacht": Rec, "dak": Rec}, ...}, "lt1000": {...}, ...},
  "maps": {"1v1": {"faymonville": {"usf": Rec, ...}, ...}, ...}
}
```

（Rec 以「玩家-場」為單位；matchups 以 1v1 的我方陣營對敵方陣營計。）

## 4. `site/data/replays.json`（scripts/sample_replays.py，來源 cohdb.com 對局頁；手動執行）

高名次玩家近期對局的「抽樣」，不是全站統計。沒有共用的 `meta`，頂層是：

```json
{
  "generated_at": "2026-12-02T08:00:00Z", "source": "https://cohdb.com",
  "leaderboard": [{"rank": 1, "player_id": 871, "name": "Rei", "elo": 2172}],
  "icons": {"usf": {"Riflemen Squad": "american/infantry/riflemen_us", "Construct Barracks": "...", "Selects Radio Net": "assets/common/battlegroups/..."}},
  "replays": [{
    "replay_id": 7168847, "url": "https://cohdb.com/replays/7168847", "match_id": 93599833,
    "mode": "1v1", "map": "Pachino Stalemate", "duration": "26:03", "date": "2026-12-02", "patch": "v3.0.4",
    "victor": "axis",
    "players": [{"player_id": 229969, "name": "...", "faction": "british", "elo": 1042, "battlegroup": "Heavy Armor",
                 "archetype": "Company Command",
                 "units": [Event], "structures": [Event], "upgrades": [Event], "bg_picks": [Event]}]
  }]
}
```

`Event` = `{"t": 31, "name": "Dingo Light Scout Car"}`（t 為遊戲內秒數；建築名帶 `Construct `，選戰鬥群與能力帶 `Selects `，沒有前綴的 bg_picks 是施放能力）。
`victor` 為 `allies`／`axis`／`null`；`archetype`、`battlegroup`、`elo` 可能是 `null`。
`icons[陣營][事件原名]` 是圖示鍵，規則同 `Step.icon`，圖檔在 `site/img/<鍵>.webp`；只收單位、建築與 `Selects ` 事件。

## 5. `site/data/squad.json`（scripts/fetch_squad.py，來源 Relic 社群 API；選用，沒有這個檔就不顯示「戰友對照」分頁）

幾位固定隊友的對戰紀錄。API 只回近期對局（每種模式約 30 場），每次執行以對局 id 併進舊檔累積。

```json
{
  "meta": {"source": "coh3-api.reliclink.com", "retrieved_at": "2026-12-12T17:55:00Z", "importer_version": "1"},
  "players": [{"id": 276669, "name": "LuXiaoMie"}],
  "matches": [{
    "id": 94597879, "start": 1797096867, "duration": 921, "kind": "pvp", "size": 4, "map": "oliveto_citra_8p",
    "players": [{"id": 63495, "team": 1, "faction": "wehrmacht", "win": false, "dmg": 2864, "kills": 40, "deaths": 62,
                 "sqkill": 2, "sqlost": 4, "vkill": 0, "vlost": 0, "pcap": 4, "plost": 2, "cmds": 593}]
  }]
}
```

`matches` 新的在前；`start` 是 Unix 秒、`duration` 是遊戲內秒數（counters 的 `gt`）。`kind`：`pvp`（matchtype_id 1–4、20–23）、`ai`（其他 AUTOMATCH，合作打電腦，只有一隊回報）、`custom`。`size` 是人數最多那一隊的人數。
`players` 含該場所有玩家；不在名單內的人 `id` 是 `null`（只留數字算全隊合計，不存名字）。`win` 為 `true`／`false`／`null`。
計數欄位對應 API 的 counters：`dmg`=dmgdone、`kills`=ekills、`deaths`=edeaths、`sqkill`、`sqlost`、`vkill`、`vlost`、`pcap`、`plost`、`cmds`=totalcmds；2026-12-15 起多存 `vprod`（造的載具）、`sqprod`（造的小隊）、`bprod`（蓋的建築）、`abil`（技能次數）、`cabil`（指揮官技能次數）、`rein`=erein（補員人數），更早累積的對局沒有這六個欄位。

## 6. `site/data/squad_units.json`（scripts/fetch_squad_units.py，來源 cohdb.com 上傳的 replay；選用，沒有這個檔只是「戰友對照」少幾列與幾個稱號）

戰友在各場對局實際出的單位，用對局 id 與 `squad.json` 對接（cohdb 的玩家 id 就是 Relic profile id，Match 編號就是 Relic 對局 id）。cohdb 只有被上傳的對局，玩家頁只列最近 20 場；每次執行只抓沒看過的 replay 並累積。

```json
{"meta": {"source": "cohdb.com", "retrieved_at": "2026-12-14T17:50:00Z", "importer_version": "1"},
 "seen": [7990712],
 "matches": {"94780146": {"replay_id": 7990712, "players": {
   "276669": {"units": {"Grenadier Squad": 3, "Panzer IV Medium Tank": 1}, "uses": {"Stuka Loiter": 5},
              "emp": ["Flak 36 Anti-tank Gun Emplacement", "Flak 38 Anti-Air Emplacement"], "bg": "Luftwaffe"}}}}}
```

`seen` 是處理過的 replay id（不再抓）。`players` 只有名單內的人。`units` 是單位名稱→次數，含戰鬥群呼叫進場的單位；`uses` 是戰鬥群技能使用次數（不含「Selects …」的解鎖）；`emp` 是該場點了哪些炮位、碉堡類的戰鬥群項目（蓋了幾座沒有紀錄）；`bg` 是選的戰鬥群（名稱同 `replays.json` 的 `battlegroup`），整場沒選是 `null`，查不到這場時沒有這個欄位。
有 `emp` 的對局，`squad.json` 的 `vlost` 會混進被拆的炮位（2026-12-15 對照 31 場得出：損失載具多於出場載具的幾乎都是這種場次），前端算「載具損失／出場」時不計這些場次。火炮與載具的名稱分類在 `site/js/advisor.js` 的 `ARTY_RE`、`VEHICLE_RE`。
