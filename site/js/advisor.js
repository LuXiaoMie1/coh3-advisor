// 推薦引擎（純函式，無 DOM）。資料格式見 docs/schema.md。
// 方法：統計層取「最細且樣本足夠」的切片，向同陣營加權平均做貝氏收縮，
// 分數 = 收縮後勝率 − 陣營平均（百分點）；手工層只能加減最多 ±2 點並逐條列出理由。

export const MIN_SAMPLE = 30;
const ARCH_K = 50;   // archetype 收縮強度（虛擬場數）
const BG_K = 100;    // battlegroup 收縮強度
const BIAS_CAP = 2;

export function confidenceOf(games) {
  if (games >= 300) return "high";
  if (games >= 100) return "medium";
  if (games >= MIN_SAMPLE) return "low";
  return "none";
}

function fromRec(r) {
  if (!r || !r.games) return null;
  const wins = r.wins ?? Math.round(r.winrate * r.games);
  return { wins, games: r.games };
}

// 回傳 {wins, games, level: band|mode|all|none, fallbackReason?}
export function pickEvidence(arch, mode, band) {
  let fallbackReason;
  if (band && band !== "all") {
    const b = fromRec(arch.bands?.[mode]?.[band]);
    if (b && b.games >= MIN_SAMPLE) return { ...b, level: "band" };
    fallbackReason = "band-sample-small";
  }
  const m = fromRec(arch.modes?.[mode]);
  if (m && m.games >= MIN_SAMPLE) return { ...m, level: "mode", fallbackReason };
  const a = fromRec(arch.modes?.all);
  if (a && a.games >= MIN_SAMPLE) return { ...a, level: "all", fallbackReason: fallbackReason ?? "mode-sample-small" };
  return { wins: 0, games: 0, level: "none", fallbackReason: "no-data" };
}

const LEVEL_ZH = { band: "此模式＋此 ELO 區間", mode: "此模式全部 ELO", all: "全模式合計", none: "無資料" };

export function scoreArchetypes(cohdb, curated, { faction, mode, band }) {
  const list = (cohdb.archetypes || []).filter((a) => a.faction === faction);
  if (!list.length) return [];
  const ev = list.map((a) => [a, pickEvidence(a, mode, band)]);
  const W = ev.reduce((s, [, e]) => s + e.wins, 0);
  const N = ev.reduce((s, [, e]) => s + e.games, 0);
  const prior = N ? W / N : 0.5;

  return ev.map(([a, e]) => {
    const shrunk = (e.wins + ARCH_K * prior) / (e.games + ARCH_K);
    const cur = curated?.archetypes?.[a.slug];
    const curatedBias = cur?.bias ? Math.max(-BIAS_CAP, Math.min(BIAS_CAP, cur.bias)) : 0;
    const confidence = confidenceOf(e.games);
    const stat = confidence === "none" ? 0 : (shrunk - prior) * 100;
    const reasons = [
      `統計依據：${LEVEL_ZH[e.level]}，${e.games.toLocaleString()} 場` +
        (e.games ? `，原始勝率 ${(100 * e.wins / e.games).toFixed(1)}%` : ""),
    ];
    if (e.fallbackReason === "band-sample-small") reasons.push("此 ELO 區間樣本不足 30 場，改用較粗的切片");
    if (confidence === "none") reasons.push("樣本不足，不計入統計分數");
    if (curatedBias) reasons.push(`手工調整 ${curatedBias > 0 ? "+" : ""}${curatedBias} 點：${cur.note_zh || ""}`);
    return {
      slug: a.slug, name: a.name, archetype: a, evidence: e, prior, shrunk,
      confidence, curatedBias, score: stat + curatedBias, reasons,
    };
  }).sort((x, y) => y.score - x.score || y.evidence.games - x.evidence.games);
}

