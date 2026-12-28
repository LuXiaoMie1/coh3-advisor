import { scoreArchetypes, strongVariants, rankBattlegroups, bgUnitIndex, requiredBattlegroups, sampleGames, sampleBattlegroups, stepTimings, bgCpIndex, rankSampleWinrates, playerBuildOrder, bgAbilityUses, headerLine, squadGames, squadSummary, squadLoadouts, squadTags, MIN_SAMPLE } from "./advisor.js";
import { syncSquad } from "./sync.js";

const FACTIONS = { usf: "美軍", british: "英軍", wehrmacht: "國防軍", dak: "非洲軍團" };
const ALLY = new Set(["usf", "british"]);
const MODES = { all: "全部模式", "1v1": "1v1", "2v2": "2v2", "3v3": "3v3", "4v4": "4v4" };
const BANDS = { all: "全部 ELO", lt1000: "1000 以下", "1000-1200": "1000–1200", "1200-1400": "1200–1400",
  "1400-1600": "1400–1600", "1600-1800": "1600–1800", "1800+": "1800 以上" };
const CONF = { high: "信心高", medium: "信心中", low: "弱證據", none: "樣本不足" };
const TABS = ["advisor", "replays", "match", "builds", "bg", "creators", "squad", "method"];

const D = { cohdb: null, gamedata: null, matchstats: null, curated: null, i18n: null, replays: null };
const S = { tab: "advisor", faction: "usf", mode: "1v1", band: "all", enemy: "", map: "", bg: "", sk: "pvp", st: "any2", sr: "", ss: "v3", sp: "1" };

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
  // 敵方只能是對面陣營（盟軍對軸心）；換陣營後原本的選擇不合法就清成不指定
  const enemies = Object.keys(FACTIONS).filter((f) => ALLY.has(f) !== ALLY.has(S.faction));
  if (!enemies.includes(S.enemy)) S.enemy = "";
  fillSelect("#f-enemy", [["", "（不指定）"], ...enemies.map((f) => [f, FACTIONS[f]])], S.enemy);
  const maps = Object.keys(D.matchstats?.maps?.[S.mode === "all" ? "1v1" : S.mode] || {}).sort((a, b) => mapName(a).localeCompare(mapName(b)));
  fillSelect("#f-map", [["", "（不指定）"], ...maps.map((m) => [m, mapName(m)])], maps.includes(S.map) ? S.map : "");
  const bgRows = D.replays ? sampleBattlegroups(D.replays.replays, replayFilter()).filter((x) => x.bg) : [];
  if (!bgRows.some((x) => x.bg === S.bg)) S.bg = "";
  fillSelect("#f-bg", [["", "（全部）"], ...bgRows.map((x) => [x.bg, `${bgName(x.bg, S.faction)}（${x.games}）`])], S.bg);
  fillSelect("#f-sk", Object.entries(SQUAD_KINDS), S.sk);
  fillSelect("#f-st", Object.entries(SQUAD_TOGETHER), S.st);
  fillSelect("#f-sr", [["", "全部"], ["win", "只看勝場"], ["loss", "只看敗場"]], S.sr);
  fillSelect("#f-ss", Object.entries(SQUAD_SINCE), S.ss);
  for (const k of ["sk", "st", "sr", "ss"]) $("#f-" + k).onchange = (e) => { S[k] = e.target.value; S.sp = "1"; render(); };
  for (const k of ["faction", "mode", "band", "enemy", "map", "bg"]) {
    $("#f-" + k).onchange = (e) => { S[k] = e.target.value; if (k === "mode" || k === "faction" || k === "enemy") setupFilters(); render(); };
  }
}

// 戰鬥群專屬單位標示：步驟名稱與 gamedata 戰鬥群升級完全同名才標
const bgIdx = (faction) => bgUnitIndex(D.gamedata, faction);
const bgShort = (name) => bgZh(name).replace(/戰鬥群$/, "");
// 步驟圖示：site/img/<icon>.webp（scripts/fetch_icons.py 下載）；沒有檔案時圖會自己移除，只剩文字
const iconHtml = (icon) => /^[a-z0-9_-]+(\/[a-z0-9_-]+)*$/.test(icon || "")
  ? `<img class="ico" src="img/${icon}.webp" alt="" loading="lazy" onerror="this.remove()">` : "";
// 指揮點標籤：科技樹要從上層一路點下來，所以標「累計」（連同必須先解鎖的上層、走最便宜的路）
const cpLabel = (c) => !c ? "" : c.total != null ? `・累計 ${c.total} 指揮點` : `・本身 ${c.cp} 指揮點`;
const cpTitle = (c) => !c ? "" : c.total != null && c.total > c.cp
  ? `；本身 ${c.cp} 點，要先解鎖上層（最便宜的路 ${c.total - c.cp} 點），累計 ${c.total} 點才點得到`
  : `；解鎖要 ${c.cp} 指揮點`;
