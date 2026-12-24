#!/usr/bin/env node
// rotations.json を生成する（GitHub Actions から1時間ごとに実行）。
//   node scripts/build-rotations.mjs --out _site/rotations.json
// 環境変数:
//   APEX_API_KEY  apexlegendsapi.com の API キー（無ければ Apex は前回分を引き継ぐ）
//   PREVIOUS_URL  公開中の rotations.json（取得に失敗したゲームを引き継ぐため）
//   HISTORY_URL   公開中の apex-history.json（Apex の先読み用の観測履歴）
//   CONTACT       splatoon3.ink に送る User-Agent の連絡先（リポジトリ URL など）
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SCHEMA_VERSION = 1;
const UA = `RankSeason/1.0 (${process.env.CONTACT || 'https://github.com/your-name/rankseason'})`;

// ---------- 共通 ----------

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function fetchJSON(url, { timeoutMs = 15000, headers = {} } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    throw new Error(`${url} -> HTTP ${res.status} ${body}`);
  }
  return res.json();
}

/** 終わった枠を落とし、開始順に並べる */
export function pruneSlots(slots, nowMs) {
  return slots
    .filter((s) => Date.parse(s.end_at) > nowMs && s.maps.length > 0)
    .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
}

// ---------- スプラトゥーン3（splatoon3.ink） ----------

/**
 * schedules.json と locale/ja-JP.json から各モードの枠を作る。
 * フェス中など設定が null の枠は飛ばす。
 */
export function buildSplatoon(schedules, locale, nowMs) {
  const stage = (s) => locale?.stages?.[s.id]?.name ?? s.name;
  const rule = (r) => locale?.rules?.[r.id]?.name ?? r.name;
  const slot = (node, setting) =>
    setting && {
      start_at: iso(Date.parse(node.startTime)),
      end_at: iso(Date.parse(node.endTime)),
      rule: rule(setting.vsRule),
      maps: (setting.vsStages ?? []).map(stage),
    };
  const d = schedules?.data ?? {};
  const bankara = (mode) =>
    (d.bankaraSchedules?.nodes ?? []).map((n) =>
      slot(n, (n.bankaraMatchSettings ?? []).find((x) => x.bankaraMode === mode)),
    );
  const modes = [
    { id: 'x', name: 'Xマッチ', slots: (d.xSchedules?.nodes ?? []).map((n) => slot(n, n.xMatchSetting)) },
    { id: 'bankara_challenge', name: 'バンカラ（チャレンジ）', slots: bankara('CHALLENGE') },
    { id: 'bankara_open', name: 'バンカラ（オープン）', slots: bankara('OPEN') },
    { id: 'regular', name: 'レギュラー', slots: (d.regularSchedules?.nodes ?? []).map((n) => slot(n, n.regularMatchSetting)) },
  ]
    .map((m) => ({ ...m, slots: pruneSlots(m.slots.filter(Boolean), nowMs) }))
    .filter((m) => m.slots.length > 0);
  return { game_id: 'splatoon3', source: 'splatoon3.ink', modes };
}

// ---------- Apex Legends（apexlegendsapi.com） ----------

const APEX_MAPS_JA = {
  "World's Edge": 'ワールズエッジ',
  'Storm Point': 'ストームポイント',
  'E-District': 'E-ディストリクト',
  Olympus: 'オリンパス',
  "Kings Canyon": 'キングスキャニオン',
  'Broken Moon': 'ブロークンムーン',
};
const apexName = (name) => APEX_MAPS_JA[name] ?? name;

/** maprotation?version=2 の current / next を枠に変換（ランクを先頭に） */
export function buildApex(api, nowMs) {
  const toSlot = (o) =>
    o && Number.isFinite(o.start) && Number.isFinite(o.end) && o.map
      ? { start_at: iso(o.start * 1000), end_at: iso(o.end * 1000), maps: [apexName(o.map)] }
      : null;
  const mode = (id, name, block) => ({
    id,
    name,
    slots: pruneSlots([toSlot(block?.current), toSlot(block?.next)].filter(Boolean), nowMs),
  });
  const modes = [mode('ranked', 'ランク', api?.ranked), mode('battle_royale', 'カジュアル', api?.battle_royale)]
    .filter((m) => m.slots.length > 0);
  return { game_id: 'apex', source: 'apexlegendsstatus.com', modes };
}