// 高勝率變體：cohdb 把「開局＋明確後續」另外歸成變體，只有全模式數字，所以只跟基本類型的全模式勝率比。
// base＝該陣營全模式勝率最高的基本類型；list＝場數 ≥ minGames 且勝率高於 base 的變體，勝率高的在前。
export function strongVariants(cohdb, faction, { minGames = 300, max = 3 } = {}) {
  const base = (cohdb.archetypes || [])
    .filter((a) => a.faction === faction && a.modes?.all?.games >= minGames)
    .sort((a, b) => b.modes.all.winrate - a.modes.all.winrate)[0] ?? null;
  if (!base) return { base, list: [] };
  const list = (cohdb.index_variants || [])
    .filter((v) => v.faction === faction && v.games >= minGames)
    .map((v) => ({ ...v, winrate: v.wins / v.games }))
    .filter((v) => v.winrate > base.modes.all.winrate)
    .sort((a, b) => b.winrate - a.winrate)
    .slice(0, max);
  return { base, list };
}

// 某陣營「戰鬥群專屬單位／能力」的英文名（小寫）→ 戰鬥群名（與 cohdb battlegroups[].name 同一套）。
// 只做完全同名比對：對不到不代表一定是基本單位（名稱寫法不同時會漏），但對到的不會錯標。
export function bgUnitIndex(gamedata, faction) {
  const idx = new Map();
  for (const b of gamedata?.battlegroups || []) {
    if (b.faction !== faction) continue;
    for (const br of b.branches || []) {
      for (const u of br.upgrades || []) {
        if (u.name_en) idx.set(u.name_en.toLowerCase(), b.cohdb_name || b.name_en);
      }
    }
  }
  return idx;
}

// 某陣營戰鬥群專屬單位／能力的英文名（小寫）→ {cp: 本身點數, total: 連同必須先解鎖的上層、最少累計點數（未知為 null）}；資料沒有點數的不收。
export function bgCpIndex(gamedata, faction) {
  const idx = new Map();
  for (const b of gamedata?.battlegroups || []) {
    if (b.faction !== faction) continue;
    for (const br of b.branches || []) {
      for (const u of br.upgrades || []) {
        if (u.name_en && u.cp != null) idx.set(u.name_en.toLowerCase(), { cp: u.cp, total: u.cp_total ?? null });
      }
    }
  }
  return idx;
}

// 一串開局步驟用到哪些戰鬥群：[{bg, units:[步驟英文名]}]，依首次出現的順序，不重複。
export function requiredBattlegroups(index, steps) {
  const out = [];
  for (const s of steps || []) {
    const bg = index.get(String(s.name).toLowerCase());
    if (!bg) continue;
    let g = out.find((x) => x.bg === bg);
    if (!g) out.push((g = { bg, units: [] }));
    if (!g.units.includes(s.name)) g.units.push(s.name);
  }
  return out;
}

// ---- 實戰範例（site/data/replays.json：高名次玩家近期對局的「抽樣」，不是全站統計） ----
const ALLIES = new Set(["usf", "british"]);
const sideOf = (faction) => (ALLIES.has(faction) ? "allies" : "axis");

// 版本號逐段比數字（"3.0.10" 比 "3.0.6" 新）；沒有版本的排最後。
function cmpPatch(a, b) {
  const x = String(a || "0").split("."), y = String(b || "0").split(".");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0);
    if (d) return d;
  }
  return 0;
}

// 頁首那一行：遊戲版本取各來源裡最新的（cohdb 開局統計、coh3-data、實戰範例的對局），
// 資料更新取各來源最晚的擷取日；開局統計還停在舊版本時註明。完全沒有資料回傳 ""。
export function headerLine({ cohdb, gamedata, matchstats, replays } = {}) {
  const patches = [cohdb?.meta?.patch, gamedata?.meta?.patch, ...(replays?.replays || []).map((r) => r.patch)].filter(Boolean);
  if (!patches.length) return "";
  const latest = patches.reduce((a, b) => (cmpPatch(b, a) > 0 ? b : a));
  const day = [cohdb?.meta?.retrieved_at, gamedata?.meta?.retrieved_at, matchstats?.meta?.retrieved_at, replays?.generated_at]
    .filter(Boolean).map((t) => String(t).slice(0, 10)).sort().pop();
  const stale = cohdb?.meta?.patch && cmpPatch(cohdb.meta.patch, latest) < 0 ? `・開局統計仍是 ${cohdb.meta.patch}` : "";
  return `遊戲版本 ${latest}${day ? `・資料更新 ${day}` : ""}${stale}`;
}

