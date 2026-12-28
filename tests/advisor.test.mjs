import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pickEvidence, confidenceOf, scoreArchetypes, rankBattlegroups,
  bgUnitIndex, requiredBattlegroups, sampleGames, sampleBattlegroups, stepTimings, bgCpIndex, rankSampleWinrates,
  playerBuildOrder, bgAbilityUses, headerLine, squadGames, squadSummary, squadLoadouts, squadTags, isArtillery, isVehicle, strongVariants,
} from "../site/js/advisor.js";

const rec = (wins, losses) => ({ wins, losses, games: wins + losses, winrate: wins / (wins + losses) });

const A = {
  faction: "usf", slug: "americans/a", name: "A",
  modes: { all: rec(600, 400), "1v1": rec(60, 40), "2v2": rec(10, 10) },
  bands: { "1v1": { "1800+": { winrate: 0.7, games: 200 }, lt1000: { winrate: 0.9, games: 10 } } },
};
const B = {
  faction: "usf", slug: "americans/b", name: "B",
  modes: { all: rec(450, 550), "1v1": rec(45, 55), "2v2": rec(500, 500) },
  bands: { "1v1": { "1800+": { winrate: 0.4, games: 200 } } },
};
const G = { faction: "wehrmacht", slug: "germans/g", name: "G", modes: { all: rec(1, 1) }, bands: {} };
const cohdb = { archetypes: [A, B, G], battlegroups: [] };

test("pickEvidence uses band slice when it has >=30 games", () => {
  const ev = pickEvidence(A, "1v1", "1800+");
  assert.equal(ev.level, "band");
  assert.equal(ev.games, 200);
  assert.equal(ev.wins, 140);
});

test("pickEvidence falls back to mode when band sample < 30", () => {
  const ev = pickEvidence(A, "1v1", "lt1000");
  assert.equal(ev.level, "mode");
  assert.equal(ev.games, 100);
  assert.equal(ev.fallbackReason, "band-sample-small");
});

test("pickEvidence falls back to all modes when mode sample < 30", () => {
  const ev = pickEvidence(A, "2v2", "all");
  assert.equal(ev.level, "all");
  assert.equal(ev.games, 1000);
});

test("confidenceOf thresholds", () => {
  assert.equal(confidenceOf(300), "high");
  assert.equal(confidenceOf(299), "medium");
  assert.equal(confidenceOf(100), "medium");
  assert.equal(confidenceOf(99), "low");
  assert.equal(confidenceOf(30), "low");
  assert.equal(confidenceOf(29), "none");
});

test("scoreArchetypes ranks only the chosen faction and orders by shrunk edge", () => {
  const r = scoreArchetypes(cohdb, null, { faction: "usf", mode: "1v1", band: "1800+" });
  assert.deepEqual(r.map((x) => x.slug), ["americans/a", "americans/b"]);
  // pooled prior = (140+80)/(400) = 0.55 ; A shrunk = (140 + 50*0.55)/(250) = 0.67
  assert.ok(Math.abs(r[0].shrunk - 0.67) < 1e-9);
  assert.ok(Math.abs(r[0].score - 12) < 1e-9); // (0.67-0.55)*100
  assert.equal(r[0].confidence, "medium");
});

test("curated bias is bounded to +-2 points and reported as a reason", () => {
  const curated = { archetypes: { "americans/b": { bias: 50, note_zh: "x" } } };
  const r = scoreArchetypes(cohdb, curated, { faction: "usf", mode: "1v1", band: "1800+" });
  const b = r.find((x) => x.slug === "americans/b");
  assert.equal(b.curatedBias, 2);
  assert.ok(b.reasons.some((s) => s.includes("手工")));
});

test("rankBattlegroups excludes other factions and shrinks small samples toward faction mean", () => {
  const data = { battlegroups: [
    { faction: "usf", name: "Big", wins: 600, losses: 400, games: 1000, winrate: 0.6 },
    { faction: "usf", name: "Tiny", wins: 9, losses: 1, games: 10, winrate: 0.9 },
    { faction: "dak", name: "Other", wins: 1, losses: 0, games: 1, winrate: 1 },
  ] };
  const r = rankBattlegroups(data, "usf");
  assert.deepEqual(r.map((x) => x.name), ["Big", "Tiny"]);
  assert.equal(r[1].confidence, "none");
});

const gamedata = { battlegroups: [
  { faction: "usf", name_en: "Special Operations Battlegroup", cohdb_name: "Special Operations Battlegroup", branches: [
    { upgrades: [{ id: "w", name_en: "M29 Weasel Recon Vehicle", cp: null }, { id: "x", name_en: null, cp: 2 }] },
  ] },
  { faction: "usf", name_en: "Airborne Battlegroup", cohdb_name: "Airborne Battlegroup", branches: [
    { upgrades: [{ id: "p", name_en: "Paratrooper Squad Paradrop", cp: 1 }] },
  ] },
  { faction: "wehrmacht", name_en: "Mechanized Battlegroup", cohdb_name: "Mechanized Battlegroup", branches: [
    { upgrades: [{ id: "r", name_en: "8 Rad Armored Car", cp: 2, cp_total: 4 }] },
  ] },
] };

