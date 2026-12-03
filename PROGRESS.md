# CoH3 Build Advisor（自製版）— PROGRESS

目標：做一個與 https://gggerrit15.github.io/coh3-build-advisor/ 同類型的 CoH3 build／battlegroup 分析網站。
使用者決定（2026-12-01）：同樣做 CoH3、完整功能、部署 GitHub Pages。

約束：原站 repo 無 license → 不複製其程式碼、手工資料、圖示；只參考功能構想。實況主 build 只附出處連結＋摘要。

## 原站功能清單（對照用）
- 分頁：Smart Build Advisor / Match Mode / Creator Builds / Battlegroup Rankings / Sources & Method
- 篩選：陣營（4）、模式 1v1–4v4、ELO 區間（All/<1000/1000-1200/…/1800+）、Battlegroup、Creator
- 推薦層（手工 build、對戰規則、BG 樹）為主；統計層（CoHDB 勝率／樣本）為佐證、小權重
- 樣本 <30 不加分、30–99 標弱證據、ELO 區間缺漏標 partial 不計分
- 科技／生產合法性檢查、build 分支、信心等級、地圖脈絡
- GitHub Action 定期匯入資料並開 PR

## 進度
- ✓ 偵察原站（README、檔案結構）
- ✓ 資料來源研究（docs/data-sources.md）；格式契約 docs/schema.md
  - 已驗證：coh3stats 對戰 dump 無 battlegroup 欄位；cohdb 預設 archetype 頁內含模式×ELO 分層（合規）；BG 只有全模式統計
- ✓ import_matchstats.py（9 測試綠；樣本 2026-11-29 實跑 13,955 場）。線上下載路徑未實測
- ✓ import_cohdb.py（21 測試；線上實跑 15 archetype／14 variant／32 BG）、import_gamedata.py（16 測試；28 BG 全對上 cohdb）
- ✓ 推薦引擎 site/js/advisor.js（node 測試 8 綠，紅→綠）
- ✓ 前端六分頁，Edge 無頭截圖實看 advisor/match/bg 正常（2026-12-01）
- ✓ 部署：repo LuXiaoMie1/coh3-advisor（公開）、Pages https://luxiaomie1.github.io/coh3-advisor/
  - 首次 workflow run 46662987331 成功：三個匯入器全過，matchstats 7 天 81,720 場；線上截圖確認
  - push 走 Git Credential Manager（gh token 無 workflow scope）
- ✓ 全繁中化（2026-12-01）：scripts/build_i18n.py（官方 zh-hant locstring 自動對照＋site/data/i18n-overrides.json），185 條、0 遺漏；前端顯示繁中、滑鼠移上去看原文；Action 每日重建
  - 已查證：cohdb 基本類型勝率偏低（如 DAK 火力支援 38.3%）是原始數字（變體另計），非解析錯誤；畫面加註說明
- ✓ 只收 3.0 之後資料（2026-12-01，使用者要求）：3.0.0 上線日 2026-11-05（來源 coh3stats config.ts statsPatchSelector）；import_matchstats 逐場濾 startgametime、meta.since；import_cohdb 版本 <3 即 fail；方法頁加註
- → 戰鬥群專屬單位標示（2026-12-02，分支 `feature/bg-unit-tags`，未 commit、未推）
  - 起因：開局與戰鬥群各自排名、沒有連動；美軍首選開局的示範步驟用到特種作戰的 M29，結論卻並列義大利游擊隊
  - 做法：`advisor.js` 加 `bgUnitIndex`／`requiredBattlegroups`（node 測試 12 綠，先紅後綠）；步驟上標戰鬥群小標籤、卡片加「要照這串步驟得帶 X」、推薦結論改成跟著首選開局的步驟走，戰鬥群排名另列並註明與開局無關
  - 比對規則：步驟英文名與 gamedata 戰鬥群升級「同陣營、完全同名」才標。目前全部步驟 92 種名稱中對到 11 種
  - 已知限制：名稱寫法不同會漏標（沒標不保證是基本單位）；gamedata 有 10 個升級 `name_en` 為 null（多為生產解鎖類）對不到
  - 本機實看：美軍、國防軍 1v1 兩個畫面正常，console 無錯誤。英軍、非洲軍團與其他頁籤未實看