// ---------- Apex の先読み（観測履歴の周期から最大24時間先を予測） ----------
// API は current / next しか返さないので、毎時の観測を apex-history.json に貯め、
// 「マップと長さの並び」が繰り返している周期を見つけたら、その続きを予測枠として足す。
// 周期が2回分そろって確認できるまでは予測を出さない（シーズンやスプリットの切り替えで自動的に学び直す）。

const TOL = 60 * 1000;
const HISTORY_DAYS = 10;
export const PREDICT_HORIZON_MS = 24 * 3600 * 1000;

/** 履歴（mode id → 実測の枠）に今回の実測枠を足す。予測枠は入れない */
export function updateHistory(history, apexGame, nowMs) {
  const out = {};
  const keepAfter = nowMs - HISTORY_DAYS * 24 * 3600 * 1000;
  const ids = new Set([...Object.keys(history?.modes ?? {}), ...(apexGame?.modes ?? []).map((m) => m.id)]);
  for (const id of ids) {
    const byStart = new Map();
    for (const s of history?.modes?.[id] ?? []) byStart.set(s.start_at, s);
    const fresh = apexGame?.modes?.find((m) => m.id === id);
    for (const s of fresh?.slots ?? []) {
      if (s.predicted) continue;
      byStart.set(s.start_at, { start_at: s.start_at, end_at: s.end_at, maps: s.maps });
    }
    const list = [...byStart.values()]
      .filter((s) => Date.parse(s.end_at) > keepAfter)
      .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
    if (list.length) out[id] = list;
  }
  return { schema_version: 1, modes: out };
}

const same = (a, b) =>
  a.maps.join('/') === b.maps.join('/') &&
  Math.abs((Date.parse(a.end_at) - Date.parse(a.start_at)) - (Date.parse(b.end_at) - Date.parse(b.start_at))) <= TOL;

/** 末尾から途切れなく続く枠の列 */
function tailChain(slots) {
  const chain = [];
  for (let i = slots.length - 1; i >= 0; i--) {
    if (chain.length && Math.abs(Date.parse(slots[i].end_at) - Date.parse(chain[0].start_at)) > TOL) break;
    chain.unshift(slots[i]);
  }
  return chain;
}

/** 末尾が周期 k で2周以上くり返している最小の k（無ければ null） */
export function findCycle(slots) {
  const c = tailChain(slots);
  const n = c.length;
  for (let k = 1; 2 * k <= n; k++) {
    let ok = true;
    for (let i = n - k; i < n && ok; i++) if (!same(c[i], c[i - k])) ok = false;
    if (ok && n >= 3) return { k, chain: c };
  }
  return null;
}

/** 実測の続きに、周期から最大 horizon 先までの予測枠を足す */
export function predictSlots(historySlots, nowMs, horizonMs = PREDICT_HORIZON_MS) {
  const cyc = findCycle(historySlots);
  if (!cyc) return [];
  const { k, chain } = cyc;
  const n = chain.length;
  const out = [];
  let t = Date.parse(chain[n - 1].end_at);
  for (let j = 0; t < nowMs + horizonMs && j < 500; j++) {
    const src = chain[n - k + (j % k)];
    const dur = Date.parse(src.end_at) - Date.parse(src.start_at);
    out.push({ start_at: iso(t), end_at: iso(t + dur), maps: src.maps, rule: '予測', predicted: true });
    t += dur;
  }
  return out;
}

/** Apex の各モードに予測枠を足す（実測が無いモードは触らない） */
export function addApexPredictions(apexGame, history, nowMs) {
  if (!apexGame) return apexGame;
  const modes = apexGame.modes.map((m) => {
    const real = m.slots.filter((s) => !s.predicted);
    const lastEnd = Math.max(...real.map((s) => Date.parse(s.end_at)));
    const extra = predictSlots(history?.modes?.[m.id] ?? [], nowMs).filter((s) => Date.parse(s.start_at) >= lastEnd - TOL);
    return { ...m, slots: [...real, ...extra] };
  });
  return { ...apexGame, modes };
}

