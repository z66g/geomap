import { readFileSync, writeFileSync, existsSync } from 'fs';
import { COUNTRY_IDS } from './config.mjs';

const DATA_DIR = process.env.GEOMAP_DATA_DIR || new URL('../data/', import.meta.url).pathname;

function toKst(date) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000);
}
function fmtKst(kst) {
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(kst.getUTCDate()).padStart(2, '0');
  const h = String(kst.getUTCHours()).padStart(2, '0');
  const min = String(kst.getUTCMinutes()).padStart(2, '0');
  return { y, m, d, h, min };
}

function getKstTimestamp() {
  const k = fmtKst(toKst(new Date()));
  return `${k.y}-${k.m}-${k.d} ${k.h}:${k.min} KST`;
}

// 게시 시각: 19:13 cron-job.org가 GDELT 수집 → 19:41 Claude 예약 작업이 분석·푸시 → 약 19:50 게시
export const PUBLISH_HOUR = 19;
export const PUBLISH_MINUTE = 50;

function getNextUpdateKst() {
  // 다음 일요일 게시 시각(KST) 계산 — 주 1회
  const kstNow = toKst(new Date());
  const k = fmtKst(kstNow);
  const kstHour = parseInt(k.h);
  const kstMinute = parseInt(k.min);
  const dow = kstNow.getUTCDay(); // 0=일요일 ... 6=토요일

  let daysToAdd;
  if (dow === 0) {
    // 오늘이 일요일이면 게시 시각 이전은 오늘, 이후는 다음 주 일요일
    const beforePublish = kstHour < PUBLISH_HOUR || (kstHour === PUBLISH_HOUR && kstMinute < PUBLISH_MINUTE);
    daysToAdd = beforePublish ? 0 : 7;
  } else {
    daysToAdd = 7 - dow;
  }

  const next = new Date(kstNow.getTime() + daysToAdd * 24 * 60 * 60 * 1000);
  const n = fmtKst(next);
  return `${n.y}-${n.m}-${n.d} ${PUBLISH_HOUR}:${String(PUBLISH_MINUTE).padStart(2, '0')} KST`;
}

/**
 * 뉴스 데이터 검증
 */
function validateNews(newsItems) {
  if (!Array.isArray(newsItems) || newsItems.length === 0) {
    throw new Error('News items is empty or not an array');
  }

  const required = ['date', 'badge', 'badgeText', 'title', 'body', 'impact'];
  const badges = new Set(['risk', 'geo', 'ind', 'resource']);
  for (const item of newsItems) {
    for (const field of required) {
      if (!item[field]) {
        throw new Error(`News item missing field: ${field} — ${JSON.stringify(item).slice(0, 100)}`);
      }
    }
    if (!badges.has(item.badge)) {
      throw new Error(`News item has invalid badge "${item.badge}" — ${item.title}`);
    }
    if (!/^\d{4}\.\d{2}\.\d{2}$/.test(item.date)) {
      throw new Error(`News item has invalid date "${item.date}" (YYYY.MM.DD) — ${item.title}`);
    }
  }

  return newsItems;
}

// LLM이 자주 틀리는 국가 코드 자동 보정
const ID_CORRECTIONS = {
  uk: 'gb', britain: 'gb', england: 'gb',
  is: 'il', israel: 'il',
  ch: 'cn', china: 'cn',
  ja: 'jp', japan: 'jp',
  ks: 'kr', korea: 'kr',
  rs: 'ru', russia: 'ru',
  gm: 'de', germany: 'de',
  sf: 'za', southafrica: 'za',
  as: 'au', australia: 'au',
  up: 'ua', ukraine: 'ua',
  tu: 'tr', turkey: 'tr', turkiye: 'tr',
  vm: 'vn', vietnam: 'vn',
  ci: 'cl', chile: 'cl',
  ni: 'ng', nigeria: 'ng',
  cg: 'cd', congo: 'cd',
  kn: 'kp', northkorea: 'kp',
  sn: 'sg', singapore: 'sg',
};

/**
 * 국가 업데이트 검증
 */
function validateCountryUpdates(updates) {
  if (!updates || typeof updates !== 'object') {
    throw new Error('Country updates is not an object');
  }

  const validIds = new Set(COUNTRY_IDS);
  const validatedUpdates = {};

  for (let [id, data] of Object.entries(updates)) {
    // ID 자동 보정
    id = id.toLowerCase().trim();
    if (ID_CORRECTIONS[id]) {
      console.log(`  [FIX] ${id} → ${ID_CORRECTIONS[id]}`);
      id = ID_CORRECTIONS[id];
    }
    if (!validIds.has(id)) {
      console.warn(`  [WARN] Unknown country ID: ${id} — skipping`);
      continue;
    }
    if (!data || typeof data !== 'object') continue;
    if (!data.summary || !data.watchlist) {
      console.warn(`  [WARN] Incomplete update for ${id} — skipping`);
      continue;
    }
    validatedUpdates[id] = data;
  }

  return validatedUpdates;
}

/**
 * 관계 업데이트 검증 — connections.json에 있는 from-to 키만 허용
 */