- → 步驟圖示（2026-12-02，同分支，未 commit）：使用者決定圖檔直接放 repo、來源走 cohdb（robots 允許 `/assets`；coh3stats 圖床 robots 是 `Disallow: /` 所以不用）
  - `scripts/fetch_icons.py`：讀 cohdb.json 用到的 icon → 從開局頁找帶雜湊的圖網址 → 存 `site/img/<icon>.webp`；每次請求間隔 3 秒、已存在就跳過、驗 WebP 檔頭。手動執行，不在每日排程內（之後出現新單位要再跑一次，沒圖時前端只顯示文字）
  - 已下載 88／88 張，共 852 KB；有一張在 `/assets/legacy/` 底下（第一次漏抓，補測試後修正）
  - 本機實看美軍、非洲軍團、英軍 1v1 圖示正常
- 卡片場數標示（2026-12-02）：信心旁加「依 N 場」；步驟順序的場數（`openers[].games`）統計範圍**不明**：不是 1v1（非洲軍團機械化 1v1 只有 287 場、該步驟順序 2,632 場），也不是類型全模式的子集（國防軍德國空軍連步驟順序 4,063 場 > 類型全模式 3,450 場）。畫面只標「cohdb 開局頁列 N 場，不能與分數的場數比較」。□ 待查 cohdb 開局頁 Build Order 區塊的場數到底算什麼
- 模式分層盤點（2026-12-02，使用者要求 1v1～4v4 各自分開）：
  - 已分模式：開局類型的勝率／分數／信心（模式＋ELO）、陣營勝率、1v1 對陣、地圖勝率
  - 仍混全模式、目前無合規來源：①戰鬥群排名（cohdb 分模式頁帶查詢參數，被 robots 禁）②步驟順序／變體／常見後續／科技路線（cohdb 開局頁整頁只有一份，不隨模式頁籤變）
  - 已查證：coh3stats 每日對戰 dump **沒有戰鬥群**——2026-11-29 整檔 21,914 場，`matchhistoryitems` 每位玩家只有 2 筆，itemlocation 2 共 4 種 id、itemlocation 6 共 3 種 id，不可能是 28 個戰鬥群；也沒有建造順序。docs/data-sources.md 第 17 行的「battlegroup 選擇：未驗證」可改為「查無」
  - 使用者決定不管 robots 直接抓分模式頁。2026-12-02 用匯入器原本的 User-Agent 試抓一次 `https://cohdb.com/battlegroups?mode=ones` → **403，Cloudflare 驗證頁（Just a moment...）**；同一時間無參數的 `/battlegroups` 仍是 200。結論：帶參數的頁面被 cohdb 主動擋機器人，不只是 robots 文字。沒有重試、沒有改 User-Agent、沒有寫進匯入器；不做繞過驗證
  - **找到合規的替代路徑（2026-12-02 驗證可行，尚未實作）**：cohdb 每張地圖的無參數頁 `/maps/<slug>`（robots 允許，實抓 15 張 1v1 地圖皆 200、無 Cloudflare）有「Popular Battlegroups」區塊：戰鬥群名、陣營、該圖選用占比、場數、勝率。地圖綁人數（2p＝1v1、4p＝2v2、6p＝3v3、8p＝4v4；`eindhoven`、`faymonville` 檔名沒人數，要用 gamedata 的 players），同人數地圖加總即為該模式的戰鬥群統計。全站 59 張圖，每日多 59 個請求（間隔 3 秒約 3 分鐘）
    - 限制：每張圖只列前 8 名（四個陣營合計），冷門戰鬥群不會出現。1v1 試算涵蓋：美軍 3 個完整（空降 1,736 場 46.1%、特種作戰 1,305 場 49.7%、裝甲 923 場 47.9%），國防軍 3 個（突破 1,979、機械化 1,926、空軍 832），英軍只有重型裝甲 1,023 場較完整，非洲軍團只有義大利合成 548 場（9/15 張圖）
    - 佐證使用者的質疑：全模式排名美軍第一的義大利游擊隊，在 1v1 任何一張圖都沒進前 8
    - 另查：網路搜尋只找到 coh3stats 與 cohdb 兩個 CoH3 統計站，沒有第三個；coh3stats 有重播下載功能（`download-replay.tsx`，用 dump 的 `matchurls` key），理論上可自己下載重播解析出戰鬥群與建造順序，工程量大、未評估
  - **C 路線（自己下載重播解析）可行性評估（2026-12-02，使用者選 C；只做了唯讀調查，未下載任何重播、未寫程式）**
    - 解析端可行：`ryantaylor/vault`（Rust，crates.io v11.0.1，Cargo.toml 標 MIT，2026-03 仍有更新；cohdb 作者的專案），可讀指令流（含 pbgid），理論上拿得到選戰鬥群與建造指令；pbgid→名稱要靠 coh3-data。未實跑驗證
    - 取得端**卡住**：重播檔在 Relic 的雲端。Relic 公開介面 `getRecentMatchHistoryByProfileId` 的 `matchurls` 只給 `key`（`replay_files_repo/coh3/profile_<id>/<hash>`）與 `size`，沒有公開的下載端點。coh3stats 的做法是由它的後端（`cache.coh3stats.com/sharedAPIGen2Http/matches/<id>/replay`，POST、帶登入憑證）去 Relic 取檔再放到 `replays.coh3stats.com/<matchID>.rec`；沒人按過下載的對局該網址是 404（實測 2 場皆 404）。大量使用等於拿別人未公開的後端替我們產檔，須先取得 coh3stats 同意（其 open-data 頁寫歡迎到 Discord 分享專案、願意協助）
    - 量體：實測 3 個重播約 2.9 MB／個；每日約 21,900 場 → 全抓約 60 GB／日，不可能，只能抽樣（例如每模式每天數百場）
    - 下一步候選：①到 coh3stats Discord 問能否批次取得重播或請他們在 dump 加戰鬥群欄位 ②先用使用者自己電腦裡的重播檔（遊戲的 playback 資料夾）做解析原型，證明拿得到戰鬥群與建造順序
  - 其他出路：向 cohdb 作者要許可或資料介面（英文信草稿在 2026-12-02 對話中，未寄）；或選定特定模式時把混模式的內容收起來
  - **使用者回饋（2026-12-02 看線上版後）**：①推薦結論的順序反了——一般人先決定這場玩哪個戰鬥群、再想開局，現在是先給開局再從步驟反推戰鬥群，而且推薦結論與「戰鬥群排名」頁對不上 ②沒有地方能點進去看實際對局：第幾名的玩家、日期、實際出兵順序、戰鬥群先點哪一邊
  - **新發現：cohdb 有無參數的單場重播頁（2026-12-02 實抓皆 200、無 Cloudflare，共 6 個請求；尚未實作）**
    - `/leaderboards`：預設 USF 1v1 前幾名（名次、玩家、ELO、戰績）；其他陣營／模式要帶參數（被禁）
    - `/players/<id>` → 轉到 `/players/<id>/overview`：最高名次、各陣營各模式名次、Top Builds、最近 10 場的 `/replays/<id>` 連結
    - `/matches`：最新 18 場的 `/replays/<id>` 連結（翻頁要 `page=`，被禁）
    - `/replays/<id>`：模式、地圖、時長、日期、版本、勝方、每位玩家的陣營／ELO／戰鬥群
    - `/replays/<id>/builds`：每位玩家的開局類型名稱、單位依時間順序（圖示）、建築、升級、戰鬥群能力點選順序，附時間軸
    - 含意：抽樣「高名次玩家最近的對局」可以做出「實戰範例」（可點回 cohdb 原頁），也能從樣本自己算分模式的戰鬥群×開局搭配；樣本小，只能當範例與參考，不能當全站統計
  - **✓ 實戰範例做完（2026-12-02，分支 `feature/replay-samples`，未 commit、未合 main）**
    - `scripts/sample_replays.py`：榜上前 20 名的 `/players/<id>/matches`（各 20 場）→ 再從抽到的 3v3／4v4 對局裡挑 ELO 最高的 30 位玩家，只抓他們的 3v3／4v4（每次最多 150 場）。會累積：已存的對局不重抓，保留 30 天。測試 `tests/test_sample_replays.py`
    - 實跑兩次共 1,111 個請求、0 失敗：515 場（1v1 278、2v2 62、3v3 46、4v4 129）、2,112 人次，2026-11-06～12-02；四個模式 × 四個陣營的 28 個戰鬥群全部都有出場。`site/data/replays.json` 2.7 MB（gzip 後約 390 KB）
    - 前端：`advisor.js` 加 `sampleGames`、`sampleBattlegroups`（有測試）；新分頁「實戰範例」（戰鬥群出場表＋每場的玩家、名次、ELO、日期、地圖、出兵時間順序、戰鬥群能力點選順序與科技樹哪一邊、連回 cohdb）；智慧推薦結論最上面加「先決定戰鬥群」。本機實看過，無 console 錯誤
    - 未做／已知：每日工作流程還沒加這支腳本（每天會多幾百個請求，等使用者決定）；3v3 只有 46 場；榜單只有預設的美軍 1v1 榜；出兵步驟沒有圖示；手動改網址 # 後面的參數不會重繪（原本就這樣）；cohdb 自己有一筆 DAK 玩家標成澳洲防衛戰鬥群（來源資料如此）；`/replays/<id>/file` 可下載重播檔（沒用到）
  - **✓ 出兵步驟補圖示與繁中（2026-12-02，使用者：每日更新再說、改完 commit push、可上 main）**
    - 圖示：cohdb 時間軸頁每個標記本來就帶圖。`parse_builds` 多回 `icons`（標記的第一個事件名 → 圖片路徑；只收單位、建築、戰鬥群「Selects」），`merge` 依陣營彙整，寫進 `replays.json` 的 `icons[陣營][事件原名]`＝圖示鍵；`save_icons` 把缺的圖下載到 `site/img/`。同名單位各陣營圖不同（例：DAK 與國防軍的 Panzergrenadier Squad），所以要分陣營
    - 既有 515 場用快取頁回補（沒有重抓對局頁）：39,452／39,456 個步驟對得到圖，另下載缺的圖（結果見 commit）
    - 繁中：`build_i18n.py` 多讀 `replays.json`（地圖、分類、單位、建築去 `Construct `、能力去 `Selects `）；官方字串表的地圖名帶人數前綴 `(2) `，補一份去前綴的對照。重建後 568 個名稱有譯名，剩 6 個沒有（4 張自訂地圖 `UNKNOWN (...)`、1 個無名地圖、官方本來就沒翻的 `Zone Rouge`）。每日排程原本就會跑 `build_i18n.py`，repo 裡有 `replays.json` 就會一併翻
    - 仍未做：每日排程不跑 `sample_replays.py`（使用者：再說）
  - **✓ 推薦開局步驟加時間與指揮點（2026-12-02，使用者同日同意，已合 main 上線）**
    - `advisor.js` `stepTimings`：用 replays.json 抽樣算每一步的最快／中位數遊戲時間，同名步驟第 k 次對第 k 次，依目前陣營＋模式，不足 3 人次不標；`bgCpIndex`：戰鬥群專屬單位／能力 → 所需指揮點（gamedata 的 cp）。兩者有測試（前端 18 項）
    - 畫面：智慧推薦的主開局與變體步驟後面標「最快 m:ss・常見 m:ss」；戰鬥群專屬步驟的標籤加「N 指揮點」；實戰範例的能力點選順序標籤也加指揮點
    - 已知：時間是每個單位各自統計，不限於照這個開局打的對局，所以前後步驟的時間可能不遞增（例：國防軍 MG42 常見 3:43 排在擲彈兵 0:28 前面）；「常見後續」那幾串沒有標時間（第幾次出現無法接續計算）
  - **✓ 指揮點改標累計（2026-12-02 晚，家用機；使用者回報八輪式裝甲車標 2 點、遊戲裡要 4 點才點得到）**
    - `import_gamedata.py`：從升級的 `required_any_in_list`／`required_player_upgrade`（is_present True、限同一戰鬥群樹）讀前置條件 → 每個升級多 `requires`（每組任一）與 `cp_total`（本身＋各組最便宜那條路）。id 裡的數字不是層數（機械化 `right_3a` 衝鋒隊其實在第二層），一律照前置條件算
    - 遊戲資料沒有資源條件或 command 為 0 的升級改成 0 點（原本當成未知，共 22 個，多為第一層免費選項，如探路者、M29）；現在 280 個升級全部有 cp 與 cp_total
    - 前端：開局步驟標籤改「累計 N 指揮點」，滑鼠移上去看本身與上層各多少；科技樹列出「連上層累計」；實戰範例的能力點選順序維持「這一步本身花的點數」（上層會出現在前面幾步）
    - 驗證：Python 82、前端 18 全過（紅→綠）；機械化七個有名字的升級對照使用者遊戲截圖全對（八輪 4、黃蜂 4、彈幕 5…）；本機截圖國防軍 1v1 顯示「機械化・累計 4 指揮點」。其他陣營畫面未實看
    - 已推上線：`eaae7cd`，部署 run 46899520885 成功，線上 app.js 含 cpLabel、gamedata.json 280 筆 cp_total
  - **存檔點（2026-12-02 深夜，家用機；使用者：先存起來、明天繼續）**
    - 本機 `main`＝origin/main＋本條 PROGRESS commit；家用機凌晨的「高手對局」WIP 留在本機分支 `backup/home-highelo-wip`（`33daecf`，未推；與公司版實戰範例重疊，若要「戰鬥群排名加高手勝率」再從這裡挑）
    - **討論到一半：實戰範例（replays.json，515 場 11/06～12/02）怎麼更新**。目前只能手動：`python scripts/sample_replays.py`（不要加 `--cache`，會讀到舊的玩家對局清單）→ `python scripts/build_i18n.py` → 測試 → commit `site/data site/img` → push。約 5～15 分鐘
    - 待使用者選：①維持手動 ②每日排程加 sample_replays ③排程每週一次（我建議 ③，保留 30 天、每週補即可）。選定後再改 `.github/workflows/update-and-deploy.yml`
  - **收工狀態（2026-12-02 下班前，使用者：先存起來、回家再繼續）**
    - 線上＝`main` `09bcf91`（部署成功，線上 `js/app.js` 已含 `stepTimings`）；本機 `main`＝origin/main、工作區乾淨（本條除外）。測試 Python 80、前端 18 全過
    - 部署曾失敗兩次，都是 GitHub 檔案包問題（先是找不到 `github-pages`、重跑後同一次執行有兩份同名）；刪掉該次執行的兩份檔案包再 `gh run rerun --failed` 才過。程式與工作流程沒改；再發生照這個做
    - 還沒做、等使用者說才動：①每日排程加 `sample_replays.py`（使用者：再說）②3 個圖示因檔名含連字號被跳過（`american/abilities/155mm_off-map`、`afrika_corps/abilities/stuka_anti-tank_loiter`、`afrika_corps/abilities/anti-tank_barrage`），現在只顯示文字 ③「常見後續」步驟沒有時間 ④時間改成「只算照這個開局打的對局」（現在是每個單位各自統計）⑤部分合成譯名不通順 ⑥智慧推薦頁的敵方陣營篩選沒有作用 ⑦舊分支 `feature/bg-unit-tags`、`feature/replay-samples`、`feature/step-timings` 本機與遠端都還在
    - 換電腦接續：`git clone`／`git pull` 後 `python -m http.server 8765`（在 `site/` 下）即可本機看；`.cache/` 與抽樣的 1,111 頁快取只在公司電腦的暫存資料夾，不在 repo，重跑抽樣會重新抓
    - 環境：本機 8765 預覽伺服器已停
  - 現有資料下「戰鬥群→開局」的對應很薄：只有步驟含專屬單位的類型對得上（USF：自由法國→WSC 系、特種作戰→WSC Barracks；國防軍：機械化→8rads；英軍：印度砲兵→Company Command 的一個變體；DAK 沒有），其餘開局都是通用
- ✓ 2026-12-03（家用機，使用者選「每天」＋「要加」）：①每日排程加 `sample_replays.py`（continue-on-error、45 分鐘上限，commit 一併加 site/img）②戰鬥群排名最上面加「高手對局裡哪個戰鬥群贏比較多」（advisor.js `rankSampleWinrates`，分出勝負 ≥5 場才排名，紅→綠；戰鬥群排名頁改顯示模式篩選），點名稱跳實戰範例。本機截圖美軍 1v1、國防軍 2v2 正常。`backup/home-highelo-wip` 已無需要，可刪
- □ 小事：actions 版本升級（Node 20 deprecation 警告，目前仍可跑）
- □ curated.json 內容：archetype 註記與實況主 build 目前為空（不可無來源捏造）
- 已知限制：BG 統計只有全模式；英／德／DAK 的 archetype 只有 2–3 個（variant 頁被 robots 禁，只有索引頁數字）
- □ 手工 build 層（從統計起草＋信心等級）
- □ GitHub Action＋Pages 部署（需使用者 gh auth login）