// 某陣營在某模式的每一個「玩家×對局」（enemy：只留對手裡有該陣營的對局）：[{replay, player, won(true|false|null), opponents}]，新版本在前，同版本 ELO 高的在前。
// bg 傳戰鬥群名（與 replay 內 players[].battlegroup 同一套）時只留帶那個戰鬥群的。
export function sampleGames(replays, { faction, mode, bg, enemy }) {
  const out = [];
  for (const r of replays || []) {
    if (mode && mode !== "all" && r.mode !== mode) continue;
    for (const p of r.players || []) {
      if (p.faction !== faction) continue;
      if (bg !== undefined && bg !== "" && p.battlegroup !== bg) continue;
      const side = sideOf(p.faction);
      const opponents = r.players.filter((q) => sideOf(q.faction) !== side);
      if (enemy && !opponents.some((q) => q.faction === enemy)) continue;
      out.push({ replay: r, player: p, won: r.victor ? r.victor === side : null, opponents });
    }
  }
  return out.sort((a, b) => cmpPatch(b.replay.patch, a.replay.patch) || (b.player.elo || 0) - (a.player.elo || 0) || String(b.replay.date).localeCompare(String(a.replay.date)));
}

// 抽樣內各戰鬥群的出場數；wins／decided 只算有勝負紀錄的對局。出場多的在前。
export function sampleBattlegroups(replays, { faction, mode, enemy }) {
  const by = new Map();
  for (const g of sampleGames(replays, { faction, mode, enemy })) {
    const k = g.player.battlegroup ?? null;
    if (!by.has(k)) by.set(k, { bg: k, games: 0, wins: 0, decided: 0 });
    const row = by.get(k);
    row.games += 1;
    if (g.won !== null) { row.decided += 1; row.wins += g.won ? 1 : 0; }
  }
  return [...by.values()].sort((a, b) => b.games - a.games);
}

// 抽樣戰鬥群（sampleBattlegroups 的結果）依勝率排序：分出勝負 ≥ minDecided 場的進排名，其餘另列。
export function rankSampleWinrates(rows, minDecided = 5) {
  const withRate = rows.map((r) => ({ ...r, winrate: r.decided ? r.wins / r.decided : null, confidence: confidenceOf(r.decided) }));
  return {
    ranked: withRate.filter((r) => r.decided >= minDecided).sort((a, b) => b.winrate - a.winrate || b.decided - a.decided),
    few: withRate.filter((r) => r.decided < minDecided),
  };
}

// 每個陣營只能有一座的科技建築：cohdb 會把取消後重新放置記成第二筆，只留第一次
const UNIQUE_BUILDINGS = new Set([
  "Construct Barracks", "Construct Weapon Support Center", "Construct Motor Pool", "Construct Tank Depot",
  "Construct Section Command Post", "Construct Platoon Command Post", "Construct Company Command Post",
  "Construct Infanterie Kompanie", "Construct Panzergrenadier Kompanie", "Construct Luftwaffe Kompanie", "Construct Panzer Kompanie",
  "Construct Light Support Kompanie", "Construct Mechanized Kompanie", "Construct Panzerarmee Kommand",
]);

// 實戰範例一位玩家的出兵、建築與升級順序：單位＋建築＋cohdb 的整個「升級」列，依時間排；label＝去掉 "Construct " 的顯示名。
// 「升級」列是混的：全軍研發（手榴彈、BAR）、碉堡與小型陣地、載具加裝、部分主動技能，全部照列。
export function playerBuildOrder(p) {
  const seen = new Set();
  const builds = [...(p.structures || []), ...(p.upgrades || [])]
    .sort((a, b) => a.t - b.t)
    .filter((e) => !UNIQUE_BUILDINGS.has(e.name) || (!seen.has(e.name) && seen.add(e.name)))
    .map((e) => (e.name.startsWith("Construct ") ? { ...e, label: e.name.slice(10) } : e));
  return [...(p.units || []), ...builds].sort((a, b) => a.t - b.t);
}