// timedFor（開局類型原名）：在每一步後面標「實戰範例」抽樣裡、打這個開局的高分玩家做到這一步的最快與常見（中位數）遊戲時間
function stepsHtml(steps, faction, timedFor = "", after = null) {
  const idx = bgIdx(faction);
  const cps = bgCpIndex(D.gamedata, faction);
  const times = timedFor && D.replays ? stepTimings(D.replays.replays, { ...sampleFilter(), archetype: timedFor, after }, steps) : [];
  return `<ol class="steps">${(steps || []).map((s, i) => {
    const bg = idx.get(String(s.name).toLowerCase());
    const tm = times[i];
    const when = tm ? `<span class="t" title="抽樣對局裡 ${tm.games} 人次做到這一步；最快 ${clock(tm.fastest)}，中位數 ${clock(tm.median)}">最快 ${clock(tm.fastest)}・常見 ${clock(tm.median)}</span>` : "";
    const c = cps.get(String(s.name).toLowerCase());
    return bg ? `<li class="bgu">${iconHtml(s.icon)}${tz(s.name)}${when}<span class="bgtag" title="戰鬥群專屬：${esc(bgZh(bg))}${cpTitle(c)}">${esc(bgShort(bg))}${cpLabel(c)}</span></li>` : `<li>${iconHtml(s.icon)}${tz(s.name)}${when}</li>`;
  }).join("")}</ol>`;
}
const TIMING_NOTE = "步驟後面的時間＝實戰範例抽樣裡、同模式打這個開局的高分玩家做到這一步的遊戲時間（最快／常見），不足 3 人次不標";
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
    ${opener ? `<div class="meta">最常見的一種步驟順序（cohdb 開局頁列 ${num(opener.games)} 場；統計範圍與上面分數用的場數不同，不能互相比較。${TIMING_NOTE}）</div>${stepsHtml(opener.steps, a.faction, a.name)}${bgNeedHtml(opener.steps, a.faction)}` : ""}
    <ul class="reasons">${r.reasons.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
    ${cur?.bgs?.length ? `<p class="meta">建議搭配戰鬥群：${cur.bgs.map((b) => esc(bgZh(b))).join("、")}</p>` : ""}
    ${S.mode === "1v1" && cur?.vs?.[S.enemy] ? `<p class="meta">對${FACTIONS[S.enemy]}：${esc(cur.vs[S.enemy])}</p>` : ""}
    <details><summary>變體、後續發展、科技路線、ELO 分層</summary>
      ${(a.openers || []).slice(1).map((o) => `<div class="meta" style="margin-top:8px">${esc(OPENER_LABEL(o.label))}（${num(o.games)} 場）</div>${stepsHtml(o.steps, a.faction, a.name)}`).join("")}
      ${(a.followups || []).length ? `<div class="meta" style="margin-top:10px">常見後續（開局之後；時間只算每位玩家做完上面最常見那串步驟之後的出兵）</div>` + a.followups.map((f) => `${stepsHtml(f.steps, a.faction, a.name, opener?.steps)}<div class="meta">${num(f.games)} 場</div>`).join("") : ""}
      ${(a.tech_paths || []).length ? `<table style="margin-top:10px"><tr><th>科技路線</th><th class="num">場數</th><th class="num">占比</th></tr>
        ${a.tech_paths.map((t) => `<tr><td>${t.path.map(tz).join(" → ")}</td><td class="num">${num(t.games)}</td><td class="num">${pct(t.share)}</td></tr>`).join("")}</table>` : ""}
      <table style="margin-top:10px"><tr><th>模式</th><th class="num">整體</th>${Object.entries(BANDS).filter(([b]) => b !== "all").map(([, v]) => `<th class="num">${v}</th>`).join("")}</tr>
        ${Object.keys(MODES).map((m) => `<tr><td>${MODES[m]}</td><td class="num">${pct(a.modes?.[m]?.winrate)}<br><span class="meta">${num(a.modes?.[m]?.games)}</span></td>${bandRow(m)}</tr>`).join("")}</table>
      <p class="meta"><a href="${esc(a.url)}" rel="noopener">在 cohdb 查看原始統計</a></p>
    </details>
  </article>`;
}

// 高勝率變體自成一區，不與上面依模式／ELO 算分的首選混排；沒有符合的就不顯示
function strongVariantsCard() {
  const { base, list } = strongVariants(D.cohdb, S.faction);
  if (!list.length) return "";
  return `<div class="card"><div class="row"><h3>打到後期的高勝率路線</h3>
      <span class="meta">全模式、全 ELO 合計，不隨上面的篩選改變</span></div>
    <table><tr><th>開局 · 後續</th><th class="num">勝率</th><th class="num">場數</th></tr>
      ${list.map((v) => `<tr><td>${tz(v.name)}</td><td class="num">${pct(v.winrate)}</td><td class="num">${num(v.games)}</td></tr>`).join("")}</table>
    <p class="meta">只列勝率高於此陣營最佳基本開局（${tz(base.name)}，全模式 ${pct(base.modes.all.winrate)}）的路線。能撐到打出後續的對局本來就比較容易贏，所以這不代表照著打就有這個勝率，也不能和推薦結論的分數直接比較。</p></div>`;
}

function viewAdvisor() {
  if (!D.cohdb) return `<p class="empty">尚無開局統計資料（site/data/cohdb.json）。</p>`;
  const ranked = scoreArchetypes(D.cohdb, D.curated, S);
  if (!ranked.length) return `<p class="empty">此陣營沒有開局資料。</p>`;
  const bgs = rankBattlegroups(D.cohdb, S.faction).filter((b) => b.name !== "No Battlegroup").slice(0, 3);
  const need = requiredBattlegroups(bgIdx(S.faction), ranked[0].archetype.openers?.[0]?.steps);
  return `<div class="card"><div class="row"><h3>推薦結論</h3>
      <span class="meta">${FACTIONS[S.faction]}・${MODES[S.mode]}・${BANDS[S.band]}</span></div>
      ${matchupLine()}
      ${sampleBgLine()}
      <p>首選開局：<b>${tz(ranked[0].name)}</b> ${confChip(ranked[0].confidence)}</p>
      <p>${need.length
        ? `搭配戰鬥群：這個開局最常見的一種步驟順序用到<b>${need.map((n) => esc(bgZh(n.bg))).join("、")}</b>的專屬單位（${need.flatMap((n) => n.units).map(tz).join("、")}），要照著做就帶這個戰鬥群。`
        : `搭配戰鬥群：這個開局最常見的一種步驟順序只用陣營基本單位，帶哪個戰鬥群都做得出來。`}</p>
      <p class="meta">整體勝率最高的戰鬥群是 ${bgs[0] ? esc(bgZh(bgs[0].name)) : "—"}（全模式、全 ELO 合計）。cohdb 沒有可合規取得的「開局×戰鬥群」搭配統計，所以這個排名與上面的開局無關，不能直接配成一組。</p>
      ${ranked[0].prior < 0.45 ? `<p class="meta">註：此陣營的開局類型平均勝率只有 ${pct(ranked[0].prior)}，這是 cohdb 原始數字。cohdb 會把打出明確後續的對局另外歸成「變體」（見「開局總覽」），留在基本類型的多是沒打出後續的對局，勝率因此普遍偏低。請看同陣營之間的相對分數，不要看絕對勝率。</p>` : ""}</div>
    ${strongVariantsCard()}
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
    ${br.upgrades.map((u) => `${esc(u.name_zh || D.i18n?.names?.[u.id] || u.name_en || u.id)}${u.cp != null ? `<span class="meta">（${u.cp} 指揮點${u.cp_total != null && u.cp_total > u.cp ? `，連上層累計 ${u.cp_total}` : ""}）</span>` : ""}`).join("<br>")}</div>`).join("")}</div></details>`;
}