test("bgUnitIndex maps a battlegroup unit name to its battlegroup, ignoring case", () => {
  const idx = bgUnitIndex(gamedata, "usf");
  assert.equal(idx.get("m29 weasel recon vehicle"), "Special Operations Battlegroup");
  assert.equal(idx.size, 2); // name_en 為 null 的升級不收
});

test("bgUnitIndex keeps factions apart: DAK's base 8 Rad is not a Wehrmacht battlegroup unit", () => {
  assert.equal(bgUnitIndex(gamedata, "dak").has("8 rad armored car"), false);
  assert.equal(bgUnitIndex(gamedata, "wehrmacht").get("8 rad armored car"), "Mechanized Battlegroup");
});

test("requiredBattlegroups lists each battlegroup once, in step order, with its distinct units", () => {
  const steps = [
    { name: "Riflemen Squad" }, { name: "Paratrooper Squad Paradrop" },
    { name: "M29 Weasel Recon Vehicle" }, { name: "Paratrooper Squad Paradrop" },
  ];
  assert.deepEqual(requiredBattlegroups(bgUnitIndex(gamedata, "usf"), steps), [
    { bg: "Airborne Battlegroup", units: ["Paratrooper Squad Paradrop"] },
    { bg: "Special Operations Battlegroup", units: ["M29 Weasel Recon Vehicle"] },
  ]);
});

test("requiredBattlegroups is empty when every step is a base-roster unit", () => {
  assert.deepEqual(requiredBattlegroups(bgUnitIndex(gamedata, "usf"), [{ name: "Riflemen Squad" }]), []);
  assert.deepEqual(requiredBattlegroups(bgUnitIndex(null, "usf"), undefined), []);
});

const P = (id, faction, elo, battlegroup) => ({ player_id: id, name: "p" + id, faction, elo, battlegroup });
const sample = [
  { replay_id: 1, mode: "1v1", date: "2026-12-01", victor: "axis",
    players: [P(1, "usf", 2100, "Airborne"), P(2, "wehrmacht", 2000, "Terror")] },
  { replay_id: 2, mode: "1v1", date: "2026-12-02", victor: "allies",
    players: [P(1, "usf", 1900, "Airborne"), P(3, "dak", 1800, null)] },
  { replay_id: 3, mode: "4v4", date: "2026-12-02", victor: "allies",
    players: [P(4, "usf", 1500, "Armored"), P(5, "british", 1400, "Heavy Armor"), P(6, "wehrmacht", 1450, "Terror")] },
  { replay_id: 4, mode: "1v1", date: "2026-12-02", victor: null,
    players: [P(7, "usf", 2200, "Special Operations"), P(2, "wehrmacht", 2000, "Terror")] },
];

test("sampleGames lists one entry per player of the faction in that mode, newest patch then highest ELO first", () => {
  const g = sampleGames(sample, { faction: "usf", mode: "1v1" });
  assert.deepEqual(g.map((x) => [x.replay.replay_id, x.player.player_id, x.won]), [[4, 7, null], [1, 1, false], [2, 1, true]]);
  assert.deepEqual(g[1].opponents.map((p) => p.player_id), [2]);
});

test("sampleGames puts the newest patch first, then highest ELO within a patch", () => {
  const g = (id, patch, elo) => ({ replay_id: id, mode: "1v1", date: "2026-12-01", patch, victor: null, players: [P(id, "usf", elo, null)] });
  const got = sampleGames([g(1, "3.0.2", 2400), g(2, "3.0.6", 1500), g(3, "3.0.10", 1400), g(4, "3.0.6", 1900), g(5, undefined, 2600)], { faction: "usf", mode: "1v1" });
  assert.deepEqual(got.map((x) => x.replay.replay_id), [3, 4, 2, 1, 5]);
});

test("sampleGames: mode 'all' keeps every mode, bg narrows to one battlegroup, opponents exclude allies", () => {
  assert.equal(sampleGames(sample, { faction: "usf", mode: "all" }).length, 4);
  const g = sampleGames(sample, { faction: "usf", mode: "all", bg: "Armored" });
  assert.deepEqual(g.map((x) => x.replay.replay_id), [3]);
  assert.deepEqual(g[0].opponents.map((p) => p.player_id), [6]);
});

test("sampleBattlegroups counts appearances and decided wins per battlegroup, most played first", () => {
  assert.deepEqual(sampleBattlegroups(sample, { faction: "usf", mode: "1v1" }), [
    { bg: "Airborne", games: 2, wins: 1, decided: 2 },
    { bg: "Special Operations", games: 1, wins: 0, decided: 0 },
  ]);
  assert.deepEqual(sampleBattlegroups(sample, { faction: "dak", mode: "1v1" }), [{ bg: null, games: 1, wins: 0, decided: 1 }]);
});

test("sampleGames/sampleBattlegroups: enemy keeps only games where an opponent plays that faction", () => {
  assert.deepEqual(sampleGames(sample, { faction: "usf", mode: "1v1", enemy: "wehrmacht" }).map((x) => x.replay.replay_id), [4, 1]);
  assert.deepEqual(sampleBattlegroups(sample, { faction: "usf", mode: "all", enemy: "dak" }), [
    { bg: "Airborne", games: 1, wins: 1, decided: 1 },
  ]);
  assert.equal(sampleGames(sample, { faction: "usf", mode: "1v1", enemy: "" }).length, 3);
});