function validateConnectionUpdates(updates) {
  if (!updates || typeof updates !== 'object') return {};
  const conns = JSON.parse(readFileSync(new URL('../connections.json', import.meta.url), 'utf8'));
  const validKeys = new Set(conns.map(c => `${c.from}-${c.to}`));
  const out = {};
  for (const [key, data] of Object.entries(updates)) {
    if (!data || typeof data !== 'object') continue;
    let k = key.toLowerCase().trim();
    if (!validKeys.has(k)) {
      const [a, b] = k.split('-');
      if (validKeys.has(`${b}-${a}`)) k = `${b}-${a}`;
      else { console.warn(`  [WARN] Unknown connection key: ${key} — skipping`); continue; }
    }
    if (!data.note || !data.watch) { console.warn(`  [WARN] Incomplete connection ${key} — skipping`); continue; }
    out[k] = data;
  }
  return out;
}

/**
 * 국가 riskScore 주간 히스토리 (인포그래픽 Δ 계산용) — 최근 104주 보관
 */
function updateRiskHistory(prevUpdates, prevFetchedAtKr, mergedUpdates, fetchedAtKr) {
  const path = `${DATA_DIR}risk-history.json`;
  let history = loadPrevious('risk-history.json');
  if (!Array.isArray(history)) history = [];
  const scoresOf = u => Object.fromEntries(
    Object.entries(u || {}).filter(([, v]) => Number.isFinite(v?.riskScore)).map(([k, v]) => [k, v.riskScore])
  );
  // 첫 실행: 직전 데이터를 기준점으로 시드
  if (history.length === 0 && prevUpdates && prevFetchedAtKr) {
    history.push({ date: prevFetchedAtKr.slice(0, 10), scores: scoresOf(prevUpdates) });
  }
  const date = fetchedAtKr.slice(0, 10);
  history = history.filter(h => h.date !== date);
  history.push({ date, scores: scoresOf(mergedUpdates) });
  history = history.slice(-104);
  writeFileSync(path, JSON.stringify(history, null, 2));
  console.log(`  [OK] risk-history.json: ${history.length} snapshots`);
}

/**
 * 이전 데이터 로드 (fallback용)
 */
function loadPrevious(filename) {
  const path = `${DATA_DIR}${filename}`;
  if (existsSync(path)) {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch { /* ignore */ }
  }
  return null;
}

/**
 * 출력 파일 생성
 */
export function buildOutput(newsItems, countryUpdates, connectionUpdates = {}) {
  console.log('[BUILD] Validating and writing output...');

  const fetchedAtKr = getKstTimestamp();
  const nextUpdateKr = getNextUpdateKst();

  // ── news.json ──
  let newsOutput;
  try {
    const validNews = validateNews(newsItems);
    newsOutput = {
      items: validNews,
      fetchedAtKr,
      nextUpdateKr
    };
    console.log(`  [OK] news.json: ${validNews.length} items`);
  } catch (err) {
    console.error(`  [FAIL] news.json validation: ${err.message}`);
    const prev = loadPrevious('news.json');
    if (prev) {
      console.log('  [FALLBACK] Using previous news.json');
      newsOutput = { ...prev, fetchedAtKr, nextUpdateKr };
    } else {
      throw new Error('No valid news data and no fallback available');
    }
  }

  // ── country-updates.json ──
  let countryOutput;
  let prevSnapshot = null;
  try {
    const validUpdates = validateCountryUpdates(countryUpdates);
    // 이전 데이터와 병합 (이전에 업데이트된 국가 유지)
    const prev = loadPrevious('country-updates.json');
    prevSnapshot = prev;
    const mergedUpdates = prev?.updates ? { ...prev.updates } : {};
    const today = fetchedAtKr.slice(0, 10);
    for (const [id, data] of Object.entries(validUpdates)) {
      mergedUpdates[id] = { ...data, updatedAt: today };
    }

    // connections 업데이트 병합
    const prevConnections = prev?.connections || {};
    const mergedConnections = { ...prevConnections };
    for (const [key, data] of Object.entries(validateConnectionUpdates(connectionUpdates))) {
      mergedConnections[key] = { ...data, updatedAt: today };
    }

    countryOutput = {
      updates: mergedUpdates,
      connections: mergedConnections,
      fetchedAtKr
    };
    console.log(`  [OK] country-updates.json: ${Object.keys(validUpdates).length} new, ${Object.keys(mergedUpdates).length} total`);
  } catch (err) {
    console.error(`  [FAIL] country-updates validation: ${err.message}`);
    const prev = loadPrevious('country-updates.json');
    if (prev) {
      console.log('  [FALLBACK] Using previous country-updates.json');
      countryOutput = { ...prev, fetchedAtKr };
    } else {
      throw new Error('No valid country updates and no fallback available');
    }
  }

  // ── 파일 쓰기 ──
  writeFileSync(`${DATA_DIR}news.json`, JSON.stringify(newsOutput, null, 2));
  writeFileSync(`${DATA_DIR}country-updates.json`, JSON.stringify(countryOutput, null, 2));
  if (prevSnapshot && countryOutput.updates !== prevSnapshot.updates) {
    updateRiskHistory(prevSnapshot.updates, prevSnapshot.fetchedAtKr, countryOutput.updates, fetchedAtKr);
  }

  console.log('[BUILD] Output files written successfully');

  return { newsOutput, countryOutput };
}
