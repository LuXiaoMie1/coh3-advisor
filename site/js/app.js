import { scoreArchetypes, rankBattlegroups, bgUnitIndex, requiredBattlegroups, MIN_SAMPLE } from "./advisor.js";

const FACTIONS = { usf: "美軍", british: "英軍", wehrmacht: "國防軍", dak: "非洲軍團" };
const MODES = { all: "全部模式", "1v1": "1v1", "2v2": "2v2", "3v3": "3v3", "4v4": "4v4" };
const BANDS = { all: "全部 ELO", lt1000: "1000 以下", "1000-1200": "1000–1200", "1200-1400": "1200–1400",
  "1400-1600": "1400–1600", "1600-1800": "1600–1800", "1800+": "1800 以上" };
const CONF = { high: "信心高", medium: "信心中", low: "弱證據", none: "樣本不足" };
const TABS = ["advisor", "match", "builds", "bg", "creators", "method"];

const D = { cohdb: null, gamedata: null, matchstats: null, curated: null, i18n: null };
const S = { tab: "advisor", faction: "usf", mode: "1v1", band: "all", enemy: "wehrmacht", map: "" };

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => (x == null ? "—" : (100 * x).toFixed(1) + "%");
const num = (n) => (n == null ? "—" : Number(n).toLocaleString());
const signed = (x) => `<span class="score ${x >= 0 ? "pos" : "neg"}">${x >= 0 ? "+" : ""}${x.toFixed(1)}</span>`;
const confChip = (c) => `<span class="conf ${c}">${CONF[c]}</span>`;

async function loadJson(name) {
  try {
    const r = await fetch(`data/${name}.json`, { cache: "no-cache" });
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } catch (e) {
    console.warn(name, e);
    return null;
  }
}

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  for (const k of Object.keys(S)) if (p.has(k)) S[k] = p.get(k);
  if (!TABS.includes(S.tab)) S.tab = "advisor";
}
function writeHash() {
  history.replaceState(null, "", "#" + new URLSearchParams(S).toString());
}

function fillSelect(id, entries, value) {
  const el = $(id);
  el.innerHTML = entries.map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join("");
  el.value = value;
}

// 英文名稱 → 繁中（i18n.json）；查無時保留原文
const T = (en) => D.i18n?.names?.[en] ?? en;
// 顯示繁中，滑鼠移上去看英文原文（方便對照 cohdb）
const tz = (en) => `<span title="${esc(en)}">${esc(T(en))}</span>`;
const OPENER_LABEL = (l) => l === "Most Common" ? "最常見" : String(l).replace(/^Variant\s*(\d+)/, "變體 $1");
function bgZh(name) {
  const g = D.gamedata?.battlegroups?.find((b) => b.cohdb_name === name);
  return g?.name_zh || T(name);
}
function mapName(key) {
  const m = D.gamedata?.maps?.[key];
  return m?.name_zh || D.i18n?.names?.[key] || m?.name_en || key;
}

function setupFilters() {
  fillSelect("#f-faction", Object.entries(FACTIONS), S.faction);
  fillSelect("#f-mode", Object.entries(MODES), S.mode);
  fillSelect("#f-band", Object.entries(BANDS), S.band);
  fillSelect("#f-enemy", Object.entries(FACTIONS), S.enemy);
  const maps = Object.keys(D.matchstats?.maps?.[S.mode === "all" ? "1v1" : S.mode] || {}).sort((a, b) => mapName(a).localeCompare(mapName(b)));
  fillSelect("#f-map", [["", "（不指定）"], ...maps.map((m) => [m, mapName(m)])], maps.includes(S.map) ? S.map : "");
  for (const k of ["faction", "mode", "band", "enemy", "map"]) {
    $("#f-" + k).onchange = (e) => { S[k] = e.target.value; if (k === "mode") setupFilters(); render(); };
  }
}

// 戰鬥群專屬單位標示：步驟名稱與 gamedata 戰鬥群升級完全同名才標
const bgIdx = (faction) => bgUnitIndex(D.gamedata, faction);
const bgShort = (name) => bgZh(name).replace(/戰鬥群$/, "");
// 步驟圖示：site/img/<icon>.webp（scripts/fetch_icons.py 下載）；沒有檔案時圖會自己移除，只剩文字
const iconHtml = (icon) => /^[a-z0-9_]+(\/[a-z0-9_]+)*$/.test(icon || "")
  ? `<img class="ico" src="img/${icon}.webp" alt="" loading="lazy" onerror="this.remove()">` : "";
