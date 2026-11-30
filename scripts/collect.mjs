/**
 * [예약 작업 모드 ①] GDELT 수집만 수행 → data/input/gdelt-latest.json
 * GitHub Actions(cron-job.org 트리거, 일요일 19:13 KST)에서 실행되고 커밋된다.
 * 이후 Claude 예약 작업이 이 파일을 읽어 분석한다 (Anthropic API 미사용).
 */
import { writeFileSync, mkdirSync } from 'fs';
import { fetchGdelt } from './fetch-gdelt.mjs';
import { ARTICLE_LIMIT } from './prompts.mjs';
import { sendTelegramError } from './notify-telegram.mjs';

const OUT_DIR = new URL('../data/input/', import.meta.url).pathname;

async function main() {
  const articles = await fetchGdelt();
  if (articles.length === 0) {
    await sendTelegramError('GDELT에서 기사를 가져오지 못했습니다. 이번 주 분석이 건너뛰어집니다.');
    process.exit(1);
  }
  const slim = articles.slice(0, ARTICLE_LIMIT).map(a => ({
    tierTag: a.tierTag, date: a.date, countries: a.countries, source: a.source, title: a.title, url: a.url
  }));
  mkdirSync(OUT_DIR, { recursive: true });
  const out = {
    fetchedAtUtc: new Date().toISOString(),
    windowHours: 168,
    totalClustered: articles.length,
    t1Count: slim.filter(a => a.tierTag === '[T1]').length,
    articles: slim
  };
  writeFileSync(`${OUT_DIR}gdelt-latest.json`, JSON.stringify(out, null, 1));
  console.log(`[COLLECT] Saved ${slim.length}/${articles.length} articles → data/input/gdelt-latest.json`);
}

main().catch(async err => {
  console.error('[COLLECT] Fatal:', err);
  await sendTelegramError(`GDELT 수집 실패: ${err.message}`);
  process.exit(1);
});
