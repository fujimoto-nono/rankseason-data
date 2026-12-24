// node --test scripts/build-rotations.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSplatoon, buildApex, merge, validate, pruneSlots, updateHistory, findCycle, predictSlots, addApexPredictions } from './build-rotations.mjs';

const NOW = Date.parse('2026-12-17T12:05:00Z');
const st = (id, name) => ({ id: `S${id}`, name, vsStageId: id });
const rule = (id, name) => ({ id: `R${id}`, name });

const schedules = {
  data: {
    regularSchedules: { nodes: [
      { startTime: '2026-12-17T12:00:00Z', endTime: '2026-12-17T14:00:00Z',
        regularMatchSetting: { vsRule: rule(0, 'Turf War'), vsStages: [st(12, 'Mahi-Mahi Resort'), st(17, 'Humpback Pump Track')] } },
    ] },
    bankaraSchedules: { nodes: [
      { startTime: '2026-12-17T10:00:00Z', endTime: '2026-12-17T12:00:00Z', // 終了済み
        bankaraMatchSettings: [{ bankaraMode: 'CHALLENGE', vsRule: rule(4, 'Clam Blitz'), vsStages: [st(1, 'Scorch Gorge'), st(21, 'Robo ROM-en')] }] },
      { startTime: '2026-12-17T12:00:00Z', endTime: '2026-12-17T14:00:00Z',
        bankaraMatchSettings: [
          { bankaraMode: 'CHALLENGE', vsRule: rule(3, 'Rainmaker'), vsStages: [st(3, 'Hagglefish Market'), st(9, 'Flounder Heights')] },
          { bankaraMode: 'OPEN', vsRule: rule(1, 'Splat Zones'), vsStages: [st(7, 'Brinewater Springs'), st(14, 'Sturgeon Shipyard')] },
        ] },
    ] },
    xSchedules: { nodes: [
      { startTime: '2026-12-17T12:00:00Z', endTime: '2026-12-17T14:00:00Z',
        xMatchSetting: { vsRule: rule(4, 'Clam Blitz'), vsStages: [st(6, 'Mincemeat Metalworks'), st(16, 'Wahoo World')] } },
      { startTime: '2026-12-17T14:00:00Z', endTime: '2026-12-17T16:00:00Z', xMatchSetting: null }, // フェス中
    ] },
  },
};
const locale = {
  stages: { S3: { name: 'ヤガラ市場' }, S9: { name: 'ヒラメが丘団地' }, S6: { name: 'ナメロウ金属' }, S16: { name: 'スメーシーワールド' } },
  rules: { R3: { name: 'ガチホコバトル' }, R4: { name: 'ガチアサリ' } },
};

test('splatoon: 日本語名に変換し、終了枠と null 枠を除く', () => {
  const g = buildSplatoon(schedules, locale, NOW);
  assert.deepEqual(g.modes.map((m) => m.id), ['x', 'bankara_challenge', 'bankara_open', 'regular']);
  const x = g.modes[0];
  assert.equal(x.slots.length, 1);
  assert.deepEqual(x.slots[0], { start_at: '2026-12-17T12:00:00Z', end_at: '2026-12-17T14:00:00Z', rule: 'ガチアサリ', maps: ['ナメロウ金属', 'スメーシーワールド'] });
  assert.equal(g.modes[1].slots.length, 1); // 10:00〜12:00 は終了済み
  assert.equal(g.modes[1].slots[0].rule, 'ガチホコバトル');
  assert.deepEqual(g.modes[2].slots[0].maps, ['Brinewater Springs', 'Sturgeon Shipyard']); // 訳が無ければ英語
});

test('apex: ランクを先頭に current/next を変換', () => {
  const api = {
    battle_royale: { current: { start: 1797508800, end: 1797514200, map: 'E-District' }, next: { start: 1797514200, end: 1797519600, map: "World's Edge" } },
    ranked: { current: { start: 1797503400, end: 1797519600, map: 'Storm Point' }, next: { start: 1797519600, end: 1797535800, map: 'Mystery Map' } },
  };
  const g = buildApex(api, NOW);
  assert.equal(g.modes[0].id, 'ranked');
  assert.deepEqual(g.modes[0].slots.map((s) => s.maps[0]), ['ストームポイント', 'Mystery Map']);
  assert.equal(g.modes[1].slots[0].start_at, '2026-12-17T12:00:00Z');
});

test('merge: 取れなかったゲームは前回分を残し、終了枠は落とす', () => {
  const previous = { games: [
    { game_id: 'apex', modes: [{ id: 'ranked', name: 'ランク', slots: [
      { start_at: '2026-12-17T06:00:00Z', end_at: '2026-12-17T10:30:00Z', maps: ['A'] },
      { start_at: '2026-12-17T10:30:00Z', end_at: '2026-12-17T15:00:00Z', maps: ['B'] },
    ] }] },
    { game_id: 'splatoon3', modes: [{ id: 'x', name: 'X', slots: [{ start_at: '2026-12-17T12:00:00Z', end_at: '2026-12-17T14:00:00Z', maps: ['old'] }] }] },
  ] };
  const fresh = [buildSplatoon(schedules, locale, NOW)];
  const games = merge(fresh, previous, NOW);
  const apex = games.find((g) => g.game_id === 'apex');
  assert.deepEqual(apex.modes[0].slots.map((s) => s.maps[0]), ['B']);
  assert.notEqual(games.find((g) => g.game_id === 'splatoon3').modes[0].slots[0].maps[0], 'old');
});