function stepsHtml(steps, faction) {
  const idx = bgIdx(faction);
  return `<ol class="steps">${(steps || []).map((s) => {
    const bg = idx.get(String(s.name).toLowerCase());
    return bg ? `<li class="bgu">${iconHtml(s.icon)}${tz(s.name)}<span class="bgtag" title="戰鬥群專屬：${esc(bgZh(bg))}">${esc(bgShort(bg))}</span></li>` : `<li>${iconHtml(s.icon)}${tz(s.name)}</li>`;
  }).join("")}</ol>`;
}
function bgNeedHtml(steps, faction) {
  const need = requiredBattlegroups(bgIdx(faction), steps);
  return need.length ? `<p class="meta">要照這串步驟，得帶<b>${need.map((n) => esc(bgZh(n.bg))).join("、")}</b>（${need.flatMap((n) => n.units).map(tz).join("、")}是戰鬥群專屬）。</p>` : "";
}

function archetypeCard(r, i) {
  const a = r.archetype;
  const cur = D.curated?.archetypes?.[a.slug];
  const opener = a.openers?.[0];
  const bandRow = (mode) => Object.keys(BANDS).filter((b) => b !== "all").map((b) => {
    const x = a.bands?.[mode]?.[b];
    return `<td class="num">${x ? `${pct(x.winrate)}<br><span class="meta">${num(x.games)}</span>` : "—"}</td>`;
  }).join("");
  return `<article class="card">
    <div class="row"><h3><span class="rank">#${i + 1}</span>${tz(a.name)}</h3>
      ${signed(r.score)} ${confChip(r.confidence)}
      <span class="meta">依 ${num(r.evidence.games)} 場・收縮後勝率 ${pct(r.shrunk)}（陣營平均 ${pct(r.prior)}）</span></div>
    ${cur?.note_zh ? `<p>${esc(cur.note_zh)}</p>` : ""}
    ${opener ? `<div class="meta">最常見的一種步驟順序（cohdb 開局頁列 ${num(opener.games)} 場；統計範圍與上面分數用的場數不同，不能互相比較）</div>${stepsHtml(opener.steps, a.faction)}${bgNeedHtml(opener.steps, a.faction)}` : ""}
    <ul class="reasons">${r.reasons.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
    ${cur?.bgs?.length ? `<p class="meta">建議搭配戰鬥群：${cur.bgs.map((b) => esc(bgZh(b))).join("、")}</p>` : ""}
    ${S.mode === "1v1" && cur?.vs?.[S.enemy] ? `<p class="meta">對${FACTIONS[S.enemy]}：${esc(cur.vs[S.enemy])}</p>` : ""}
    <details><summary>變體、後續發展、科技路線、ELO 分層</summary>
      ${(a.openers || []).slice(1).map((o) => `<div class="meta" style="margin-top:8px">${esc(OPENER_LABEL(o.label))}（${num(o.games)} 場）</div>${stepsHtml(o.steps, a.faction)}`).join("")}
      ${(a.followups || []).length ? `<div class="meta" style="margin-top:10px">常見後續（開局之後）</div>` + a.followups.map((f) => `${stepsHtml(f.steps, a.faction)}<div class="meta">${num(f.games)} 場</div>`).join("") : ""}
      ${(a.tech_paths || []).length ? `<table style="margin-top:10px"><tr><th>科技路線</th><th class="num">場數</th><th class="num">占比</th></tr>
        ${a.tech_paths.map((t) => `<tr><td>${t.path.map(tz).join(" → ")}</td><td class="num">${num(t.games)}</td><td class="num">${pct(t.share)}</td></tr>`).join("")}</table>` : ""}
      <table style="margin-top:10px"><tr><th>模式</th><th class="num">整體</th>${Object.entries(BANDS).filter(([b]) => b !== "all").map(([, v]) => `<th class="num">${v}</th>`).join("")}</tr>
        ${Object.keys(MODES).map((m) => `<tr><td>${MODES[m]}</td><td class="num">${pct(a.modes?.[m]?.winrate)}<br><span class="meta">${num(a.modes?.[m]?.games)}</span></td>${bandRow(m)}</tr>`).join("")}</table>
      <p class="meta"><a href="${esc(a.url)}" rel="noopener">在 cohdb 查看原始統計</a></p>
    </details>
  </article>`;
}

