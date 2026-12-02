import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pickEvidence, confidenceOf, scoreArchetypes, rankBattlegroups,
  bgUnitIndex, requiredBattlegroups,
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
    { upgrades: [{ id: "r", name_en: "8 Rad Armored Car", cp: 2 }] },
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

test("scoreArchetypes returns empty list for faction without data", () => {
  assert.deepEqual(scoreArchetypes({ archetypes: [] }, null, { faction: "dak", mode: "all", band: "all" }), []);
});