test('validate: 不正な枠を検出', () => {
  assert.deepEqual(validate({ schema_version: 1, games: [{ game_id: 'a', modes: [{ id: 'm', slots: [{ start_at: '2026-12-17T12:00:00Z', end_at: '2026-12-17T14:00:00Z', maps: ['x'] }] }] }] }), []);
  assert.ok(validate({ schema_version: 1, games: [] }).length > 0);
  assert.ok(validate({ schema_version: 1, games: [{ game_id: 'a', modes: [{ id: 'm', slots: [{ start_at: '2026-12-17T14:00:00Z', end_at: '2026-12-17T12:00:00Z', maps: [] }] }] }] }).length >= 2);
});

test('pruneSlots: 並べ替え', () => {
  const s = pruneSlots([
    { start_at: '2026-12-17T14:00:00Z', end_at: '2026-12-17T16:00:00Z', maps: ['b'] },
    { start_at: '2026-12-17T12:00:00Z', end_at: '2026-12-17T14:00:00Z', maps: ['a'] },
  ], NOW);
  assert.deepEqual(s.map((x) => x.maps[0]), ['a', 'b']);
});

// ---------- Apex の先読み ----------
const H = 3600 * 1000;
const T0 = Date.parse('2026-12-20T00:00:00Z');
const isoz = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
/** [map, 時間(h)] の並びを途切れなく並べる */
function seq(pattern, times, start = T0) {
  const out = []; let t = start;
  for (let r = 0; r < times; r++) for (const [m, h] of pattern) { out.push({ start_at: isoz(t), end_at: isoz(t + h * H), maps: [m] }); t += h * H; }
  return out;
}

test('apex予測: 2周そろうまでは予測しない', () => {
  const hist = seq([['A', 1.5], ['B', 1], ['C', 2]], 1);
  assert.equal(findCycle(hist), null);
  assert.deepEqual(predictSlots(hist, T0), []);
});

test('apex予測: 周期の続きを24時間先まで「予測」付きで出す', () => {
  const hist = seq([['A', 1.5], ['B', 1], ['C', 2]], 2); // 9h 分
  assert.equal(findCycle(hist).k, 3);
  const now = T0 + 8.5 * H;
  const p = predictSlots(hist, now);
  assert.deepEqual(p.slice(0, 4).map((s) => s.maps[0]), ['A', 'B', 'C', 'A']);
  assert.equal(p[0].start_at, isoz(T0 + 9 * H));
  assert.ok(p.every((s) => s.predicted && s.rule === '予測'));
  assert.ok(Date.parse(p.at(-1).end_at) >= now + 24 * H);
  assert.ok(Date.parse(p.at(-1).start_at) < now + 24 * H);
});

test('apex予測: 途中で並びが変わったら、変わった後だけで学び直す', () => {
  const old = seq([['A', 1], ['B', 1]], 3);
  const changed = seq([['X', 2], ['Y', 1], ['Z', 1]], 1, T0 + 6 * H);
  assert.equal(findCycle([...old, ...changed]), null);
  const more = seq([['X', 2], ['Y', 1], ['Z', 1]], 2, T0 + 6 * H);
  assert.equal(findCycle([...old, ...more]).k, 3);
});

test('apex予測: 途切れた履歴は、途切れた後だけを使う', () => {
  const a = seq([['A', 1], ['B', 1]], 3);
  const gap = seq([['A', 1], ['B', 1]], 1, T0 + 10 * H);
  assert.equal(findCycle([...a, ...gap]), null);
});

test('apex予測: 履歴は実測だけを貯め、予測枠は実測の後ろにだけ付く', () => {
  const pattern = [['ワールズエッジ', 1.5], ['ストームポイント', 1.5]];
  const past = seq(pattern, 2);
  const now = T0 + 6.2 * H;
  const fresh = { game_id: 'apex', modes: [{ id: 'battle_royale', name: 'カジュアル', slots: seq(pattern, 1, T0 + 6 * H).slice(0, 2) }] };
  const hist = updateHistory({ modes: { battle_royale: past } }, fresh, now);
  assert.equal(hist.modes.battle_royale.length, 6);
  const g = addApexPredictions(fresh, hist, now);
  const slots = g.modes[0].slots;
  assert.equal(slots.filter((s) => !s.predicted).length, 2);
  assert.equal(slots[2].start_at, isoz(T0 + 9 * H));
  assert.equal(slots[2].maps[0], 'ワールズエッジ');
  assert.deepEqual(validate({ schema_version: 1, games: [g] }), []);
  // 予測入りの枠を履歴に入れても、予測は混ざらない
  assert.equal(updateHistory(hist, g, now).modes.battle_royale.length, 6);
});