function viewAdvisor() {
  if (!D.cohdb) return `<p class="empty">尚無開局統計資料（site/data/cohdb.json）。</p>`;
  const ranked = scoreArchetypes(D.cohdb, D.curated, S);
  if (!ranked.length) return `<p class="empty">此陣營沒有開局資料。</p>`;
  const bgs = rankBattlegroups(D.cohdb, S.faction).filter((b) => b.name !== "No Battlegroup").slice(0, 3);
  const need = requiredBattlegroups(bgIdx(S.faction), ranked[0].archetype.openers?.[0]?.steps);
  return `<div class="card"><div class="row"><h3>推薦結論</h3>
      <span class="meta">${FACTIONS[S.faction]}・${MODES[S.mode]}・${BANDS[S.band]}</span></div>
      <p>首選開局：<b>${tz(ranked[0].name)}</b> ${confChip(ranked[0].confidence)}</p>
      <p>${need.length
        ? `搭配戰鬥群：這個開局最常見的一種步驟順序用到<b>${need.map((n) => esc(bgZh(n.bg))).join("、")}</b>的專屬單位（${need.flatMap((n) => n.units).map(tz).join("、")}），要照著做就帶這個戰鬥群。`
        : `搭配戰鬥群：這個開局最常見的一種步驟順序只用陣營基本單位，帶哪個戰鬥群都做得出來。`}</p>
      <p class="meta">整體勝率最高的戰鬥群是 ${bgs[0] ? esc(bgZh(bgs[0].name)) : "—"}（全模式、全 ELO 合計）。cohdb 沒有可合規取得的「開局×戰鬥群」搭配統計，所以這個排名與上面的開局無關，不能直接配成一組。</p>
      ${ranked[0].prior < 0.45 ? `<p class="meta">註：此陣營的開局類型平均勝率只有 ${pct(ranked[0].prior)}，這是 cohdb 原始數字。cohdb 會把打出明確後續的對局另外歸成「變體」（見「開局總覽」），留在基本類型的多是沒打出後續的對局，勝率因此普遍偏低。請看同陣營之間的相對分數，不要看絕對勝率。</p>` : ""}</div>
    ${ranked.slice(0, 5).map(archetypeCard).join("")}
    ${ranked.length > 5 ? `<details><summary>其餘 ${ranked.length - 5} 個開局</summary>${ranked.slice(5).map((r, i) => archetypeCard(r, i + 5)).join("")}</details>` : ""}`;
}

function recCells(r) {
  return r ? `<td class="num">${pct(r.winrate)}</td><td class="num">${num(r.games)}</td>` : `<td class="num">—</td><td class="num">—</td>`;
}

function viewMatch() {
  const ms = D.matchstats;
  if (!ms) return `<p class="empty">尚無對戰統計資料（site/data/matchstats.json）。</p>`;
  const band = S.band;
  const parts = [];
  if (S.mode === "1v1") {
    const row = ms.matchups_1v1?.[band]?.[S.faction] || {};
    parts.push(`<div class="card"><h3>1v1 陣營對陣：${FACTIONS[S.faction]} 對各陣營</h3><table>
      <tr><th>敵方</th><th class="num">勝率</th><th class="num">場數</th></tr>
      ${Object.keys(FACTIONS).map((f) => `<tr${f === S.enemy ? ' style="font-weight:600"' : ""}><td>${FACTIONS[f]}</td>${recCells(row[f])}</tr>`).join("")}
      </table><p class="meta">${BANDS[band]}，依每位玩家賽前 ELO 分層。</p></div>`);
  }
  const fac = ms.factions?.[S.mode]?.[band] || {};
  parts.push(`<div class="card"><h3>${MODES[S.mode]} 各陣營勝率</h3><table>
    <tr><th>陣營</th><th class="num">勝率</th><th class="num">場數</th></tr>
    ${Object.keys(FACTIONS).map((f) => `<tr${f === S.faction ? ' style="font-weight:600"' : ""}><td>${FACTIONS[f]}</td>${recCells(fac[f])}</tr>`).join("")}
    </table></div>`);
  const mapsMode = S.mode === "all" ? "1v1" : S.mode;
  const maps = ms.maps?.[mapsMode] || {};
  const mapRows = Object.entries(maps).map(([k, v]) => [k, v[S.faction]]).filter(([, r]) => r && r.games >= MIN_SAMPLE)
    .sort((a, b) => b[1].winrate - a[1].winrate);
  parts.push(`<div class="card"><h3>${FACTIONS[S.faction]} 在各地圖的勝率（${MODES[mapsMode]}，全部 ELO）</h3>
    ${S.map ? `<p>已選地圖 <b>${esc(mapName(S.map))}</b>：${maps[S.map]?.[S.faction] ? `勝率 ${pct(maps[S.map][S.faction].winrate)}，${num(maps[S.map][S.faction].games)} 場` : "樣本不足"}</p>` : ""}
    <table><tr><th>地圖</th><th class="num">勝率</th><th class="num">場數</th></tr>
    ${mapRows.map(([k, r]) => `<tr${k === S.map ? ' style="font-weight:600"' : ""}><td>${esc(mapName(k))}</td>${recCells(r)}</tr>`).join("") || `<tr><td colspan="3" class="meta">無樣本 ≥ ${MIN_SAMPLE} 的地圖</td></tr>`}
    </table><p class="meta">只列樣本 ≥ ${MIN_SAMPLE} 場的地圖。</p></div>`);
  if (D.cohdb) {
    const top = scoreArchetypes(D.cohdb, D.curated, S).slice(0, 3);
    parts.push(`<h3 style="margin:18px 0 8px">這個條件下的前三名開局</h3>` + top.map(archetypeCard).join(""));
  }
  return `<p class="meta">對戰統計來自 coh3stats 每日公開對戰資料（自動配對），期間（僅 3.0 改版後）${esc(ms.meta?.days?.[0] ?? "?")} ～ ${esc(ms.meta?.days?.at(-1) ?? "?")}，共 ${num(ms.meta?.matches)} 場。</p>` + parts.join("");
}