// 一串開局步驟各自「在抽樣對局裡幾秒做到」：同名步驟第 k 次出現對第 k 次（第三班步兵看第三班的時間）。
// 回傳與 steps 等長：{fastest, median, games}（秒；games＝有做到這一步的玩家場數），少於 minGames 場為 null。
// 戰鬥群能力的實際使用（呼叫空襲、空投…每用一次一筆）：戰鬥群列裡不是「Selects」解鎖、也不是斷線標記的事件
export function bgAbilityUses(p) {
  return (p.bg_picks || []).filter((e) => !e.name.startsWith("Selects ") && e.name !== "Player dropped").sort((a, b) => a.t - b.t);
}

// archetype：只算 cohdb 歸在這個開局類型的玩家（標籤是「類型」或「類型 — 後續」）；不給就算全部。
// after：這串步驟接在哪一串之後（常見後續接在開局之後）：每位玩家只算他做完那一串最後一步之後的事件。
export function stepTimings(replays, { faction, mode, archetype, after }, steps, minGames = 3) {
  const ofType = ({ player: p }) => !archetype || p.archetype === archetype || String(p.archetype || "").startsWith(archetype + " — ");
  const games = sampleGames(replays, { faction, mode }).filter(ofType).map(({ player: p }) => {
    const byName = new Map();
    for (const e of [...(p.units || []), ...(p.structures || []), ...(p.upgrades || [])].sort((a, b) => a.t - b.t)) {
      if (!byName.has(e.name)) byName.set(e.name, []);
      byName.get(e.name).push(e.t);
    }
    return byName;
  });
  if (after?.length) {
    const upto = new Map();
    const prior = after.map((s) => { const k = upto.get(s.name) || 0; upto.set(s.name, k + 1); return [s.name, k]; });
    for (const g of games) {
      const cut = Math.max(-1, ...prior.map(([name, k]) => g.get(name)?.[k] ?? -1));
      for (const [name, ts] of g) g.set(name, ts.filter((t) => t > cut));
    }
  }
  const seen = new Map();
  return (steps || []).map((s) => {
    const k = seen.get(s.name) || 0;
    seen.set(s.name, k + 1);
    const ts = games.map((g) => g.get(s.name)?.[k]).filter((t) => t !== undefined).sort((a, b) => a - b);
    if (!ts.length || ts.length < minGames) return null;
    return { fastest: ts[0], median: ts[Math.floor((ts.length - 1) / 2)], games: ts.length };
  });
}

export function rankBattlegroups(cohdb, faction) {
  const list = (cohdb.battlegroups || []).filter((b) => b.faction === faction);
  const W = list.reduce((s, b) => s + b.wins, 0);
  const N = list.reduce((s, b) => s + b.games, 0);
  const prior = N ? W / N : 0.5;
  return list.map((b) => {
    const shrunk = (b.wins + BG_K * prior) / (b.games + BG_K);
    const confidence = confidenceOf(b.games);
    return { ...b, prior, shrunk, confidence, score: confidence === "none" ? 0 : (shrunk - prior) * 100 };
  }).sort((x, y) =>
    (x.confidence === "none") - (y.confidence === "none") || y.score - x.score || y.games - x.games);
}

// ---- 戰友對照（site/data/squad.json：幾位固定隊友的對戰紀錄） ----
// 隊友中某項數值「唯一」最低（或最高）的人；並列就不算任何人墊底。
function extremeMate(mates, key, sign) {
  const xs = Object.values(mates).map((p) => [p.id, sign * p[key]]).sort((a, b) => a[1] - b[1]);
  return xs.length > 1 && xs[0][1] < xs[1][1] ? xs[0][0] : null;
}

