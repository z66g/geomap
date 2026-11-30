import { BigQuery } from '@google-cloud/bigquery';
import { writeFileSync } from 'fs';
import { TIER1_DOMAINS, COUNTRY_FIPS } from './config.mjs';

const TRACKED_FIPS = new Set(Object.values(COUNTRY_FIPS));

/**
 * BigQuery로 GDELT GKG 파티션 테이블에서 7일(168시간)치 지정학 뉴스 조회
 * - PAGE_TITLE 추출로 기사 제목 확보
 * - V2Locations에서 국가 코드 추출
 * - rate limit 없음, SQL 한 번으로 전체 수집
 */

// 7일 전체를 고르게 커버: 하루(UTC)당 최대 PER_DAY건, 하루 안에서는 지정학 테마가 많은 기사 우선
// (이전: ORDER BY DATE DESC LIMIT 3500 → 최근 1~2일치만 수집되는 문제)
const PER_DAY = 600;
const QUERY = `
SELECT
  DocumentIdentifier AS url,
  SourceCommonName AS source,
  DATE AS date_int,
  V2Themes AS themes,
  SPLIT(V2Tone, ',')[OFFSET(0)] AS tone,
  V2Locations AS locations,
  REGEXP_EXTRACT(Extras, r'<PAGE_TITLE>(.*?)</PAGE_TITLE>') AS title
FROM \`gdelt-bq.gdeltv2.gkg_partitioned\`
WHERE
  _PARTITIONTIME >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 168 HOUR)
  AND (
    V2Themes LIKE '%MILITARY%'
    OR V2Themes LIKE '%ECON_TRADE%'
    OR V2Themes LIKE '%TAX_FNCACT_SANCTION%'
    OR V2Themes LIKE '%DIPLOMACY%'
    OR V2Themes LIKE '%EPU_POLICY%'
    OR V2Themes LIKE '%ECON_ECONPREVLI%'
    OR V2Themes LIKE '%ARMEDCONFLICT%'
    OR V2Themes LIKE '%ENV_OIL%'
    OR V2Themes LIKE '%TAX_POLITICAL_VIOLENCE%'
  )
  AND TranslationInfo IS NULL
  AND Extras LIKE '%<PAGE_TITLE>%'
  AND V2Locations IS NOT NULL
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY DIV(DATE, 1000000)
  ORDER BY
    (IF(V2Themes LIKE '%MILITARY%', 1, 0) + IF(V2Themes LIKE '%ARMEDCONFLICT%', 1, 0)
     + IF(V2Themes LIKE '%ECON_TRADE%', 1, 0) + IF(V2Themes LIKE '%TAX_FNCACT_SANCTION%', 1, 0)
     + IF(V2Themes LIKE '%DIPLOMACY%', 1, 0) + IF(V2Themes LIKE '%ENV_OIL%', 1, 0)
     + IF(V2Themes LIKE '%ECON_ECONPREVLI%', 1, 0) + IF(V2Themes LIKE '%EPU_POLICY%', 1, 0)) DESC,
    DATE DESC
) <= ${PER_DAY}
ORDER BY DATE DESC
`;

/**
 * BigQuery DATE 정수 → 날짜 문자열
 * DATE는 YYYYMMDDHHMMSS 형식의 정수 또는 BigQueryInt
 */