test("scoreArchetypes returns empty list for faction without data", () => {
  assert.deepEqual(scoreArchetypes({ archetypes: [] }, null, { faction: "dak", mode: "all", band: "all" }), []);
});

const timed = (faction, mode, units, extra = {}) => ({
  mode, players: [{ faction, units: units.map(([t, name]) => ({ t, name })), ...extra }],
});

test("stepTimings gives fastest and median time of the k-th occurrence of each step", () => {
  const replays = [
    timed("wehrmacht", "1v1", [[40, "Grenadier Squad"], [100, "Grenadier Squad"]],
      { structures: [{ t: 10, name: "Construct Infanterie Kompanie" }] }),
    timed("wehrmacht", "1v1", [[30, "Grenadier Squad"], [130, "Grenadier Squad"]],
      { upgrades: [{ t: 200, name: "Infanterie Officer Quarters" }] }),
    timed("wehrmacht", "1v1", [[50, "Grenadier Squad"]]),
    timed("wehrmacht", "4v4", [[1, "Grenadier Squad"]]),   // other mode
    timed("usf", "1v1", [[2, "Grenadier Squad"]]),         // other faction
  ];
  const steps = ["Construct Infanterie Kompanie", "Grenadier Squad", "Grenadier Squad", "Infanterie Officer Quarters", "Nobody Builds This"]
    .map((name) => ({ name }));
  assert.deepEqual(stepTimings(replays, { faction: "wehrmacht", mode: "1v1" }, steps, 1), [
    { fastest: 10, median: 10, games: 1 },
    { fastest: 30, median: 40, games: 3 },
    { fastest: 100, median: 100, games: 2 },
    { fastest: 200, median: 200, games: 1 },
    null,
  ]);
});

test("stepTimings hides steps seen in fewer games than the minimum, and mode 'all' pools every mode", () => {
  const replays = [timed("usf", "1v1", [[20, "Riflemen Squad"]]), timed("usf", "4v4", [[10, "Riflemen Squad"]])];
  const steps = [{ name: "Riflemen Squad" }];
  assert.deepEqual(stepTimings(replays, { faction: "usf", mode: "1v1" }, steps, 2), [null]);
  assert.deepEqual(stepTimings(replays, { faction: "usf", mode: "all" }, steps, 2), [{ fastest: 10, median: 10, games: 2 }]);
});

test("stepTimings with archetype only counts players cohdb filed under that opener (any follow-up)", () => {
  const replays = [
    timed("usf", "1v1", [[20, "Riflemen Squad"]], { archetype: "WSC" }),
    timed("usf", "1v1", [[30, "Riflemen Squad"]], { archetype: "WSC — Tank Followup" }),
    timed("usf", "1v1", [[5, "Riflemen Squad"]], { archetype: "WSC Barracks" }),   // a different opener
    timed("usf", "1v1", [[1, "Riflemen Squad"]], { archetype: "Barracks WSC" }),
    timed("usf", "1v1", [[2, "Riflemen Squad"]]),                                  // unclassified
  ];
  const steps = [{ name: "Riflemen Squad" }];
  assert.deepEqual(stepTimings(replays, { faction: "usf", mode: "1v1", archetype: "WSC" }, steps, 1),
    [{ fastest: 20, median: 20, games: 2 }]);
  assert.deepEqual(stepTimings(replays, { faction: "usf", mode: "1v1" }, steps, 1), [{ fastest: 1, median: 5, games: 5 }]);
});

test("stepTimings: after only counts what each player did once the earlier step list was finished (follow-ups after the opener)", () => {
  const replays = [timed("usf", "1v1", [[2, "Engineer Squad"], [10, "Riflemen Squad"], [60, "Riflemen Squad"], [300, "Riflemen Squad"], [400, "M8 Greyhound Armored Car"]])];
  const opener = [{ name: "Riflemen Squad" }, { name: "Riflemen Squad" }];
  const followup = [{ name: "M8 Greyhound Armored Car" }, { name: "Riflemen Squad" }, { name: "Riflemen Squad" }, { name: "Engineer Squad" }];
  assert.deepEqual(stepTimings(replays, { faction: "usf", mode: "1v1", after: opener }, followup, 1), [
    { fastest: 400, median: 400, games: 1 },
    { fastest: 300, median: 300, games: 1 },   // the third Riflemen, not the first
    null,                                        // nobody built a fourth
    null,                                        // the starting Engineer came before the opener ended
  ]);
});

test("bgCpIndex gives own and cumulative command points (prerequisite tiers included), skipping unknown costs", () => {
  const idx = bgCpIndex(gamedata, "usf");
  assert.deepEqual(idx.get("paratrooper squad paradrop"), { cp: 1, total: null }); // 沒有 cp_total → 累計未知，不可假設等於本身
  assert.equal(idx.has("m29 weasel recon vehicle"), false); // cp 為 null
  // 八輪式裝甲車本身 2 點，但要先解鎖上一層 2 點 → 累計 4
  assert.deepEqual(bgCpIndex(gamedata, "wehrmacht").get("8 rad armored car"), { cp: 2, total: 4 });
  assert.equal(idx.has("8 rad armored car"), false);
});

