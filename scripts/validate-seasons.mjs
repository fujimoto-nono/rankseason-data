#!/usr/bin/env node
// seasons.json の検証（不正なら終了コード1でデプロイを止める）
//   node scripts/validate-seasons.mjs data/seasons.json
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const file = process.argv[2] || (existsSync('data/seasons.json') ? 'data/seasons.json' : 'App/Resources/seasons.json');
const scenesDir = process.argv[3] || 'Shared/Resources/MapScenes';
let sceneThemes = null;
try {
  const { readdir } = await import('node:fs/promises');
  sceneThemes = new Set((await readdir(scenesDir)).filter((f) => /^scene_.+\.jpg$/.test(f)).map((f) => f.slice(6, -4)));
} catch {
  console.warn(`${scenesDir} が読めないため、背景テーマ名の確認をスキップ`);
}
const errors = [];
let data;
try {
  data = JSON.parse(await readFile(file, 'utf8'));
} catch (e) {
  console.error(`${file}: JSON として読めません: ${e.message}`);
  process.exit(1);
}

if (data.schema_version !== 1) errors.push('schema_version は 1');
if (Number.isNaN(Date.parse(data.updated_at))) errors.push('updated_at が不正');
const ids = new Set();
for (const [i, g] of (data.games ?? []).entries()) {
  const at = `games[${i}] (${g.id ?? '?'})`;
  if (!g.id || ids.has(g.id)) errors.push(`${at}: id が空か重複`);
  ids.add(g.id);
  for (const k of ['title', 'short_title', 'season_name']) if (!g[k]) errors.push(`${at}: ${k} が空`);
  if (!/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(g.accent_color ?? '')) errors.push(`${at}: accent_color は #RRGGBB`);
  const s = Date.parse(g.start_at), e = Date.parse(g.end_at);
  if (!(s < e)) errors.push(`${at}: start_at < end_at になっていない`);
  if (!/Z$|[+-]\d\d:\d\d$/.test(g.end_at ?? '')) errors.push(`${at}: end_at にタイムゾーンが無い`);
  if (g.map_pool) {
    for (const grp of g.map_pool.groups ?? []) {
      if (!Array.isArray(grp.maps) || grp.maps.length === 0) errors.push(`${at}: map_pool に空のグループ`);
    }
    for (const [map, theme] of Object.entries(g.map_pool.themes ?? {})) {
      if (sceneThemes && !sceneThemes.has(theme)) errors.push(`${at}: ${map} の背景テーマ「${theme}」の画像 scene_${theme}.jpg が無い`);
    }
  }
}
if (!ids.size) errors.push('games が空');

if (errors.length) {
  console.error(`${file} の検証に失敗:\n- ` + errors.join('\n- '));
  process.exit(1);
}
console.log(`${file}: OK（${ids.size}タイトル）`);