// 隊友同隊的對局，新的在前：[{match, team(該隊全部玩家，含路人), mates{id: 玩家}, win, bottom{dmg, deaths}, top{dmg}}]
// kind: "pvp"｜"ai"｜"all"；together: "all"（全員同隊）｜"anyN"（至少 N 人同隊；any1＝連各自單獨打的也算）；result: ""｜"win"｜"loss"；since: 只算這個時間（unix 秒）之後開始的對局，0＝不限
export function squadGames(squad, { kind = "pvp", together = "all", result = "", since = 0 } = {}) {
  const out = [];
  const need = together === "all" ? squad?.players?.length || 0 : Number(together.slice(3));
  for (const match of squad?.matches || []) {
    if (kind !== "all" && match.kind !== kind) continue;
    if (match.start < since) continue;
    const byTeam = new Map();
    for (const p of match.players) if (p.id != null) byTeam.set(p.team, [...(byTeam.get(p.team) || []), p]);
    const mine = [...byTeam.values()].sort((a, b) => b.length - a.length)[0] || [];
    if (!mine.length || mine.length < need) continue;
    const win = mine[0].win;
    if (result && win !== (result === "win")) continue;
    const mates = Object.fromEntries(mine.map((p) => [p.id, p]));
    out.push({
      match, team: match.players.filter((p) => p.team === mine[0].team), mates, win,
      bottom: { dmg: extremeMate(mates, "dmg", 1), deaths: extremeMate(mates, "deaths", -1) },
      top: { dmg: extremeMate(mates, "dmg", -1) },
    });
  }
  return out.sort((a, b) => b.match.start - a.match.start);
}

const SQUAD_AVG = ["dmg", "kills", "deaths", "sqkill", "sqlost", "vkill", "vlost", "pcap", "plost"];
// 每位隊友一列：場數、勝場、各項每場平均、kd、apm、佔全隊傷害 share 與「平均分攤」fair、傷害墊底與陣亡最多的次數
// cohdb 的單位名稱分類。火炮＝榴彈砲、火箭炮、自走炮、重迫擊炮（一般迫擊炮與步兵砲不算）；
// 載具含自走炮與 DAK 的「機械化群／突擊群」（一次呼叫算一台）。「Anti-tank」的 t 是小寫，不會被當成 Tank。
const ARTY_RE = /Howitzer|Self-propelled Artillery|Rocket Launcher|Walking Stuka|Whizbang|Land Mattress|Scott SPG|Heavy Mortar/;
const VEHICLE_RE = /Tank\b|Sherman|Carrier|\bCar\b|Truck|Half-track|Assault Gun|Self-propelled|Motor Carriage|Vehicle|Weasel|Scott SPG|Walking Stuka|Brummbär|Flakpanzer|panzerwagen|Motorcycle|Tractor|Mechanized Group|Assault Group/;
export const isArtillery = (name) => ARTY_RE.test(name);
export const isVehicle = (name) => VEHICLE_RE.test(name);
const countUnits = (units, pred) => Object.entries(units || {}).reduce((s, [name, n]) => s + (pred(name) ? n : 0), 0);