test("rankSampleWinrates sorts battlegroups with enough decided games by win rate, rest listed separately", () => {
  const rows = [
    { bg: "A", games: 40, wins: 20, decided: 40 },
    { bg: "B", games: 12, wins: 9, decided: 12 },
    { bg: "C", games: 4, wins: 4, decided: 4 },
    { bg: "D", games: 30, wins: 21, decided: 30 },
  ];
  const { ranked, few } = rankSampleWinrates(rows, 5);
  assert.deepEqual(ranked.map((r) => [r.bg, r.winrate]), [["B", 0.75], ["D", 0.7], ["A", 0.5]]);
  assert.equal(ranked[0].confidence, "none"); // 12 decided < MIN_SAMPLE
  assert.equal(ranked[1].confidence, "low");
  assert.deepEqual(few.map((r) => r.bg), ["C"]);
});

test("playerBuildOrder merges units, structures and the whole upgrades row by time, keeps one of each unique tech building", () => {
  const p = {
    units: [{ t: 4, name: "Pioneer Squad" }, { t: 31, name: "Grenadier Squad" }],
    structures: [{ t: 5, name: "Construct Infanterie Kompanie" }, { t: 301, name: "Construct Panzergrenadier Kompanie" },
      { t: 307, name: "Construct Panzergrenadier Kompanie" }, { t: 400, name: "Rapid Fortifications" }, { t: 420, name: "Rapid Fortifications" }],
    upgrades: [{ t: 144, name: "Infanterie Officer Quarters" }, { t: 593, name: "Medical Bunker" }, { t: 600, name: "Construct Resource Cache" }],
  };
  assert.deepEqual(playerBuildOrder(p).map((e) => [e.t, e.name, e.label]), [
    [4, "Pioneer Squad", undefined],
    [5, "Construct Infanterie Kompanie", "Infanterie Kompanie"],
    [31, "Grenadier Squad", undefined],
    [144, "Infanterie Officer Quarters", undefined],
    [301, "Construct Panzergrenadier Kompanie", "Panzergrenadier Kompanie"],
    [400, "Rapid Fortifications", undefined],
    [420, "Rapid Fortifications", undefined],
    [593, "Medical Bunker", undefined],
    [600, "Construct Resource Cache", "Resource Cache"],
  ]);
  assert.deepEqual(playerBuildOrder({}), []);
});

test("bgAbilityUses lists battlegroup abilities actually used, without unlocks and disconnect markers", () => {
  const p = { bg_picks: [{ t: 11, name: "Selects Airborne Battlegroup" }, { t: 300, name: "P-47 Strafing Run" },
    { t: 250, name: "Supply Drop" }, { t: 400, name: "Player dropped" }, { t: 500, name: "P-47 Strafing Run" }] };
  assert.deepEqual(bgAbilityUses(p).map((e) => [e.t, e.name]), [[250, "Supply Drop"], [300, "P-47 Strafing Run"], [500, "P-47 Strafing Run"]]);
  assert.deepEqual(bgAbilityUses({}), []);
});

test("headerLine：遊戲版本取各來源最新的，開局資料較舊時註明", () => {
  const line = headerLine({
    cohdb: { meta: { patch: "3.0.5", retrieved_at: "2026-12-09T22:41:16Z" } },
    gamedata: { meta: { patch: "3.0.6", retrieved_at: "2026-12-12T00:42:40Z" } },
    matchstats: { meta: { retrieved_at: "2026-12-12T00:42:38Z" } },
    replays: { generated_at: "2026-12-12T00:54:12Z", replays: [{ patch: "3.0.5" }, { patch: "3.0.10" }] },
  });
  assert.equal(line, "遊戲版本 3.0.10・資料更新 2026-12-12・開局統計仍是 3.0.5");
});

test("headerLine：開局資料已是最新版就不加註；沒有任何資料回傳空字串", () => {
  assert.equal(headerLine({
    cohdb: { meta: { patch: "3.0.6", retrieved_at: "2026-12-13T00:41:00Z" } },
    gamedata: { meta: { patch: "3.0.6", retrieved_at: "2026-12-12T00:42:40Z" } },
  }), "遊戲版本 3.0.6・資料更新 2026-12-13");
  assert.equal(headerLine({ cohdb: null, gamedata: null }), "");
});