function viewBuilds() {
  if (!D.cohdb) return `<p class="empty">尚無開局統計資料。</p>`;
  const list = D.cohdb.archetypes.filter((a) => a.faction === S.faction);
  const variants = (D.cohdb.index_variants || []).filter((v) => v.faction === S.faction);
  return `<div class="card"><h3>${FACTIONS[S.faction]} 全部開局類型</h3><table>
    <tr><th>開局</th>${Object.values(MODES).map((m) => `<th class="num">${m}</th>`).join("")}</tr>
    ${list.map((a) => `<tr><td><a href="${esc(a.url)}" rel="noopener">${tz(a.name)}</a></td>${Object.keys(MODES).map((m) => {
      const r = a.modes?.[m];
      return `<td class="num">${r ? `${pct(r.winrate)}<br><span class="meta">${num(r.games)}</span>` : "—"}</td>`;
    }).join("")}</tr>`).join("")}</table></div>
    ${variants.length ? `<div class="card"><h3>變體（cohdb 索引頁，全模式）</h3><table>
      <tr><th>變體</th><th class="num">勝率</th><th class="num">場數</th></tr>
      ${variants.map((v) => `<tr><td>${tz(v.name)}</td><td class="num">${pct(v.wins / v.games)}</td><td class="num">${num(v.games)}</td></tr>`).join("")}
      </table></div>` : ""}`;
}

function bgTree(name) {
  const g = D.gamedata?.battlegroups?.find((b) => b.cohdb_name === name);
  if (!g?.branches?.length) return "";
  return `<details><summary>科技樹</summary><div class="tree">${g.branches.map((br) => `<div><b>${esc(br.name_zh || br.name_en)}</b>
    ${br.upgrades.map((u) => `${esc(u.name_zh || D.i18n?.names?.[u.id] || u.name_en || u.id)}${u.cp != null ? `<span class="meta">（${u.cp} 指揮點）</span>` : ""}`).join("<br>")}</div>`).join("")}</div></details>`;
}

function viewBg() {
  if (!D.cohdb) return `<p class="empty">尚無戰鬥群統計資料。</p>`;
  const list = rankBattlegroups(D.cohdb, S.faction);
  const maxG = Math.max(1, ...list.map((b) => b.games));
  return `<p class="meta">cohdb 戰鬥群頁預設檢視（版本 ${esc(D.cohdb.meta?.patch)}、全模式、全 ELO）。分數為向陣營平均收縮後的勝率差（百分點）。樣本不足 ${MIN_SAMPLE} 場排最後且不計分。</p>
    ${list.map((b, i) => `<div class="card"><div class="row"><h3><span class="rank">#${i + 1}</span><span title="${esc(b.name)}">${esc(bgZh(b.name))}</span></h3>
      ${signed(b.score)} ${confChip(b.confidence)}</div>
      <div class="row meta"><span>戰績 ${num(b.wins)}–${num(b.losses)}</span><span>勝率 ${pct(b.winrate)}</span>
      <span>選用 ${num(b.selections ?? b.games)} 次</span>${b.adjusted != null ? `<span>cohdb 調整值 ${b.adjusted}</span>` : ""}</div>
      <div class="bar" title="選用量"><span style="width:${(100 * b.games / maxG).toFixed(1)}%"></span></div>
      ${bgTree(b.name)}</div>`).join("")}`;
}