// units：squad_units.json 的 matches（{對局 id: {players: {玩家 id: {units, uses}}}}），沒有就不算出場單位
export function squadSummary(games, players, units = null) {
  return players.map(({ id, name }) => {
    const mine = games.filter((g) => g.mates[id]);
    const sum = (f) => mine.reduce((s, g) => s + f(g), 0);
    const n = mine.length;
    const row = { id, name, games: n, wins: mine.filter((g) => g.win).length };
    for (const k of SQUAD_AVG) row[k] = n ? sum((g) => g.mates[id][k]) / n : null;
    const deaths = sum((g) => g.mates[id].deaths), minutes = sum((g) => g.match.duration) / 60;
    const teamDmg = sum((g) => g.team.reduce((s, p) => s + p.dmg, 0));
    row.kd = deaths ? sum((g) => g.mates[id].kills) / deaths : null;
    row.apm = minutes ? sum((g) => g.mates[id].cmds) / minutes : null;
    row.share = teamDmg ? sum((g) => g.mates[id].dmg) / teamDmg : null;
    const capped = sum((g) => g.mates[id].pcap);
    row.lostRate = capped ? sum((g) => g.mates[id].plost) / capped : null; // 每佔一個點丟幾個
    row.fair = n ? sum((g) => 1 / g.team.length) / n : null;
    row.bottomDmg = mine.filter((g) => g.bottom.dmg === id).length;
    row.bottomDeaths = mine.filter((g) => g.bottom.deaths === id).length;
    // 2026-12-15 才開始存的欄位：只平均有這些欄位的對局
    const ext = mine.filter((g) => g.mates[id].vprod != null);
    row.ext = ext.length;
    for (const k of SQUAD_EXT) row[k] = ext.length ? ext.reduce((s, g) => s + (g.mates[id][k] || 0), 0) / ext.length : null;
    // 損失相對產量（只能用有產量欄位的對局）：每造一班賠幾班。載具另外用 cohdb 的出場單位算，才能排除有炮位的場次
    const extSum = (k) => ext.reduce((s, g) => s + (g.mates[id][k] || 0), 0);
    row.sqLostRate = extSum("sqprod") ? extSum("sqlost") / extSum("sqprod") : null;
    // 出場單位（cohdb，含戰鬥群呼叫進場的）：只算有紀錄的對局，場數在 rep
    const rep = mine.map((g) => [g, units?.[g.match.id]?.players?.[id]?.units, units?.[g.match.id]?.players?.[id]?.emp?.length > 0]).filter(([, u]) => u);
    // 點了炮位類戰鬥群項目的對局，結算的「損失載具」會混進被拆的炮位，所以載具損失比例不算這些場次
    const clean = rep.filter(([, , emp]) => !emp);
    const fielded = clean.reduce((s, [, u]) => s + countUnits(u, isVehicle), 0);
    row.rep = rep.length;
    row.arty = rep.length ? rep.reduce((s, [, u]) => s + countUnits(u, isArtillery), 0) / rep.length : null;
    row.veh = rep.length ? rep.reduce((s, [, u]) => s + countUnits(u, isVehicle), 0) / rep.length : null;
    row.vLostRate = fielded ? clean.reduce((s, [g]) => s + g.mates[id].vlost, 0) / fielded : null; // 每出一台載具賠幾台
    row.emp = rep.length ? rep.filter(([, , emp]) => emp).length / rep.length : null; // 有點炮位的場次比例
    return row;
  });
}

// 各陣營、各戰鬥群的成績，人次多的在前：
// [{faction, total, cells{玩家 id: 成績}, bgs: [{bg, total, cells}]}]；成績＝{games, decided, wins, winrate, dmg, share, kd}，total 是所有戰友合計（人次）
// bg：戰鬥群名稱｜null（整場沒選）｜undefined（cohdb 沒有這場的紀錄，固定排最後）；勝負不明的對局不算進勝率
export function squadLoadouts(games, units = null) {
  const plays = games.flatMap((g) => Object.values(g.mates).map((p) => ({ g, p, bg: units?.[g.match.id]?.players?.[p.id]?.bg })));
  const stat = (xs) => {
    const sum = (f) => xs.reduce((s, x) => s + f(x), 0);
    const decided = xs.filter((x) => x.p.win != null).length, wins = xs.filter((x) => x.p.win).length;
    const teamDmg = sum((x) => x.g.team.reduce((s, p) => s + p.dmg, 0)), deaths = sum((x) => x.p.deaths);
    return { games: xs.length, decided, wins, winrate: decided ? wins / decided : null, dmg: sum((x) => x.p.dmg) / xs.length,
      share: teamDmg ? sum((x) => x.p.dmg) / teamDmg : null, kd: deaths ? sum((x) => x.p.kills) / deaths : null };
  };
  const groupBy = (xs, f) => {
    const by = new Map();
    for (const x of xs) by.set(f(x), [...(by.get(f(x)) || []), x]);
    return [...by].sort((a, b) => b[1].length - a[1].length);
  };
  const row = (xs) => ({ total: stat(xs), cells: Object.fromEntries(groupBy(xs, (x) => x.p.id).map(([id, ys]) => [id, stat(ys)])) });
  return groupBy(plays, (x) => x.p.faction).map(([faction, xs]) => ({
    faction, ...row(xs),
    bgs: groupBy(xs, (x) => x.bg).sort((a, b) => (a[0] === undefined) - (b[0] === undefined)).map(([bg, ys]) => ({ bg, ...row(ys) })),
  }));
}