// ---- 戰友對照（site/data/squad.json） ----
const sp = (id, team, win, dmg, kills, deaths, cmds = 0) => ({ id, team, faction: "wehrmacht", win, dmg, kills, deaths, sqkill: 1, sqlost: 2, vkill: 0, vlost: 0, pcap: 4, plost: 1, cmds });
const SQUAD = {
  players: [{ id: 1, name: "A" }, { id: 2, name: "B" }, { id: 3, name: "C" }],
  matches: [
    // 4v4 敗：三人同隊＋一個路人；A 傷害最低、陣亡最多
    { id: 10, start: 300, duration: 600, kind: "pvp", size: 4, map: "m", players: [
      sp(1, 1, false, 1000, 10, 40, 600), sp(2, 1, false, 3000, 30, 20, 300), sp(3, 1, false, 2000, 20, 20, 100), sp(null, 1, false, 4000, 40, 10),
      sp(null, 0, true, 9000, 90, 10), sp(null, 0, true, 1, 1, 1), sp(null, 0, true, 1, 1, 1), sp(null, 0, true, 1, 1, 1)] },
    // 3v3 勝：三人同隊；C 傷害最低
    { id: 11, start: 200, duration: 1200, kind: "pvp", size: 3, map: "m", players: [
      sp(1, 0, true, 5000, 50, 10, 600), sp(2, 0, true, 3000, 30, 10, 300), sp(3, 0, true, 1000, 10, 10, 100),
      sp(null, 1, false, 1, 1, 1), sp(null, 1, false, 1, 1, 1), sp(null, 1, false, 1, 1, 1)] },
    // 2v2 勝：只有 A、B
    { id: 12, start: 100, duration: 600, kind: "pvp", size: 2, map: "m", players: [
      sp(1, 0, true, 2000, 20, 10), sp(2, 0, true, 2000, 20, 10), sp(null, 1, false, 1, 1, 1), sp(null, 1, false, 1, 1, 1)] },
    // 打電腦：三人同隊
    { id: 13, start: 50, duration: 600, kind: "ai", size: 3, map: "m", players: [sp(1, 0, true, 1, 1, 1), sp(2, 0, true, 1, 1, 1), sp(3, 0, true, 1, 1, 1)] },
    // 只有 A 一個人：只有「不限同隊」才算
    { id: 14, start: 40, duration: 600, kind: "pvp", size: 1, map: "m", players: [sp(1, 0, true, 1, 1, 1), sp(null, 1, false, 1, 1, 1)] },
  ],
};

test("squadGames：依類型、同場人數、勝敗篩選；單人對局只有 any1 才算", () => {
  const ids = (f) => squadGames(SQUAD, f).map((g) => g.match.id);
  assert.deepEqual(ids({ kind: "pvp", together: "all" }), [10, 11]);
  assert.deepEqual(ids({ kind: "pvp", together: "any2" }), [10, 11, 12]);
  assert.deepEqual(ids({ kind: "pvp", together: "any3" }), [10, 11]);
  assert.deepEqual(ids({ kind: "pvp", together: "any1" }), [10, 11, 12, 14]);
  const solo = squadGames(SQUAD, { kind: "pvp", together: "any1" })[3];
  assert.deepEqual([Object.keys(solo.mates), solo.win, solo.bottom.dmg], [["1"], true, null]); // 一個人沒有誰墊底
  assert.deepEqual(squadSummary(squadGames(SQUAD, { kind: "pvp", together: "any1" }), SQUAD.players).map((r) => r.games), [4, 3, 2]);
  assert.deepEqual(ids({ kind: "pvp", together: "any1", since: 100 }), [10, 11, 12]); // 開始時間早於 since 的不算（等於的算）
  assert.deepEqual(ids({ kind: "all", together: "any1", since: 0 }), [10, 11, 12, 13, 14]);
  assert.deepEqual(ids({ kind: "ai", together: "all" }), [13]);
  assert.deepEqual(ids({ kind: "all", together: "any2" }), [10, 11, 12, 13]);
  assert.deepEqual(ids({ kind: "pvp", together: "all", result: "loss" }), [10]);
  assert.deepEqual(ids({ kind: "pvp", together: "any2", result: "win" }), [11, 12]);
  const g = squadGames(SQUAD, { kind: "pvp", together: "all" })[0];
  assert.equal(g.win, false);
  assert.equal(g.team.length, 4);
  assert.deepEqual(Object.keys(g.mates), ["1", "2", "3"]);
  assert.equal(g.bottom.dmg, 1);   // 傷害最低的是 A
  assert.equal(g.top.dmg, 2);      // 傷害最高的是 B（路人的 4000 不算）
  assert.equal(solo.top.dmg, null); // 一個人沒有誰最高
  assert.equal(g.bottom.deaths, 1); // 陣亡最多的是 A
});

test("squadSummary：每人的平均、佔全隊傷害、墊底次數", () => {
  const rows = squadSummary(squadGames(SQUAD, { kind: "pvp", together: "all" }), SQUAD.players);
  const [a, b, c] = rows;
  assert.deepEqual([a.name, a.games, a.wins], ["A", 2, 1]);
  assert.equal(a.dmg, 3000);                 // (1000+5000)/2
  assert.equal(c.dmg, 1500);
  assert.equal(a.kd, 60 / 50);
  assert.equal(a.apm, 1200 / 30);            // 1200 個指令／30 分鐘
  assert.equal(a.share, 6000 / 19000);       // 隊伍傷害 10000＋9000
  assert.equal(a.fair, (1 / 4 + 1 / 3) / 2);
  assert.deepEqual([a.bottomDmg, b.bottomDmg, c.bottomDmg], [1, 0, 1]);
  assert.deepEqual([a.bottomDeaths, b.bottomDeaths, c.bottomDeaths], [1, 0, 0]); // 第二場三人陣亡相同，不算誰墊底
  assert.equal(a.lostRate, 2 / 8);           // 兩場共丟 2 個點、佔 8 個點
  assert.equal(squadSummary([], SQUAD.players)[0].games, 0);
});

