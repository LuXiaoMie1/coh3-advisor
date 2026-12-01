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
- □ 小事：actions 版本升級（Node 20 deprecation 警告，目前仍可跑）
- □ curated.json 內容：archetype 註記與實況主 build 目前為空（不可無來源捏造）
- 已知限制：BG 統計只有全模式；英／德／DAK 的 archetype 只有 2–3 個（variant 頁被 robots 禁，只有索引頁數字）
- □ 手工 build 層（從統計起草＋信心等級）
- □ GitHub Action＋Pages 部署（需使用者 gh auth login）