function viewCreators() {
  const list = D.curated?.creators || [];
  if (!list.length) return `<div class="card"><h3>實況主開局</h3><p>目前還沒有收錄。每筆收錄都必須附上原始影片或文章連結，
    格式見 repo 的 <code>site/data/curated.json</code>（<code>creators</code> 陣列）。</p></div>`;
  return list.map((c) => `<div class="card"><div class="row"><h3>${esc(c.title)}</h3><span class="meta">${esc(c.creator)}・${FACTIONS[c.faction] || ""}・${esc(c.mode || "")}・版本 ${esc(c.patch || "?")}</span></div>
    ${c.summary_zh ? `<p>${esc(c.summary_zh)}</p>` : ""}${stepsHtml((c.steps || []).map((n) => ({ name: n })), c.faction)}
    <p class="meta"><a href="${esc(c.source_url)}" rel="noopener">原始來源</a>${c.cohdb_slug ? `・對應 cohdb 類型 ${esc(c.cohdb_slug)}` : ""}</p></div>`).join("");
}

function viewMethod() {
  const m = (x) => x?.meta ? `${esc(x.meta.source)}，擷取時間 ${esc(x.meta.retrieved_at)}${x.meta.patch ? `，版本 ${esc(x.meta.patch)}` : ""}` : "未載入";
  return `<div class="card"><h3>資料來源</h3>
    <p><strong>只使用 3.0 改版（2026-11-05）之後的資料。</strong>匯入時若來源版本早於 3.0 就不更新；對戰統計逐場檢查開始時間，3.0 之前的對局不計。</p><ul>
    <li>開局與戰鬥群統計：${m(D.cohdb)}。只抓 robots.txt 允許的無參數頁面，每頁間隔 3 秒以上。</li>
    <li>陣營、對陣、地圖勝率：${m(D.matchstats)}。只計自動配對；依每位玩家賽前 ELO 分層。</li>
    <li>戰鬥群名稱、科技樹、繁中名稱：${m(D.gamedata)}（MIT 授權）。</li>
    <li>開局、單位、建築的繁中名稱：遊戲官方繁中文字（coh3-data）自動對照；組合名稱（如「兵營→坦克庫」）為本站依官方譯名組成。</li>
    <li>手工註記與實況主開局：本站維護的 curated.json，每筆附來源。</li></ul></div>
  <div class="card"><h3>推薦方法</h3><ol>
    <li>取最細且樣本 ≥ ${MIN_SAMPLE} 場的切片：模式＋ELO 區間 → 該模式 → 全模式。</li>
    <li>用貝氏收縮（50 場虛擬樣本）把勝率拉向同陣營加權平均，避免小樣本暴衝。</li>
    <li>分數 = 收縮後勝率 − 陣營平均（百分點）。樣本不足 ${MIN_SAMPLE} 場不計分。</li>
    <li>手工註記最多加減 2 點，並在卡片上逐條列出理由。</li>
    <li>信心等級：≥300 場高、≥100 場中、≥30 場弱證據。</li></ol>
    <p class="meta">勝率是相關性，不是因果：高手偏好的開局勝率自然較高。請把分數當參考，不是唯一正解。</p></div>`;
}

const VIEWS = { advisor: viewAdvisor, match: viewMatch, builds: viewBuilds, bg: viewBg, creators: viewCreators, method: viewMethod };

function render() {
  document.body.dataset.tab = S.tab;
  for (const b of document.querySelectorAll("#tabs button")) b.setAttribute("aria-selected", b.dataset.tab === S.tab);
  $("#view").innerHTML = VIEWS[S.tab]();
  writeHash();
}

async function main() {
  readHash();
  [D.cohdb, D.gamedata, D.matchstats, D.curated, D.i18n] = await Promise.all(["cohdb", "gamedata", "matchstats", "curated", "i18n"].map(loadJson));
  const missing = Object.entries(D).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) { $("#warn").hidden = false; $("#warn").textContent = `部分資料未載入：${missing.join("、")}。相關分頁會顯示為空。`; }
  $("#patch-line").textContent = D.cohdb?.meta ? `遊戲版本 ${D.cohdb.meta.patch}・資料更新 ${String(D.cohdb.meta.retrieved_at).slice(0, 10)}` : "非官方 Company of Heroes 3 分析工具";
  for (const b of document.querySelectorAll("#tabs button")) b.onclick = () => { S.tab = b.dataset.tab; render(); };
  setupFilters();
  render();
}

main();