test("squadTags：漏點大王比的是丟點÷佔點，佔得多丟得也多的人不算", () => {
  // 1 號丟的點最多（4 對 2），但他佔了 20 個，比例 0.2 反而最低
  assert.deepEqual(tagKeys([tagRow(1, { pcap: 20, plost: 4, lostRate: 0.2 }), tagRow(2), tagRow(3, { lostRate: 0.8 })]), { 1: ["cap"], 2: [], 3: ["lose"] });
});

// ---- 戰友稱號 ----
const tagRow = (id, o) => ({ id, name: String(id), games: 10, ext: 10, rep: 10, arty: 1, veh: 3, vLostRate: 0.3, emp: 0.2, dmg: 1000, share: 0.25, kills: 10, deaths: 10, sqkill: 1, sqlost: 1, vkill: 1, vlost: 1, pcap: 5, plost: 2, lostRate: 0.4, kd: 1, sqLostRate: 0.2, apm: 50, vprod: 2, sqprod: 8, bprod: 3, abil: 20, cabil: 2, rein: 10, ...o });
const tagKeys = (rows, opt) => Object.fromEntries(Object.entries(squadTags(rows, opt)).map(([id, ts]) => [id, ts.map((t) => t.key)]));

test("squadSummary：新欄位只平均有這個欄位的對局，ext 是那些對局的場數", () => {
  const withExt = (p, vprod) => ({ ...p, vprod, sqprod: 6, bprod: 1, abil: 9, cabil: 1, rein: 4 });
  const squad = { players: [{ id: 1, name: "A" }], matches: [
    { id: 1, start: 3, duration: 600, kind: "pvp", size: 1, map: "m", players: [withExt(sp(1, 0, true, 1, 1, 1), 4), sp(null, 1, false, 1, 1, 1)] },
    { id: 2, start: 2, duration: 600, kind: "pvp", size: 1, map: "m", players: [withExt(sp(1, 0, true, 1, 1, 1), 2), sp(null, 1, false, 1, 1, 1)] },
    { id: 3, start: 1, duration: 600, kind: "pvp", size: 1, map: "m", players: [sp(1, 0, true, 1, 1, 1), sp(null, 1, false, 1, 1, 1)] }, // 舊資料，沒有新欄位
  ] };
  const [a] = squadSummary(squadGames(squad, { together: "any1" }), squad.players);
  assert.deepEqual([a.games, a.ext, a.vprod, a.rein], [3, 2, 3, 4]);
  const [old] = squadSummary(squadGames(SQUAD, { together: "all" }), SQUAD.players);
  assert.deepEqual([old.ext, old.vprod], [0, null]);
  assert.equal(a.sqLostRate, 4 / 12); // 有新欄位的兩場：損失 4 班／造 12 班
  assert.equal(old.sqLostRate, null);
});

test("squadTags：某項唯一領先第二名夠多才給稱號，並列或差距太小不給", () => {
  const rows = [tagRow(1, { veh: 9, pcap: 5.5 }), tagRow(2, { deaths: 30, kd: 0.3 }), tagRow(3, { apm: 20 })];
  assert.deepEqual(tagKeys(rows), { 1: ["tank"], 2: ["deaths"], 3: ["apmlo"] }); // pcap 5.5 對 5 只領先 10%，不給
  const [tank] = squadTags(rows)[1];
  assert.deepEqual([tank.label, tank.tone], ["鐵罐頭成癮", ""]);
  assert.equal(squadTags(rows)[2][0].tone, "bad");
  assert.deepEqual(tagKeys([tagRow(1, { veh: 9 }), tagRow(2, { veh: 9 }), tagRow(3)]), { 1: [], 2: [], 3: [] }); // 並列第一
});

test("squadTags：每人最多 max 個，領先幅度大的優先；場數不夠的人不參加比較", () => {
  const rows = [tagRow(1, { veh: 6, pcap: 20, kills: 15, abil: 100 }), tagRow(2), tagRow(3)];
  assert.deepEqual(tagKeys(rows), { 1: ["abil", "cap", "tank"], 2: [], 3: [] }); // 領先 400%、300%、100%、50%，取前三
  assert.deepEqual(tagKeys(rows, { max: 1 })[1], ["abil"]);
  // 3 號只有 2 場：他的超高數字不算，也拿不到稱號；剩下兩人照比
  assert.deepEqual(tagKeys([tagRow(1, { veh: 6 }), tagRow(2), tagRow(3, { games: 2, ext: 2, rep: 2, veh: 99 })]), { 1: ["tank"], 2: [], 3: [] });
  // 新欄位看 ext（有新欄位的場數），舊欄位看 games
  assert.deepEqual(tagKeys([tagRow(1, { ext: 2, abil: 999, kills: 20 }), tagRow(2), tagRow(3)]), { 1: ["kills"], 2: [], 3: [] });
  // 只剩一個人夠場數就沒得比
  assert.deepEqual(tagKeys([tagRow(1, { veh: 9 }), tagRow(2, { games: 1, ext: 1, rep: 1 })]), { 1: [], 2: [] });
});

