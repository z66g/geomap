/**
 * [예약 작업 모드 ③] 작성된 JSON 3종 검증 → data/news.json, data/country-updates.json, data/risk-history.json 갱신
 *   node scripts/apply-llm.mjs <workdir> [--dry-run]
 * 하나라도 없거나 파싱 실패 시 해당 부분은 이전 데이터를 유지한다. 세 개 모두 실패하면 exit 1.
 */
import { readFileSync, existsSync, mkdtempSync, cpSync } from 'fs';
import { tmpdir } from 'os';

const args = process.argv.slice(2);
const dir = args.find(a => !a.startsWith('--')) || '/tmp/geomap-llm';
const dryRun = args.includes('--dry-run');

function load(name) {
  const p = `${dir}/${name}`;
  if (!existsSync(p)) { console.error(`[APPLY] missing ${name}`); return null; }
  try {
    let t = readFileSync(p, 'utf8').trim();
    const m = t.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (m) t = m[1];
    return JSON.parse(t);
  } catch (e) { console.error(`[APPLY] ${name} parse error: ${e.message}`); return null; }
}

const news = load('news.json');
const countries = load('countries.json');
const connections = load('connections.json');
if (!news && !countries && !connections) { console.error('[APPLY] nothing to apply'); process.exit(1); }

if (dryRun) {
  // data/ 를 건드리지 않도록 사본에서 검증
  const tmp = mkdtempSync(`${tmpdir()}/geomap-dry-`);
  cpSync(new URL('../data/', import.meta.url).pathname, tmp, { recursive: true });
  process.env.GEOMAP_DATA_DIR = `${tmp}/`;
}
const { buildOutput } = await import('./build-output.mjs'); // env 설정 후 로드
const { newsOutput, countryOutput } = buildOutput(news || [], countries || {}, connections || {});
console.log(JSON.stringify({
  status: 'ok', dryRun,
  news: newsOutput.items.length,
  countriesUpdated: countries ? Object.keys(countries).length : 0,
  connectionsTotal: Object.keys(countryOutput.connections || {}).length,
  fetchedAtKr: newsOutput.fetchedAtKr, nextUpdateKr: newsOutput.nextUpdateKr
}));