// 稱號：[key, squadSummary 的欄位, 比最高(1)或最低(-1), 稱號, 說明, 好壞（"good"｜"bad"｜""）]
export const SQUAD_TAGS = [
  ["tank", "veh", 1, "鐵罐頭成癮", "每場出場的載具（含呼叫進場）最多", ""],
  ["arty", "arty", 1, "洗地狂魔", "每場出的火炮（榴彈砲、火箭炮、自走炮）最多", ""],
  ["inf", "sqprod", 1, "人海戰術", "每場造的小隊最多", ""],
  ["build", "bprod", 1, "蓋房仔", "每場蓋的建築最多", ""],
  ["abil", "abil", 1, "技能按到抽筋", "每場放的技能最多", ""],
  ["cabil", "cabil", 1, "呼叫支援成癮", "每場用的指揮官技能最多", ""],
  ["rein", "rein", 1, "補兵補到破產", "每場補員人數最多", "bad"],
  ["carry", "share", 1, "全隊的爹", "佔全隊傷害最高", "good"],
  ["leech", "share", -1, "專業混分", "佔全隊傷害最低", "bad"],
  ["kills", "kills", 1, "絞肉機", "每場擊殺最多", "good"],
  ["deaths", "kd", -1, "送頭王", "殺／亡比最低", "bad"],
  ["sqkill", "sqkill", 1, "滅班專家", "每場殲滅的小隊最多", "good"],
  ["sqlost", "sqLostRate", 1, "整班整班送", "損失的小隊相對造的小隊比例最高", "bad"],
  ["vkill", "vkill", 1, "拆車工", "每場擊毀的載具最多", "good"],
  ["vlost", "vLostRate", 1, "廢鐵回收商", "損失的載具相對出場的載具比例最高（不算有點炮位的場次）", "bad"],
  ["emp", "emp", 1, "炮位仔", "點炮位、碉堡類戰鬥群項目的場次比例最高", ""],
  ["cap", "pcap", 1, "插旗狂魔", "每場佔的點最多", "good"],
  ["lose", "lostRate", 1, "漏點大王", "丟的點相對佔的點比例最高", "bad"],
  ["apmhi", "apm", 1, "手速怪", "每分鐘操作數最高", "good"],
  ["apmlo", "apm", -1, "夢遊中", "每分鐘操作數最低", "bad"],
];
const SQUAD_EXT = ["vprod", "sqprod", "bprod", "abil", "cabil", "rein"];
const SQUAD_EXT_FIELDS = [...SQUAD_EXT, "sqLostRate"]; // 這些稱號看 ext 場數夠不夠
const SQUAD_REP_FIELDS = ["veh", "arty", "vLostRate", "emp"]; // 這些看 rep（有 cohdb 單位紀錄的場數）

// 每位戰友的稱號 {id: [{key, label, tip, tone, lead}]}：某項「唯一」第一，且領先第二名至少 lead（比例）才給；
// 場數不到 minGames 的人不參加比較；每人最多 max 個，領先幅度大的優先。
export function squadTags(rows, { minGames = 5, lead = 0.15, max = 3 } = {}) {
  const out = Object.fromEntries(rows.map((r) => [r.id, []]));
  for (const [key, field, sign, label, tip, tone] of SQUAD_TAGS) {
    const xs = rows.filter((r) => (SQUAD_REP_FIELDS.includes(field) ? r.rep : SQUAD_EXT_FIELDS.includes(field) ? r.ext : r.games) >= minGames && r[field] != null)
      .sort((a, b) => sign * (b[field] - a[field]));
    if (xs.length < 2) continue;
    const first = xs[0][field], second = xs[1][field];
    if (first === second) continue;
    const gap = second ? Math.abs(first - second) / Math.abs(second) : Infinity;
    if (gap >= lead) out[xs[0].id].push({ key, label, tip, tone, lead: gap });
  }
  for (const id of Object.keys(out)) out[id] = out[id].sort((a, b) => b.lead - a.lead).slice(0, max);
  return out;
}