function viewBg() {
  if (!D.cohdb) return `<p class="empty">尚無戰鬥群統計資料。</p>`;
  const list = rankBattlegroups(D.cohdb, S.faction);
  const maxG = Math.max(1, ...list.map((b) => b.games));
  return proBgCard() + `<h3 style="margin:18px 0 8px">全部對局（cohdb，全模式、全 ELO）</h3><p class="meta">cohdb 戰鬥群頁預設檢視（版本 ${esc(D.cohdb.meta?.patch)}、全模式、全 ELO）。分數為向陣營平均收縮後的勝率差（百分點）。樣本不足 ${MIN_SAMPLE} 場排最後且不計分。</p>
    ${list.map((b, i) => `<div class="card"><div class="row"><h3><span class="rank">#${i + 1}</span><span title="${esc(b.name)}">${esc(bgZh(b.name))}</span></h3>
      ${signed(b.score)} ${confChip(b.confidence)}</div>
      <div class="row meta"><span>戰績 ${num(b.wins)}–${num(b.losses)}</span><span>勝率 ${pct(b.winrate)}</span>
      <span>選用 ${num(b.selections ?? b.games)} 次</span>${b.adjusted != null ? `<span>cohdb 調整值 ${b.adjusted}</span>` : ""}</div>
      <div class="bar" title="選用量"><span style="width:${(100 * b.games / maxG).toFixed(1)}%"></span></div>
      ${bgTree(b.name)}</div>`).join("")}`;
}

// 高手對局（實戰範例抽樣）裡各戰鬥群的勝率，依目前陣營＋模式
function proBgCard() {
  if (!D.replays) return "";
  const all = sampleGames(D.replays.replays, sampleFilter());
  const { ranked, few } = rankSampleWinrates(sampleBattlegroups(D.replays.replays, sampleFilter()), 5);
  const link = (bg) => bg ? `<button class="link" data-goto="replays" data-bg="${esc(bg)}">${esc(bgName(bg, S.faction))}</button>` : esc(bgName(bg, S.faction));
  return `<div class="card"><h3>${FACTIONS[S.faction]}・${MODES[S.mode]}：高手對局裡哪個戰鬥群贏比較多</h3>
    <p class="meta">用「實戰範例」的高分對局抽樣算的，不是全站統計。${sampleNote(all)}點戰鬥群名稱看高手帶它時怎麼出兵。</p>
    ${ranked.length ? `<table><tr><th>#</th><th>戰鬥群</th><th class="num">勝率</th><th class="num">勝–敗</th><th></th></tr>
      ${ranked.map((x, i) => `<tr><td>${i + 1}</td><td>${link(x.bg)}</td><td class="num">${pct(x.winrate)}</td><td class="num">${x.wins}–${x.decided - x.wins}</td><td>${confChip(x.confidence)}</td></tr>`).join("")}</table>`
      : `<p class="empty">這個條件下分出勝負 5 場以上的戰鬥群還沒有。</p>`}
    ${few.length ? `<p class="meta">5 場以下不排名：${few.map((x) => `${link(x.bg)}（${x.wins}–${x.decided - x.wins}）`).join("、")}</p>` : ""}
    <p class="meta">信心標籤看的是分出勝負的場數（≥30 弱證據、≥100 中、≥300 高）。樣本少時名次會大幅變動。</p></div>`;
}

function viewCreators() {
  const list = D.curated?.creators || [];
  if (!list.length) return `<div class="card"><h3>實況主開局</h3><p>目前還沒有收錄。每筆收錄都必須附上原始影片或文章連結，
    格式見 repo 的 <code>site/data/curated.json</code>（<code>creators</code> 陣列）。</p></div>`;
  return list.map((c) => `<div class="card"><div class="row"><h3>${esc(c.title)}</h3><span class="meta">${esc(c.creator)}・${FACTIONS[c.faction] || ""}・${esc(c.mode || "")}・版本 ${esc(c.patch || "?")}</span></div>
    ${c.summary_zh ? `<p>${esc(c.summary_zh)}</p>` : ""}${stepsHtml((c.steps || []).map((n) => ({ name: n })), c.faction)}
    <p class="meta"><a href="${esc(c.source_url)}" rel="noopener">原始來源</a>${c.cohdb_slug ? `・對應 cohdb 類型 ${esc(c.cohdb_slug)}` : ""}</p></div>`).join("");
}

