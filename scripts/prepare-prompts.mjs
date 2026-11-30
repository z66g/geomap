/**
 * [예약 작업 모드 ②] 수집본 → 작업 디렉터리에 프롬프트 3종 생성
 *   node scripts/prepare-prompts.mjs <workdir> [--max-age-hours 6]
 * 생성물: articles.txt, news_prompt.md, countries_prompt.md, connections_prompt.md
 * Claude 예약 작업이 각 프롬프트를 읽고 news.json / countries.json / connections.json 을 같은 디렉터리에 쓴다.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import {
  formatArticles, loadCountries,
  buildNewsPrompt, buildCountryUpdatesPrompt, buildConnectionsPrompt
} from './prompts.mjs';

const args = process.argv.slice(2);
const dir = args.find(a => !a.startsWith('--')) || '/tmp/geomap-llm';
const maxAgeIdx = args.indexOf('--max-age-hours');
const maxAgeHours = maxAgeIdx >= 0 ? Number(args[maxAgeIdx + 1]) : 6;

const input = JSON.parse(readFileSync(new URL('../data/input/gdelt-latest.json', import.meta.url), 'utf8'));
const ageH = (Date.now() - Date.parse(input.fetchedAtUtc)) / 3.6e6;
const status = {
  fetchedAtUtc: input.fetchedAtUtc,
  ageHours: Number(ageH.toFixed(2)),
  articles: input.articles.length,
  t1: input.t1Count,
  fresh: ageH <= maxAgeHours
};
if (!status.fresh) {
  console.log(JSON.stringify({ status: 'stale', ...status }));
  process.exit(2);
}

mkdirSync(dir, { recursive: true });
const REF = `(기사 목록은 같은 디렉터리의 articles.txt 파일에 있습니다 — ${input.articles.length}건, 끝까지 모두 읽으세요)`;
const OUT_NOTE = file => `\n\n---\n## 저장\n위 출력 형식 그대로의 순수 JSON을 \`${dir}/${file}\` 에 저장하세요.\n`;

writeFileSync(`${dir}/articles.txt`, formatArticles(input.articles) + '\n');
writeFileSync(`${dir}/news_prompt.md`, buildNewsPrompt(REF) + OUT_NOTE('news.json'));
writeFileSync(`${dir}/countries_prompt.md`, buildCountryUpdatesPrompt(REF, loadCountries()) + OUT_NOTE('countries.json'));
writeFileSync(`${dir}/connections_prompt.md`, buildConnectionsPrompt(REF) + OUT_NOTE('connections.json'));
console.log(JSON.stringify({ status: 'ok', dir, ...status }));