test("squadTags：損失類稱號看比例——送頭王比殺亡比、整班送比損失÷產量；載具損失沒有稱號", () => {
  // 1 號死最多、班和載具也賠最多（載具損失不給稱號：產量不含呼叫進場的），但殺得多、造得多，比例都不是最差；3 號才是
  const rows = [tagRow(1, { deaths: 40, kills: 60, kd: 1.5, sqlost: 9, sqLostRate: 0.2, vlost: 6 }), tagRow(2), tagRow(3, { kd: 0.5, sqLostRate: 0.6 })];
  const t = tagKeys(rows, { max: 9 });
  assert.deepEqual(t[1], ["kills"]);
  assert.deepEqual(t[3].sort(), ["deaths", "sqlost"]);
  // 比例用的是新欄位：有新欄位的場數不夠就不比
  assert.deepEqual(tagKeys([tagRow(1), tagRow(2), tagRow(3, { ext: 2, sqLostRate: 0.9 })]), { 1: [], 2: [], 3: [] });
});

// ---- 戰友的出場單位（site/data/squad_units.json，來自 cohdb） ----
test("isArtillery／isVehicle：依 cohdb 的單位名稱分類", () => {
  const arty = ["Walking Stuka Rocket Launcher", "Nebelwerfer 42 Rocket Launcher Team", "Bishop Self-propelled Artillery", "Wespe Self-propelled Artillery",
    "Towed Cannone da 105/28 Field Howitzer", "M1 Pack Howitzer Paradrop", "M29 Weasel with M1 Pack Howitzer", "M4A1 Sherman Whizbang", "Land Mattress Team", "M8 Scott SPG", "Towed ML 4.2-inch Heavy Mortar"];
  const notArty = ["GrW 34 Mortar Team", "ML 3-inch Mortar Team", "le.IG 18 Support Gun Team", "Artillery Officer", "Artillery Observer Squad", "Sturmpanzer IV Brummbär", "Pak 40 Anti-tank Gun Team"];
  assert.deepEqual(arty.filter((n) => !isArtillery(n)), []);
  assert.deepEqual(notArty.filter(isArtillery), []);
  const veh = ["King Tiger Heavy Tank", "M4A3E8 Sherman Easy Eight", "Marder III M Tank Destroyer", "StuG III G Assault Gun", "Sturmpanzer IV Brummbär", "Wirbelwind Flakpanzer",
    "Kettenkrad Recon Vehicle", "Dingo Light Scout Car", "8 Rad Armored Car", "250 Light Carrier", "2.5-tonne Medical Truck", "Flakvierling Half-track", "Kradschützen Motorcycle Team",
    "254 Reconnaissance Tractor", "M16 Multiple Gun Motor Carriage", "Walking Stuka Rocket Launcher", "Bishop Self-propelled Artillery", "M8 Scott SPG", "Panzer IV Assault Group",
    "le.IG 18 Mechanized Group", "250/3 Funkpanzerwagen", "251/16 Flammpanzerwagen", "M29 Weasel with M1 Pack Howitzer", "M4(105) Sherman Bulldozer"];
  const notVeh = ["Grenadier Squad", "Pak 40 Anti-tank Gun Team", "Towed M5 3-inch Anti-tank Gun", "Anti-tank Gun Team Paradrop", "Nebelwerfer 42 Rocket Launcher Team", "MG 42 Machine Gun Team",
    "Panzerjäger Squad", "Fallschirmjäger Squad Paradrop", "Transfer Orders - Panzergrenadier Squad", "Infantry Section", "Sniper", "Captain Retinue"];
  assert.deepEqual(veh.filter((n) => !isVehicle(n)), []);
  assert.deepEqual(notVeh.filter(isVehicle), []);
});

test("squadSummary：有 cohdb 單位紀錄的對局才算火炮、出場載具與載具損失比例", () => {
  const units = {
    10: { replay_id: 1, players: { 1: { units: { "Walking Stuka Rocket Launcher": 2, "Tiger Heavy Tank": 1, "Grenadier Squad": 5 }, uses: {}, emp: ["Flak 38 Anti-Air Emplacement"] }, 2: { units: { "Grenadier Squad": 4 }, uses: {} } } },
    11: { replay_id: 2, players: { 1: { units: { "Panzer III L Medium Tank": 3 }, uses: {} } } },
  };
  const squad = structuredClone(SQUAD);
  for (const m of squad.matches) for (const p of m.players) if (p.id === 1) p.vlost = m.id === 10 ? 2 : m.id === 11 ? 1 : 7; // 12 號沒有單位紀錄，那場的 7 台不算
  const [a, b, c] = squadSummary(squadGames(squad, { kind: "pvp", together: "any2" }), squad.players, units);
  // 火炮 2 台／2 場；載具 3＋3 台／2 場；10 號那場點了炮位（損失載具會混進炮位），只用 11 號算：損失 1／出場 3
  assert.deepEqual([a.games, a.rep, a.arty, a.veh, a.vLostRate, a.emp], [3, 2, 1, 3, 1 / 3, 1 / 2]);
  assert.deepEqual([b.rep, b.arty, b.veh, b.vLostRate, b.emp], [1, 0, 0, null, 0]); // 沒出過載具就沒有比例；舊檔沒有 emp 欄位當作沒點
  assert.deepEqual([c.rep, c.arty, c.veh, c.vLostRate, c.emp], [0, null, null, null, null]);
  const [none] = squadSummary(squadGames(squad, { kind: "pvp", together: "any2" }), squad.players); // 沒有 squad_units.json
  assert.deepEqual([none.rep, none.arty], [0, null]);
});