function parseDateInt(dateVal) {
  // BigQueryInt 객체 또는 숫자를 문자열로 변환
  const ds = String(dateVal?.value ?? dateVal ?? '');
  if (ds.length >= 8) {
    return `${ds.slice(0, 4)}.${ds.slice(4, 6)}.${ds.slice(6, 8)}`;
  }
  // fallback: 오늘 날짜
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}.${m}.${d}`;
}

/**
 * HTML 엔티티 디코딩 (GKG PAGE_TITLE은 HTML escaped)
 */
function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/&apos;/g, "'");
}

/**
 * V2Locations에서 FIPS 국가 코드 추출
 * 형식: "1#country#CC#..." 세미콜론 구분
 */
function extractCountries(locations) {
  if (!locations) return [];
  const matches = locations.match(/\d#[^#]*#([A-Z]{2})#/g) || [];
  const codes = matches.map(m => {
    const match = m.match(/#([A-Z]{2})#/);
    return match ? match[1] : null;
  }).filter(Boolean);
  return [...new Set(codes)];
}

function tagArticle(row) {
  let domain = '';
  try {
    domain = new URL(row.url).hostname.replace('www.', '').toLowerCase();
  } catch { /* ignore */ }

  // 도메인 + SourceCommonName 양쪽에서 T1 매칭
  const sourceLower = (row.source || '').toLowerCase();
  const isTier1 = TIER1_DOMAINS.has(domain) ||
    [...TIER1_DOMAINS].some(d => domain.endsWith(`.${d}`) || domain.includes(d.split('.')[0])) ||
    /reuters|bloomberg|associated press|financial times|bbc|nytimes|new york times|wsj|wall street journal|guardian|economist|al jazeera|cnbc|scmp/i.test(sourceLower);

  // 테마에서 주요 카테고리 추출
  const themes = (row.themes || '').split(';');
  const mainThemes = themes
    .filter(t => /MILITARY|TRADE|SANCTION|DIPLOMACY|CRISIS|POLITICAL_VIOLENCE|ECON_/i.test(t))
    .filter((v, i, a) => a.indexOf(v) === i) // 중복 제거
    .slice(0, 5);

  const title = decodeHtmlEntities(row.title) || `[${row.source || domain}]`;
  const countries = extractCountries(row.locations);

  // 관련도: 지정학 테마 수 + 추적 34개국 언급 수
  const relevance = mainThemes.length + countries.filter(c => TRACKED_FIPS.has(c)).length;

  return {
    url: row.url,
    relevance,
    domain,
    source: row.source || domain,
    date: parseDateInt(row.date_int),
    tone: parseFloat(row.tone) || 0,
    countries,
    themes: mainThemes,
    title,
    tier: isTier1 ? 1 : 2,
    tierTag: isTier1 ? '[T1]' : '[T2]'
  };
}

/**
 * 제목 품질 필터 — 목록·색인 페이지(제목 없음, "[domain]", 사이트명만)는 테마가 많아 점수가 높게 나오므로 제외
 */
function isUsefulTitle(a) {
  const t = (a.title || '').trim();
  if (!t || t.startsWith('[')) return false;
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 5 || t.length < 25) return false;
  const src = (a.source || '').toLowerCase().replace(/^www\./, '');
  if (src && t.toLowerCase().replace(/\s+/g, '').includes(src.replace(/\..*$/, '')) && words.length < 7) return false;
  if (/^(subscribe|arrest reports|pacnews|top \d+ mcqs|class action|securities lawsuit)/i.test(t)) return false;
  return true;
}

/**
 * 같은 매체·같은 날 최대 n건 (한 매체가 상위를 독점하지 않도록)
 */
function capPerSource(articles, n) {
  const cnt = new Map();
  return articles.filter(a => {
    const k = `${a.source}|${a.date}`;
    const c = (cnt.get(k) || 0) + 1;
    cnt.set(k, c);
    return c <= n;
  });
}

function deduplicateArticles(articles) {
  const seen = new Set();
  return articles.filter(a => {
    if (seen.has(a.url)) return false;
    seen.add(a.url);
    return true;
  });
}

/**
 * 제목 유사도 기반 중복 클러스터링
 * 같은 이벤트를 다룬 기사를 하나로 합치고, T1 매체 기사를 대표로 선택
 * Jaccard similarity > 0.4 이면 같은 이벤트로 판단
 */
function clusterByTitle(articles) {
  // 제목 → 단어 Set 변환 (불용어 제거)
  const stopWords = new Set(['the','a','an','in','on','at','to','for','of','and','or','is','are','was','were','has','have','had','with','from','by','as','its','it','that','this','be','but','not','no','will','can','may','would','could','should','after','before','over','under','into','about','says','said','new','also']);

  function titleWords(title) {
    return new Set(
      title.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/)
        .filter(w => w.length > 2 && !stopWords.has(w))
    );
  }

  function jaccard(setA, setB) {
    if (setA.size === 0 || setB.size === 0) return 0;
    let intersection = 0;
    for (const w of setA) { if (setB.has(w)) intersection++; }
    return intersection / (setA.size + setB.size - intersection);
  }

  const clusters = []; // [{representative, words}]
  const result = [];

  for (const article of articles) {
    const words = titleWords(article.title);
    if (words.size < 2) { result.push(article); continue; }

    let merged = false;
    for (const cluster of clusters) {
      if (jaccard(words, cluster.words) > 0.4) {
        // 같은 클러스터 — T1이면 대표 교체
        if (article.tier < cluster.representative.tier) {
          cluster.representative = article;
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      clusters.push({ representative: article, words });
    }
  }

  // 클러스터 대표 기사만 반환
  result.push(...clusters.map(c => c.representative));
  return result;
}

export async function fetchGdelt() {
  console.log('[GDELT/BigQuery] Running query...');

  let bigquery;
  if (process.env.GCP_SA_KEY) {
    const credentials = JSON.parse(process.env.GCP_SA_KEY);
    bigquery = new BigQuery({
      projectId: credentials.project_id,
      credentials
    });
  } else {
    bigquery = new BigQuery();
  }

  const [rows] = await bigquery.query({ query: QUERY, location: 'US' });
  console.log(`[GDELT/BigQuery] Raw rows: ${rows.length}`);

  const tagged = rows.map(tagArticle).filter(isUsefulTitle);
  const unique = capPerSource(deduplicateArticles(tagged), 3);

  // 점수 = 관련도(테마·추적국가) + T1 가산 2 → 동점이면 톤(부정적 우선)
  //  (이전: T1 무조건 우선 → 연예·생활 기사도 T1이면 상단에 올라오던 문제)
  const score = a => a.relevance + (a.tier === 1 ? 2 : 0);
  unique.sort((a, b) => score(b) - score(a) || a.tone - b.tone);

  // 제목 유사도 기반 중복 클러스터링 → 토큰 절감
  const clustered = clusterByTitle(unique);

  // 날짜별 고르게: 일자 라운드로빈으로 재배열 (각 일자 내 순서는 위 정렬 유지)
  const byDay = new Map();
  for (const a of clustered) { if (!byDay.has(a.date)) byDay.set(a.date, []); byDay.get(a.date).push(a); }
  const days = [...byDay.keys()].sort().reverse();
  const balanced = [];
  for (let i = 0; balanced.length < clustered.length; i++) {
    for (const d of days) { const x = byDay.get(d)[i]; if (x) balanced.push(x); }
  }
  clustered.length = 0; clustered.push(...balanced);

  const t1Count = clustered.filter(a => a.tier === 1).length;
  console.log(`[GDELT/BigQuery] Done: ${unique.length} unique → ${clustered.length} clustered (T1: ${t1Count}), days: ${days.map(d => `${d}:${byDay.get(d).length}`).join(' ')}`);

  return clustered;
}

// 직접 실행 시
if (import.meta.url === `file://${process.argv[1]}`) {
  const articles = await fetchGdelt();
  writeFileSync('data/gdelt-raw.json', JSON.stringify(articles, null, 2));
  console.log(`Saved to data/gdelt-raw.json`);
}
