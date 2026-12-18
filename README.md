# rankseason-data

iPhone アプリ **RankSeason** が読むデータと、公開ページ（サポート・プライバシーポリシー）。
GitHub Pages: https://fujimoto-nono.github.io/rankseason-data/

| 配信される URL | 元のファイル |
| --- | --- |
| `/seasons.json` | `data/seasons.json`（手で更新） |
| `/rotations.json` | `scripts/build-rotations.mjs` が毎時生成 |
| `/privacy.html` `/support.html` `/` | `site/` |

## 初回だけ
1. このリポジトリを **Public** で公開（無料プランの Pages は公開リポジトリのみ）。
2. `github-workflows/data.yml` を GitHub の Web 画面で `.github/workflows/data.yml` として追加。
3. Settings → Pages → Source を **GitHub Actions** にする。
4. 任意: Secret `APEX_API_KEY`（無ければ Apex のローテは出ない）、Variable `SITE_URL` = `https://fujimoto-nono.github.io/rankseason-data`。

## シーズンが変わったら
`data/seasons.json` を直して push → Actions が検証して配信（アプリの更新は不要）。
アプリ同梱版（RankSeason リポジトリの `App/Resources/seasons.json`）は、アプリを更新するときに合わせる。

ローカル確認: `node --test scripts/build-rotations.test.mjs` / `node scripts/validate-seasons.mjs`