test("squadLoadouts：每人各陣營、各戰鬥群的場數、勝率與數據", () => {
  const squad = structuredClone(SQUAD);
  squad.matches[1].players[0].faction = "dak"; // A 在 11 號打非洲軍團，其餘都是國防軍
  const units = {
    10: { players: { 1: { units: {}, bg: "Luftwaffe" }, 2: { units: {}, bg: "Luftwaffe" }, 3: { units: {}, bg: null } } },
    12: { players: { 1: { units: {}, bg: "Luftwaffe" }, 2: { units: {} } } }, // B：舊格式沒有 bg 欄位
  };
  const rows = squadLoadouts(squadGames(squad, { kind: "pvp", together: "any2" }), units);
  assert.deepEqual(rows.map((r) => [r.faction, r.total.games]), [["wehrmacht", 7], ["dak", 1]]); // 人次多的在前
  const [w, d] = rows;
  assert.deepEqual([w.cells[1].games, w.cells[1].wins, w.cells[1].winrate], [2, 1, 1 / 2]);
  assert.equal(w.cells[1].dmg, 1500);             // (1000+2000)/2
  assert.equal(w.cells[1].share, 3000 / 14000);   // 隊伍傷害 10000＋4000
  assert.equal(w.cells[1].kd, 30 / 50);
  // 未選戰鬥群（null）與沒有紀錄（undefined）分開，沒有紀錄的固定排最後
  assert.deepEqual(w.bgs.map((b) => [b.bg, b.total.games, b.total.wins]), [["Luftwaffe", 3, 1], [null, 1, 0], [undefined, 3, 3]]);
  assert.deepEqual(Object.keys(w.bgs[0].cells), ["1", "2"]);
  assert.deepEqual([w.bgs[0].cells[1].games, w.bgs[0].cells[2].winrate], [2, 0]);
  assert.deepEqual(d.bgs.map((b) => b.bg), [undefined]);
  assert.deepEqual(squadLoadouts([], units), []);
  assert.deepEqual(squadLoadouts(squadGames(squad, { together: "all" })).map((r) => r.bgs.length), [1, 1]); // 沒有 squad_units.json：全部算沒有紀錄
});

test("squadLoadouts：勝負不明的對局算場數但不算進勝率", () => {
  const squad = structuredClone(SQUAD);
  for (const p of squad.matches[2].players) p.win = null;
  const [w] = squadLoadouts(squadGames(squad, { together: "any2" }));
  assert.deepEqual([w.cells[1].games, w.cells[1].decided, w.cells[1].wins, w.cells[1].winrate], [3, 2, 1, 1 / 2]);
});

test("squadTags：洗地狂魔、廢鐵回收商、鐵罐頭成癮看有單位紀錄的場數", () => {
  const rows = [tagRow(1, { arty: 3 }), tagRow(2, { vLostRate: 0.8 }), tagRow(3, { emp: 0.6 })];
  assert.deepEqual(tagKeys(rows), { 1: ["arty"], 2: ["vlost"], 3: ["emp"] });
  assert.equal(squadTags(rows)[3][0].label, "炮位仔");
  assert.equal(squadTags(rows)[1][0].label, "洗地狂魔");
  assert.deepEqual(tagKeys([tagRow(1, { rep: 2, arty: 9, veh: 99, vLostRate: 0.9, emp: 1 }), tagRow(2), tagRow(3)]), { 1: [], 2: [], 3: [] });
});


test("strongVariants：只列全模式勝率高於同陣營最佳基本類型、且場數足夠的變體", () => {
  const v = (faction, name, wins, losses) => ({ faction, parent_slug: "p", variant: name, name, wins, losses, games: wins + losses });
  const data = {
    archetypes: [
      { faction: "wehrmacht", slug: "g/a", name: "a", modes: { all: rec(400, 600) } },
      { faction: "wehrmacht", slug: "g/b", name: "b", modes: { all: rec(460, 540) } },
      { faction: "wehrmacht", slug: "g/tiny", name: "tiny", modes: { all: rec(9, 1) } }, // 樣本太小，不能當比較基準
      { faction: "british", slug: "b/a", name: "a", modes: { all: rec(560, 440) } },
    ],
    index_variants: [
      v("wehrmacht", "ok", 480, 520), v("wehrmacht", "best", 580, 420), v("wehrmacht", "worse", 450, 550),
      v("wehrmacht", "few", 200, 99), v("british", "lower", 530, 470),
    ],
  };
  const r = strongVariants(data, "wehrmacht");
  assert.equal(r.base.slug, "g/b");
  assert.deepEqual(r.list.map((x) => [x.name, x.winrate]), [["best", 0.58], ["ok", 0.48]]);
  assert.deepEqual(strongVariants(data, "wehrmacht", { max: 1 }).list.map((x) => x.name), ["best"]);
  assert.deepEqual(strongVariants(data, "british").list, []);
  assert.deepEqual(strongVariants({ archetypes: data.archetypes }, "wehrmacht").list, []); // 換新版本頭幾天沒有變體資料
  assert.deepEqual(strongVariants({ index_variants: data.index_variants }, "wehrmacht"), { base: null, list: [] });
});