// ---------- 検証・結合 ----------

export function validate(payload) {
  const errors = [];
  if (payload.schema_version !== SCHEMA_VERSION) errors.push('schema_version');
  if (!Array.isArray(payload.games) || payload.games.length === 0) errors.push('games が空');
  for (const g of payload.games ?? []) {
    if (!g.game_id) errors.push('game_id なし');
    for (const m of g.modes ?? []) {
      for (const s of m.slots ?? []) {
        const a = Date.parse(s.start_at), b = Date.parse(s.end_at);
        if (!(a < b)) errors.push(`${g.game_id}/${m.id}: 時刻が不正 ${s.start_at}`);
        if (!Array.isArray(s.maps) || s.maps.length === 0) errors.push(`${g.game_id}/${m.id}: maps が空`);
      }
    }
  }
  return errors;
}

/** 新しく取れたゲームを優先し、取れなかったゲームは前回分（終了枠を除く）を残す */
export function merge(fresh, previous, nowMs) {
  const byId = new Map();
  for (const g of previous?.games ?? []) {
    const modes = (g.modes ?? [])
      .map((m) => ({ ...m, slots: pruneSlots(m.slots ?? [], nowMs) }))
      .filter((m) => m.slots.length > 0);
    if (modes.length) byId.set(g.game_id, { ...g, modes });
  }
  for (const g of fresh) if (g.modes.length) byId.set(g.game_id, g);
  return [...byId.values()];
}

// ---------- 実行 ----------

async function main() {
  const out = process.argv[process.argv.indexOf('--out') + 1] || '_site/rotations.json';
  const now = Date.now();
  const fresh = [];

  try {
    const [schedules, locale] = await Promise.all([
      fetchJSON('https://splatoon3.ink/data/schedules.json'),
      fetchJSON('https://splatoon3.ink/data/locale/ja-JP.json').catch(() => null),
    ]);
    fresh.push(buildSplatoon(schedules, locale, now));
  } catch (e) {
    console.warn('splatoon3:', e.message);
  }

  if (process.env.APEX_API_KEY) {
    try {
      const url = 'https://api.apexlegendsstatus.com/maprotation?version=2';
      const data = await fetchJSON(url, { headers: { Authorization: process.env.APEX_API_KEY.trim(), 'User-Agent': 'Mozilla/5.0 (compatible; RankSeason/1.0)', Accept: '*/*' } });
      if (data && data.Error) throw new Error(`${url} -> ${data.Error}`);
      fresh.push(buildApex(data, now));
    } catch (e) {
      console.warn('apex:', e.message.replaceAll(process.env.APEX_API_KEY, '***'));
    }
  } else {
    console.warn('apex: APEX_API_KEY が未設定のためスキップ');
  }

  let previous = null;
  if (process.env.PREVIOUS_URL) {
    previous = await fetchJSON(process.env.PREVIOUS_URL).catch(() => null);
  }

  let games = merge(fresh, previous, now);

  // Apex の先読み: 履歴を更新し、周期が分かっていれば予測枠を足す
  let history = null;
  if (process.env.HISTORY_URL) history = await fetchJSON(process.env.HISTORY_URL).catch(() => null);
  const freshApex = fresh.find((g) => g.game_id === 'apex');
  history = updateHistory(history, freshApex, now);
  games = games.map((g) => (g.game_id === 'apex' ? addApexPredictions(g, history, now) : g));

  const payload = { schema_version: SCHEMA_VERSION, generated_at: iso(now), games };
  const errors = validate(payload);
  if (errors.length) {
    console.error('rotations.json の検証に失敗:\n' + errors.join('\n'));
    process.exit(1);
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(payload, null, 2) + '\n');
  await writeFile(join(dirname(out), 'apex-history.json'), JSON.stringify(history) + '\n');
  for (const m of games.find((g) => g.game_id === 'apex')?.modes ?? []) {
    const p = m.slots.filter((x) => x.predicted).length;
    console.log(`apex/${m.id}: 履歴 ${history.modes[m.id]?.length ?? 0} 枠、予測 ${p} 枠`);
  }
  console.log(`wrote ${out}: ${payload.games.map((g) => `${g.game_id}(${g.modes.length})`).join(', ')}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