// ---- 戰友對照 ----
const SQUAD_KINDS = { pvp: "對玩家（快速配對）", ai: "打電腦（合作）", all: "全部（含自訂）" };
const SQUAD_TOGETHER = { all: "全員同隊", any3: "至少三人同隊", any2: "至少兩人同隊", any1: "不限（含各自單獨打的）" };
const SQUAD_SINCE = { v3: "3.0 改版之後", all: "全部（含改版前）" };
// 3.0 上線日：與對戰統計同一個日期（matchstats.meta.since），讀不到就用 2026-11-05
const squadSince = () => (S.ss === "all" ? 0 : Date.parse((D.matchstats?.meta?.since || "2026-11-05") + "T00:00:00Z") / 1000);
const fix1 = (x) => (x == null ? "—" : x.toFixed(1));
// [標題, 欄位, 顯示, 越高越好(true)／越低越好(false)／不分好壞(null)]
const SQUAD_ROWS = [
  ["平均傷害", "dmg", (x) => num(Math.round(x)), true],
  ["佔全隊傷害", "share", pct, true],
  ["擊殺（人）", "kills", fix1, true],
  ["陣亡（人）", "deaths", fix1, false],
  ["殺／亡比", "kd", (x) => x.toFixed(2), true],
  ["殲滅小隊", "sqkill", fix1, true],
  ["損失小隊", "sqlost", fix1, false],
  ["擊毀載具", "vkill", fix1, true],
  ["損失載具", "vlost", fix1, false],
  ["佔領據點", "pcap", fix1, true],
  ["失去據點", "plost", fix1, false],
  ["每分鐘操作數", "apm", (x) => num(Math.round(x)), true],
  ["傷害墊底場數", "bottomDmg", num, false],
  ["陣亡最多場數", "bottomDeaths", num, false],
  ["出場載具（cohdb）", "veh", fix1, null],
  ["火炮單位（cohdb）", "arty", fix1, null],
  ["載具損失／出場", "vLostRate", (x) => x.toFixed(2), false],
  ["有點炮位的場次", "emp", pct, null],
  ["有單位紀錄的場數", "rep", num, null],
];
const SQUAD_PAGE = 50; // 逐場明細每頁場數
const LOADOUT_MIN = 5; // 陣營與戰鬥群表：分出勝負的場數不到這個數就不上色
const loadoutOpen = new Set(); // 展開的列：「陣營」或「陣營|戰鬥群」；換篩選條件時保留

// 陣營與戰鬥群的勝率；勝敗篩選會讓勝率變成 100% 或 0%，所以這張表不套用
function squadLoadoutHtml(players) {
  const games = squadGames(D.squad, { kind: S.sk, together: S.st, since: squadSince() });
  const cell = (s) => {
    if (!s) return `<td class="num meta">—</td>`;
    const tone = s.decided < LOADOUT_MIN || s.winrate === 0.5 ? "" : s.winrate > 0.5 ? " best" : " worst";
    return `<td class="num${tone}">${pct(s.winrate)}<br><span class="meta">${s.wins} 勝 ${s.decided - s.wins} 敗</span><span class="meta more">傷害 ${num(Math.round(s.dmg))}（${pct(s.share)}）<br>殺／亡 ${s.kd == null ? "—" : s.kd.toFixed(2)}</span></td>`;
  };
  // 收合時只有勝率與勝敗；展開才有傷害與殺／亡比，陣營列展開還會露出底下的戰鬥群列
  const row = (key, label, r, parent = "") => `<tr class="fold${loadoutOpen.has(key) ? " open" : ""}"${parent ? ` data-parent="${esc(parent)}"${loadoutOpen.has(parent) ? "" : " hidden"}` : ""}>
    <td><button class="fold" data-fold="${esc(key)}" aria-expanded="${loadoutOpen.has(key)}">${label}</button></td>${cell(r.total)}${players.map((p) => cell(r.cells[p.id])).join("")}</tr>`;
  return `<div class="card"><h3>陣營與戰鬥群勝率</h3>
    <p class="meta">點陣營展開各戰鬥群，點戰鬥群再看平均傷害（佔全隊比例）與殺／亡比。綠色是勝率過半、紅色是不到一半，不滿 ${LOADOUT_MIN} 場不上色，場數少時請只當參考。「合計」以人次算：同一場兩個人都玩國防軍就算兩次。「未選戰鬥群」多半是很快就結束的對局，勝率不能拿來跟其他戰鬥群比。這張表不套用上面的「勝敗」篩選。</p>
    <div class="scroll"><table><tr><th>陣營／戰鬥群</th><th class="num">合計</th>${players.map((p) => `<th class="num">${esc(p.name)}</th>`).join("")}</tr>
    ${squadLoadouts(games, D.squadUnits?.matches).map((f) => row(String(f.faction), `<b>${FACTIONS[f.faction] || "陣營不明"}</b>`, f)
      + f.bgs.map((b) => row(`${f.faction}|${b.bg}`, b.bg === undefined ? "戰鬥群不明（cohdb 沒有這場）" : esc(bgName(b.bg, f.faction)), b, String(f.faction))).join("")).join("")}
    </table></div></div>`;
}
const clockTime = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
const dayTime = (ts) => { const d = new Date(ts * 1000), p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

function viewSquad() {
  const players = D.squad?.players || [];
  if (!players.length) return `<p class="empty">尚無戰友資料。</p>`;
  const games = squadGames(D.squad, { kind: S.sk, together: S.st, result: S.sr, since: squadSince() });
  const rows = squadSummary(games, players, D.squadUnits?.matches);
  const wins = games.filter((g) => g.win).length;
  const head = `<p class="meta">${esc(SQUAD_KINDS[S.sk])}・${esc(SQUAD_TOGETHER[S.st] || "")}・${esc(SQUAD_SINCE[S.ss] || SQUAD_SINCE.v3)}${S.sr ? (S.sr === "win" ? "・只看勝場" : "・只看敗場") : ""}：
    共 ${num(games.length)} 場，${wins} 勝 ${games.length - wins} 敗${games.length ? `（勝率 ${pct(wins / games.length)}）` : ""}。資料擷取 ${esc(String(D.squad.meta?.retrieved_at || "").slice(0, 10))}。</p>`;
  if (!games.length) return head + `<p class="empty">這個條件下沒有對局，換個篩選條件看看。</p>`;
  // 每一列標出最好（綠）與最差（紅）；有人沒資料或全員相同就不標
  const mark = (key, better) => {
    const xs = rows.filter((r) => r.games && r[key] != null).map((r) => r[key]);
    const hi = Math.max(...xs), lo = Math.min(...xs);
    return (r) => (better == null || xs.length < 2 || hi === lo || !r.games || r[key] == null ? "" : r[key] === (better ? hi : lo) ? " best" : r[key] === (better ? lo : hi) ? " worst" : "");
  };
  const tags = squadTags(rows);
  const worstDmg = Math.max(...rows.map((r) => r.bottomDmg));
  const verdict = worstDmg ? `傷害墊底最多的是 <b>${rows.filter((r) => r.bottomDmg === worstDmg).map((r) => esc(r.name)).join("、")}</b>（${worstDmg} 場）。` : "";
  const summary = `<div class="card"><h3>總表（每場平均）</h3><p>${verdict}<span class="meta">綠色是該列最好、紅色最差。「墊底」只在同場的戰友之間比，並列不算。稱號給某項唯一第一、且領先第二名 15% 以上的人（至少 5 場才參加比較），每人最多三個，滑鼠移上去看依據。</span></p>
    <div class="scroll"><table><tr><th>項目</th>${rows.map((r) => `<th class="num">${esc(r.name)}</th>`).join("")}</tr>
    <tr><td>稱號</td>${rows.map((r) => `<td class="num">${tags[r.id].map((t) => `<span class="tag ${t.tone}" title="${esc(t.tip)}">${esc(t.label)}</span>`).join("<br>") || `<span class="meta">—</span>`}</td>`).join("")}</tr>
    <tr><td>場數（勝）</td>${rows.map((r) => `<td class="num">${num(r.games)}（${num(r.wins)}）</td>`).join("")}</tr>
    ${SQUAD_ROWS.map(([label, key, fmt, better]) => { const m = mark(key, better); return `<tr><td>${label}${key === "share" ? `<br><span class="meta">平均分攤是 ${pct(rows.find((r) => r.games)?.fair)}</span>` : ""}</td>${rows.map((r) => `<td class="num${m(r)}">${r.games && r[key] != null ? fmt(r[key]) : "—"}</td>`).join("")}</tr>`; }).join("")}
    </table></div></div>`;
  const cell = (g, id) => {
    const p = g.mates[id];
    if (!p) return `<td class="num meta">不在場</td>`;
    const teamDmg = g.team.reduce((s, x) => s + x.dmg, 0);
    return `<td class="num${g.bottom.dmg === id ? " worst" : g.top.dmg === id ? " best" : ""}">${num(p.dmg)}<span class="meta">（${teamDmg ? pct(p.dmg / teamDmg) : "—"}）</span><br><span class="meta">${FACTIONS[p.faction] || "?"}・${num(p.kills)} 殺 ${num(p.deaths)} 亡</span></td>`;
  };
  const pages = Math.ceil(games.length / SQUAD_PAGE);
  const page = Math.min(Math.max(parseInt(S.sp, 10) || 1, 1), pages);
  const from = (page - 1) * SQUAD_PAGE;
  const pager = pages > 1 ? `<p class="pager">${page > 1 ? `<button class="link" data-sp="${page - 1}">← 較新</button>` : ""}
    ${Array.from({ length: pages }, (_, i) => (i + 1 === page ? `<b>${i + 1}</b>` : `<button class="link" data-sp="${i + 1}">${i + 1}</button>`)).join(" ")}
    ${page < pages ? `<button class="link" data-sp="${page + 1}">較舊 →</button>` : ""}</p>` : "";
  const list = `<div class="card" id="squad-list"><h3>逐場明細${pages > 1 ? `（第 ${from + 1}–${Math.min(from + SQUAD_PAGE, games.length)} 場，共 ${games.length} 場）` : `（共 ${games.length} 場）`}</h3>
    <p class="meta">每格：傷害（佔全隊比例）／陣營・擊殺與陣亡人數。綠色是該場戰友裡傷害最高的人，紅色是最低的人。</p>
    <div class="scroll"><table><tr><th>時間</th><th>地圖</th><th>人數</th><th>結果</th><th class="num">時長</th>${players.map((p) => `<th class="num">${esc(p.name)}</th>`).join("")}</tr>
    ${games.slice(from, from + SQUAD_PAGE).map((g) => `<tr><td>${dayTime(g.match.start)}</td><td>${esc(mapName(g.match.map))}</td><td>${g.match.kind === "pvp" ? `${g.match.size}v${g.match.size}` : `${g.match.size} 人`}</td>
      <td class="${g.win ? "pos" : "neg"}">${g.win ? "勝" : "敗"}</td><td class="num">${clockTime(g.match.duration)}</td>${players.map((p) => cell(g, p.id)).join("")}</tr>`).join("")}
    </table></div>${pager}</div>`;
  const note = `<p class="meta">資料來自 Relic 官方社群 API 的近期對戰紀錄（每種模式只回最近約 30 場，之後每次更新會累積）。數字是遊戲結算的原始計數：
    傷害 dmgdone、擊殺 ekills、陣亡 edeaths、小隊 sqkill／sqlost、載具 vkill／vlost、據點 pcap／plost、操作數 totalcmds。稱號另外用到 sqprod、bprod、abil、cabil、erein（2026-12-15 起才有存，只算有這些欄位的對局）。出場載具、火炮與戰鬥群來自 cohdb.com 上傳的 replay（含戰鬥群呼叫進場的單位；火炮＝榴彈砲、火箭炮、自走炮、重迫擊炮），只有被上傳的近期對局才有，沒紀錄的對局不算。炮位只知道該場有沒有點炮位、碉堡類的戰鬥群項目，蓋了幾座沒有紀錄；有點炮位的場次，結算的「損失載具」會混進被拆的炮位，所以「載具損失／出場」不算那些場次（上面的「損失載具」列是原始數字，仍含炮位）。傷害低不一定等於拖累，佔點、支援、反裝甲都不會反映在傷害上。</p>`;
  return head + summary + squadLoadoutHtml(players) + list + note;
}

function viewMethod() {
  const m = (x) => x?.meta ? `${esc(x.meta.source)}，擷取時間 ${esc(x.meta.retrieved_at)}${x.meta.patch ? `，版本 ${esc(x.meta.patch)}` : ""}` : "未載入";
  return `<div class="card"><h3>資料來源</h3>
    <p><strong>只使用 3.0 改版（2026-11-05）之後的資料。</strong>匯入時若來源版本早於 3.0 就不更新；對戰統計逐場檢查開始時間，3.0 之前的對局不計。</p><ul>
    <li>開局與戰鬥群統計：${m(D.cohdb)}。只抓 robots.txt 允許的無參數頁面，每頁間隔 3 秒以上。</li>
    <li>陣營、對陣、地圖勝率：${m(D.matchstats)}。只計自動配對；依每位玩家賽前 ELO 分層。</li>
    <li>戰鬥群名稱、科技樹、繁中名稱：${m(D.gamedata)}（MIT 授權）。</li>
    <li>開局、單位、建築的繁中名稱：遊戲官方繁中文字（coh3-data）自動對照；組合名稱（如「兵營→坦克庫」）為本站依官方譯名組成。</li>
    <li>實戰範例：${D.replays ? `${esc(D.replays.source)}，擷取時間 ${esc(D.replays.generated_at)}，${num(D.replays.replays.length)} 場` : "未載入"}。從預設排行榜前 20 名玩家的最近對局，以及他們團戰對局裡 ELO 最高的玩家的 3v3／4v4 對局抽樣，保留 30 天；是抽樣，不是全站統計。</li>
    <li>手工註記與實況主開局：本站維護的 curated.json，每筆附來源。</li></ul></div>
  <div class="card"><h3>推薦方法</h3><ol>
    <li>取最細且樣本 ≥ ${MIN_SAMPLE} 場的切片：模式＋ELO 區間 → 該模式 → 全模式。</li>
    <li>用貝氏收縮（50 場虛擬樣本）把勝率拉向同陣營加權平均，避免小樣本暴衝。</li>
    <li>分數 = 收縮後勝率 − 陣營平均（百分點）。樣本不足 ${MIN_SAMPLE} 場不計分。</li>
    <li>手工註記最多加減 2 點，並在卡片上逐條列出理由。</li>
    <li>信心等級：≥300 場高、≥100 場中、≥30 場弱證據。</li></ol>
    <p class="meta">勝率是相關性，不是因果：高手偏好的開局勝率自然較高。請把分數當參考，不是唯一正解。</p></div>`;
}

// ---- 實戰範例：replays.json（高名次玩家近期對局的抽樣） ----
const stripBg = (n) => String(n || "").replace(/ Battlegroup$/, "");
const bgData = (short, faction) => D.gamedata?.battlegroups?.find((b) => b.faction === faction && stripBg(b.cohdb_name || b.name_en) === stripBg(short));
const bgName = (short, faction) => (short ? bgData(short, faction)?.name_zh || T(short) : "未選戰鬥群");
const clock = (t) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
const SIDE_ZH = { true: "勝", false: "敗", null: "勝負不明" };
const sampleFilter = () => ({ faction: S.faction, mode: S.mode });
// 實戰範例頁另外依敵方陣營篩（對手裡有該陣營的對局）
const replayFilter = () => ({ ...sampleFilter(), enemy: S.enemy });

// 圖示對照在 replays.json 的 icons[陣營][事件原名]（同名單位各陣營圖不同）
function timedSteps(events, faction, tagOf) {
  const icons = D.replays?.icons?.[faction] || {};
  return `<ol class="steps timed">${events.map((e) => {
    const tag = tagOf?.(e);
    return `<li${tag ? ' class="bgu"' : ""}><span class="t">${clock(e.t)}</span>${iconHtml(icons[e.name])}${tz(e.label ?? e.name)}${tag ? `<span class="bgtag">${esc(tag)}</span>` : ""}</li>`;
  }).join("")}</ol>`;
}

function gameCard(g) {
  const { replay: r, player: p } = g;
  const rank = D.replays.leaderboard?.find((x) => x.player_id === p.player_id);
  const build = playerBuildOrder(p);
  const bg = bgData(p.battlegroup, p.faction);
  const branchOf = (name) => bg?.branches?.find((br) => br.upgrades.some((u) => u.name_en?.toLowerCase() === name.toLowerCase()));
  const picks = (p.bg_picks || []).filter((e) => e.name.startsWith("Selects ")).map((e) => ({ ...e, label: e.name.slice(8) }));
  const chosenAt = picks.find((e) => / Battlegroup$/.test(e.label));
  const abilities = picks.filter((e) => e !== chosenAt);
  const uses = bgAbilityUses(p);
  return `<article class="card">
    <div class="row"><h3>${esc(p.name)}</h3>${rank ? `<span class="conf high" title="cohdb 預設排行榜（美軍 1v1）">美軍 1v1 榜第 ${rank.rank} 名</span>` : ""}
      <span class="score ${g.won === false ? "neg" : "pos"}">${SIDE_ZH[g.won]}</span>
      <span class="meta">對局當時 ELO ${num(p.elo)}・${esc(r.date)}・${esc(r.mode)}・${tz(r.map)}・${esc(r.duration)}・版本 ${esc(r.patch)}</span></div>
    <div class="meta">對手：${g.opponents.map((o) => `${FACTIONS[o.faction]} ${esc(o.name)}（${esc(bgName(o.battlegroup, o.faction))}）`).join("、")}</div>
    <p>戰鬥群：<b>${esc(bgName(p.battlegroup, p.faction))}</b>${chosenAt ? `（${clock(chosenAt.t)} 選定）` : ""}${p.archetype ? `・cohdb 把這場歸為 ${tz(p.archetype)}` : ""}</p>
    ${build.length ? `<div class="meta">出兵、建築與升級順序（前 ${Math.min(build.length, 30)} 步，共 ${build.length} 步；前面是遊戲時間。升級含全軍研發、碉堡與小型陣地、載具加裝）</div>${timedSteps(build.slice(0, 30), p.faction)}` : `<p class="meta">這場沒有出兵紀錄。</p>`}
    ${abilities.length ? `<div class="meta" style="margin-top:8px">戰鬥群科技樹解鎖順序（時間是在科技樹點選解鎖的時間；陣地、建築這類解鎖後還要另外蓋的，cohdb 不記實際蓋下去的時間。標籤是科技樹的哪一邊與這一步本身花的指揮點；上層要先點，會出現在前面）</div>${timedSteps(abilities, p.faction, (e) => {
      const br = branchOf(e.label);
      if (!br) return "";
      const cp = br.upgrades.find((u) => u.name_en?.toLowerCase() === e.label.toLowerCase())?.cp;
      return (br.name_zh || br.name_en) + (cp != null ? `・${cp} 指揮點` : "");
    })}` : ""}
    ${uses.length ? `<div class="meta" style="margin-top:8px">戰鬥群能力使用紀錄（呼叫空襲、偵察、空投等，每用一次一筆；前 ${Math.min(uses.length, 20)} 次，共 ${uses.length} 次）</div>${timedSteps(uses.slice(0, 20), p.faction)}` : ""}
    <p class="meta"><a href="${esc(r.url)}/builds" rel="noopener">在 cohdb 看這場的完整時間軸</a></p>
  </article>`;
}

function sampleNote(games) {
  const elos = games.map((g) => g.player.elo).filter(Boolean).sort((a, b) => a - b);
  const dates = games.map((g) => g.replay.date).sort();
  return games.length
    ? `共 ${num(games.length)} 人次，${esc(dates[0])} ～ ${esc(dates.at(-1))}，ELO 中位數 ${num(elos[Math.floor(elos.length / 2)])}。`
    : "";
}

function viewReplays() {
  if (!D.replays) return `<p class="empty">尚無實戰範例資料（site/data/replays.json）。</p>`;
  const all = sampleGames(D.replays.replays, replayFilter());
  const rows = sampleBattlegroups(D.replays.replays, replayFilter());
  const games = sampleGames(D.replays.replays, { ...replayFilter(), bg: S.bg || undefined }).filter((g) => !S.bg || g.player.battlegroup === S.bg);
  const SHOW = 40;
  const known = (D.gamedata?.battlegroups || []).filter((b) => b.faction === S.faction).map((b) => stripBg(b.cohdb_name || b.name_en));
  const unseen = known.filter((k) => !rows.some((x) => stripBg(x.bg) === k));
  return `<div class="card"><div class="row"><h3>${FACTIONS[S.faction]}・${MODES[S.mode]}${S.enemy ? `・對手有${FACTIONS[S.enemy]}` : ""}：高分對局裡帶了哪些戰鬥群</h3></div>
      <p class="meta">這是<b>抽樣</b>，不是全站統計：從 cohdb 排行榜前段玩家與他們團戰隊友、對手的最近對局抓來的。${sampleNote(all)}場數少的戰鬥群，勝敗只能當參考。</p>
      ${rows.length ? `<table><tr><th>戰鬥群</th><th class="num">出場</th><th class="num">勝–敗</th><th></th></tr>
        ${rows.map((x) => `<tr${(x.bg || "") === S.bg && S.bg ? ' style="font-weight:600"' : ""}><td>${esc(bgName(x.bg, S.faction))}</td><td class="num">${x.games}</td><td class="num">${x.wins}–${x.decided - x.wins}</td>
          <td>${x.bg ? `<button class="link" data-bg="${esc(x.bg)}">看這個戰鬥群怎麼開</button>` : ""}</td></tr>`).join("")}</table>` : `<p class="empty">這個條件下抽樣裡沒有對局。</p>`}
      ${unseen.length ? `<p class="meta">抽樣裡還沒出現：${unseen.map((k) => esc(bgName(k, S.faction))).join("、")}。</p>` : ""}
      ${S.bg ? `<p><button class="link" data-bg="">← 取消戰鬥群篩選，看全部</button></p>` : ""}</div>
    <h3 style="margin:18px 0 8px">${S.bg ? esc(bgName(S.bg, S.faction)) + "：" : ""}實際對局（新版本在前，同版本 ELO 高的在前${games.length > SHOW ? `，顯示前 ${SHOW} 場，共 ${games.length} 場` : `，共 ${games.length} 場`}）</h3>
    ${games.slice(0, SHOW).map(gameCard).join("") || `<p class="empty">沒有符合的對局。</p>`}`;
}

// 選了敵方陣營時：1v1 的陣營對陣勝率（全站統計）；其他模式沒有對陣統計
function matchupLine() {
  if (!S.enemy) return "";
  const r = S.mode === "1v1" ? D.matchstats?.matchups_1v1?.[S.band]?.[S.faction]?.[S.enemy] : null;
  const note = `下面的開局分數不分對手（cohdb 沒有分對手的開局統計），只有「先決定戰鬥群」那句是只算對上${FACTIONS[S.enemy]}的對局。`;
  return `<p class="meta">${r ? `${FACTIONS[S.faction]}對${FACTIONS[S.enemy]}（1v1、${BANDS[S.band]}）：勝率 ${pct(r.winrate)}，${num(r.games)} 場。` : ""}${note}</p>`;
}

function sampleBgLine() {
  if (!D.replays) return "";
  const rows = sampleBattlegroups(D.replays.replays, { ...sampleFilter(), enemy: S.enemy }).filter((x) => x.bg);
  const n = rows.reduce((s, x) => s + x.games, 0);
  const vs = S.enemy ? (S.mode === "1v1" ? "對" : "對手有") + FACTIONS[S.enemy] + "的" : "";
  if (!n) return S.enemy ? `<p>先決定戰鬥群：${MODES[S.mode]}的高分對局抽樣裡沒有${FACTIONS[S.faction]}${vs}對局。</p>` : "";
  return `<p>先決定戰鬥群：${MODES[S.mode]}${vs}高分對局抽樣（${num(n)} 人次）裡，${FACTIONS[S.faction]}最常帶
    ${rows.slice(0, 3).map((x) => `<button class="link" data-goto="replays" data-bg="${esc(x.bg)}"><b>${esc(bgName(x.bg, S.faction))}</b></button>（${x.games} 次，${x.wins} 勝 ${x.decided - x.wins} 敗）`).join("、")}。
    點名字看這些玩家帶它時實際怎麼出兵、戰鬥群先點哪一邊。<span class="meta">抽樣不是全站統計，場數少時勝敗只能當參考。</span></p>`;
}

const VIEWS = { advisor: viewAdvisor, replays: viewReplays, match: viewMatch, builds: viewBuilds, bg: viewBg, creators: viewCreators, squad: viewSquad, method: viewMethod };

function render() {
  document.body.dataset.tab = S.tab;
  for (const b of document.querySelectorAll("#tabs button")) b.setAttribute("aria-selected", b.dataset.tab === S.tab);
  $("#view").innerHTML = VIEWS[S.tab]();
  for (const b of document.querySelectorAll("#view [data-bg]")) {
    b.onclick = () => { S.bg = b.dataset.bg; if (b.dataset.goto) S.tab = b.dataset.goto; setupFilters(); render(); window.scrollTo(0, 0); };
  }
  for (const b of document.querySelectorAll("#view [data-sp]")) {
    b.onclick = () => { S.sp = b.dataset.sp; render(); $("#squad-list").scrollIntoView(); };
  }
  for (const b of document.querySelectorAll("#view [data-fold]")) {
    b.onclick = () => {
      const key = b.dataset.fold, open = !loadoutOpen.has(key);
      loadoutOpen[open ? "add" : "delete"](key);
      b.setAttribute("aria-expanded", open);
      b.closest("tr").classList.toggle("open", open);
      for (const tr of document.querySelectorAll("#view tr[data-parent]")) if (tr.dataset.parent === key) tr.hidden = !open;
    };
  }
  writeHash();
}

// 右上角「同步戰績」：用存在這個瀏覽器的 GitHub token 觸發只抓戰友資料的排程，部署完重新載入
function setupSync() {
  const btn = $("#sync"), msg = $("#sync-msg"), KEY = "coh3-sync-token";
  const LABEL = { dispatching: "送出中…", waiting: "排隊中…", queued: "排隊中…", in_progress: "同步中…" };
  const store = { get: () => { try { return localStorage.getItem(KEY); } catch { return null; } },
    set: v => { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch { /* 存不了就每次問 */ } } };
  btn.hidden = false;
  btn.onclick = async () => {
    let token = store.get();
    if (!token) {
      token = (prompt("第一次同步要貼上 GitHub token（只存在這個瀏覽器，不會上傳到別處）。\n\n到 GitHub → Settings → Developer settings → Fine-grained tokens 建一個：\nRepository 選 coh3-advisor，權限 Actions 設為 Read and write。") || "").trim();
      if (!token) return;
      store.set(token);
    }
    btn.disabled = true; msg.textContent = "";
    try {
      await syncSquad({ token, fetch: (u, o) => fetch(u, o), sleep: ms => new Promise(r => setTimeout(r, ms)),
        onState: s => { btn.textContent = LABEL[s] || "同步中…"; } });
      location.reload();
    } catch (e) {
      if (e.code === "auth") store.set(null); // 下次按會重新問
      msg.textContent = e.code === "auth" ? "token 無效或權限不足，再按一次重新輸入" : (e.message || "同步失敗");
      if (e.url) { const a = document.createElement("a"); a.href = e.url; a.rel = "noopener"; a.textContent = "看紀錄"; msg.append(" ", a); }
      btn.disabled = false; btn.textContent = "同步戰績";
    }
  };
}

async function main() {
  readHash();
  [D.cohdb, D.gamedata, D.matchstats, D.curated, D.i18n, D.replays] = await Promise.all(["cohdb", "gamedata", "matchstats", "curated", "i18n", "replays"].map(loadJson));
  const missing = Object.entries(D).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) { $("#warn").hidden = false; $("#warn").textContent = `部分資料未載入：${missing.join("、")}。相關分頁會顯示為空。`; }
  // 戰友對照是選用資料：沒有 squad.json 就不顯示分頁，也不算「資料未載入」
  D.squad = await loadJson("squad");
  D.squadUnits = D.squad && await loadJson("squad_units"); // 出場單位（cohdb）：沒有就只是少幾列
  $('#tabs [data-tab="squad"]').hidden = !D.squad;
  if (!D.squad && S.tab === "squad") S.tab = "advisor";
  if (D.squad) setupSync();
  $("#patch-line").textContent = headerLine(D) || "非官方 Company of Heroes 3 分析工具";
  for (const b of document.querySelectorAll("#tabs button")) b.onclick = () => { S.tab = b.dataset.tab; render(); };
  setupFilters();
  render();
}

main();
