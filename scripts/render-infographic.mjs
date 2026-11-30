/**
 * 주간 인포그래픽 렌더링 — data/*.json → PNG (1080px 폭, @2x)
 *   node scripts/render-infographic.mjs [out.png] [--html out.html]
 * 지도: d3 + world-atlas(CDN), 폰트: Noto Sans KR(Google Fonts), 브라우저: Playwright Chromium
 */
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { createRequire } from 'module';

const ROOT = new URL('../', import.meta.url).pathname;
const SITE = 'https://geomap.zbbg.kr';

const ISO_NUM = {
  us: '840', cn: '156', jp: '392', kr: '410', de: '276', ru: '643', in: '356', sa: '682', tw: '158',
  ir: '364', au: '036', br: '076', cl: '152', ua: '804', ng: '566', cd: '180', kp: '408', gb: '826',
  fr: '250', tr: '792', il: '376', pk: '586', vn: '704', id: '360', mx: '484', pl: '616', za: '710',
  eg: '818', ar: '032', ca: '124', my: '458', sg: '702', ae: '784', th: '764'
};

const BANDS = [
  { max: 20, label: '안정', color: '#B7E4C7' },
  { max: 40, label: '관심', color: '#E9EDB0' },
  { max: 60, label: '경계', color: '#F7CF7A' },
  { max: 80, label: '위험', color: '#EE8B6A' },
  { max: 100, label: '극심', color: '#CF222B' }
];
const band = s => BANDS.find(b => s <= b.max) || BANDS[BANDS.length - 1];

const BADGE = {
  risk: { fg: '#CF222B', bg: '#FFEBE9' },
  geo: { fg: '#0969DA', bg: '#DDF4FF' },
  ind: { fg: '#9A6700', bg: '#FFF8C5' },
  resource: { fg: '#1A7F5A', bg: '#DAFBE1' }
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const readJson = (p, fb = null) => existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fb;

export function collectData() {
  const news = readJson(`${ROOT}data/news.json`, { items: [] });
  const cu = readJson(`${ROOT}data/country-updates.json`, { updates: {}, connections: {} });
  const hist = readJson(`${ROOT}data/risk-history.json`, []);
  const input = readJson(`${ROOT}data/input/gdelt-latest.json`, null);
  const base = readJson(`${ROOT}countries.json`, []);

  const prev = hist.length >= 2 ? hist[hist.length - 2].scores : {};
  const countries = base.map(c => {
    const score = cu.updates?.[c.id]?.riskScore;
    return {
      id: c.id, name: c.name, flag: c.flag, lat: c.lat, lng: c.lng, iso: ISO_NUM[c.id],
      score: Number.isFinite(score) ? score : null,
      delta: Number.isFinite(score) && Number.isFinite(prev[c.id]) ? score - prev[c.id] : null
    };
  }).filter(c => c.score !== null);

  const items = news.items || [];
  // 기간 = 수집 윈도우(7일): 게시일 기준 D-6 ~ D
  const fetched = news.fetchedAtKr || cu.fetchedAtKr || '';
  let range = '';
  const m = fetched.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const end = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    const st = new Date(end - 6 * 864e5), en = new Date(end);
    const f = (x, y) => `${y ? x.getUTCFullYear() + '.' : ''}${String(x.getUTCMonth() + 1).padStart(2, '0')}.${String(x.getUTCDate()).padStart(2, '0')}`;
    range = `${f(st, true)} – ${f(en, st.getUTCFullYear() !== en.getUTCFullYear())}`;
  }
  const avg = countries.reduce((a, c) => a + c.score, 0) / (countries.length || 1);
  const prevVals = countries.map(c => prev[c.id]).filter(Number.isFinite);
  const prevAvg = prevVals.length ? prevVals.reduce((a, b) => a + b, 0) / prevVals.length : null;

  return {
    items, countries,
    fetchedAtKr: news.fetchedAtKr || cu.fetchedAtKr || '',
    nextUpdateKr: news.nextUpdateKr || '',
    range,
    avg, avgDelta: prevAvg === null ? null : avg - prevAvg,
    highRisk: countries.filter(c => c.score > 60).length,
    articles: input?.totalClustered || input?.articles?.length || null,
    hasDelta: hist.length >= 2
  };
}

function deltaHtml(d, { big = false } = {}) {
  if (d === null || d === undefined || Number.isNaN(d)) return `<span class="d0">—</span>`;
  const r = Math.round(d * 10) / 10;
  if (r === 0) return `<span class="d0">±0</span>`;
  // 리스크 상승 = 약세(빨강), 하락 = 강세(초록)
  return `<span class="${r > 0 ? 'dup' : 'ddn'}${big ? ' big' : ''}">${r > 0 ? '▲' : '▼'}${Math.abs(r)}</span>`;
}

export function buildHtml(d) {
  const top = [...d.countries].sort((a, b) => b.score - a.score).slice(0, 8);
  const movers = d.hasDelta
    ? [...d.countries].filter(c => c.delta).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 5)
    : [];
  const news = d.items.slice(0, 5);
  const counts = d.items.reduce((m, i) => (m[i.badgeText] = (m[i.badgeText] || 0) + 1, m), {});
  const mix = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([k, v]) => `${esc(k)} ${v}`).join(' · ');

  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;700;900&display=block" rel="stylesheet">
<script src="https://cdn.jsdelivr.net/npm/d3@7.8.5/dist/d3.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js"></script>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{width:1080px;background:#FFFFFF;color:#1F2328;font-family:"Noto Sans KR",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
#card{width:1080px;padding:44px 48px 36px;background:#FFFFFF}
.hdr{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #1F2328;padding-bottom:16px}
.brand{font-size:15px;font-weight:700;letter-spacing:.18em;color:#0969DA}
h1{font-size:40px;font-weight:900;letter-spacing:-.02em;margin-top:4px}
.meta{text-align:right;font-size:15px;color:#656D76;line-height:1.5}
.meta b{color:#1F2328;font-size:20px;font-weight:700}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:20px}
.kpi{background:#F6F8FA;border:1px solid #D0D7DE;border-radius:10px;padding:14px 16px}
.kpi .l{font-size:14px;color:#656D76;font-weight:500}
.kpi .v{font-size:32px;font-weight:900;margin-top:2px;display:flex;align-items:baseline;gap:8px}
.kpi .s{font-size:13px;color:#656D76;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.map{margin-top:16px;border:1px solid #D0D7DE;border-radius:10px;background:#F6F8FA;position:relative;overflow:hidden}
.legend{position:absolute;left:14px;bottom:12px;display:flex;gap:10px;font-size:13px;color:#656D76;background:rgba(255,255,255,.9);padding:6px 10px;border-radius:6px;border:1px solid #D0D7DE}
.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:4px;vertical-align:-1px}
.grid2{display:grid;grid-template-columns:1.15fr .85fr;gap:16px;margin-top:16px}
.panel{background:#F6F8FA;border:1px solid #D0D7DE;border-radius:10px;padding:14px 18px}
.ph{font-size:16px;font-weight:700;color:#9A6700;border-bottom:1px solid #9A6700;padding-bottom:6px;margin-bottom:8px}
.row{display:grid;grid-template-columns:28px 34px 1fr 150px 44px 56px;align-items:center;gap:6px;height:33px;font-size:17px}
.rk{color:#656D76;font-weight:700;font-size:15px}
.fl{font-size:22px;line-height:1}
.nm{font-weight:500}
.bar{height:10px;background:#EAEEF2;border-radius:5px;overflow:hidden}
.bar span{display:block;height:100%;border-radius:5px}
.sc{font-weight:900;text-align:right}
.mv{display:grid;grid-template-columns:34px 1fr 50px 64px;align-items:center;gap:6px;height:33px;font-size:17px}
.dup{color:#CF222B;font-weight:700}.ddn{color:#1A7F5A;font-weight:700}.d0{color:#656D76}
.big{font-size:20px}
.empty{color:#656D76;font-size:15px;padding:8px 0;line-height:1.6}
.news{margin-top:16px}
.nc{display:grid;grid-template-columns:40px 1fr;gap:12px;padding:12px 0;border-top:1px solid #D0D7DE}
.nc:first-of-type{border-top:none}
.num{font-size:26px;font-weight:900;color:#D0D7DE;line-height:1.1}
.chip{display:inline-block;font-size:13px;font-weight:700;padding:2px 9px;border-radius:999px;margin-right:8px;vertical-align:2px}
.nt{font-size:20px;font-weight:700;line-height:1.35}
.ni{font-size:15px;color:#656D76;margin-top:3px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}
.ni b{color:#9A6700;font-weight:700;margin-right:4px}
.ftr{display:flex;justify-content:space-between;margin-top:18px;padding-top:12px;border-top:2px solid #1F2328;font-size:14px;color:#656D76}
.ftr b{color:#0969DA}
</style></head><body><div id="card">
<div class="hdr">
  <div><div class="brand">GEOMAP · WEEKLY BRIEF</div><h1>주간 지정학 리스크</h1></div>
  <div class="meta"><b>${esc(d.range)}</b><br>업데이트 ${esc(d.fetchedAtKr)}</div>
</div>
<div class="kpis">
  <div class="kpi"><div class="l">34개국 평균 리스크</div><div class="v">${d.avg.toFixed(1)} ${deltaHtml(d.avgDelta, { big: true })}</div><div class="s">${band(d.avg).label} 구간 · 전주 대비</div></div>
  <div class="kpi"><div class="l">위험 이상 국가 (61+)</div><div class="v">${d.highRisk}<span style="font-size:18px;color:#656D76">/ ${d.countries.length}</span></div><div class="s">${top.slice(0, 3).map(c => esc(c.name)).join(' · ')}</div></div>
  <div class="kpi"><div class="l">주요 이벤트</div><div class="v">${d.items.length}<span style="font-size:18px;color:#656D76">건</span></div><div class="s">${mix}</div></div>
  <div class="kpi"><div class="l">분석 기사 (GDELT 7일)</div><div class="v">${d.articles ? d.articles.toLocaleString('en-US') : '—'}</div><div class="s">중복 클러스터링 후 기준</div></div>
</div>
<div class="map"><svg id="map" width="982" height="430"></svg>
  <div class="legend">${BANDS.map(b => `<span><i style="background:${b.color}"></i>${b.label}</span>`).join('')}<span style="color:#9AA1A9">미추적</span></div>
</div>
<div class="grid2">
  <div class="panel"><div class="ph">리스크 상위 8개국</div>
    ${top.map((c, i) => `<div class="row"><span class="rk">${i + 1}</span><span class="fl">${c.flag}</span><span class="nm">${esc(c.name)}</span>
      <span class="bar"><span style="width:${c.score}%;background:${band(c.score).color}"></span></span>
      <span class="sc">${c.score}</span>${deltaHtml(c.delta)}</div>`).join('')}
  </div>
  <div class="panel"><div class="ph">전주 대비 변동 Top 5</div>
    ${movers.length ? movers.map(c => `<div class="mv"><span class="fl">${c.flag}</span><span class="nm">${esc(c.name)}</span><span class="sc">${c.score}</span>${deltaHtml(c.delta)}</div>`).join('')
      : `<div class="empty">${d.hasDelta ? '이번 주 점수 변동 없음' : '변동 비교는 다음 주부터 표시됩니다<br>(이번 주 점수가 기준점)'}</div>`}
  </div>
</div>
<div class="panel news"><div class="ph">이번 주 핵심 이벤트 Top ${news.length}</div>
  ${news.map((n, i) => {
    const b = BADGE[n.badge] || BADGE.geo;
    return `<div class="nc"><div class="num">${String(i + 1).padStart(2, '0')}</div><div>
      <div class="nt"><span class="chip" style="color:${b.fg};background:${b.bg}">${esc(n.badgeText)}</span>${esc(n.title)}</div>
      <div class="ni"><b>영향</b>${esc(n.impact)}</div></div></div>`;
  }).join('')}
</div>
<div class="ftr"><span>전체 ${d.items.length}건 · 34개국 프로필 · 양자관계 → <b>${SITE.replace('https://', '')}</b></span><span>다음 업데이트 ${esc(d.nextUpdateKr)} · 투자 권유 아님</span></div>
</div>
<script>
const C=${JSON.stringify(d.countries.map(c => ({ id: c.id, iso: c.iso, s: c.score, lat: c.lat, lng: c.lng })))};
const BANDS=${JSON.stringify(BANDS)};
const col=s=>(BANDS.find(b=>s<=b.max)||BANDS[BANDS.length-1]).color;
(async()=>{
  try{
    await document.fonts.ready;
    const world=await (await fetch("https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json")).json();
    const feats=topojson.feature(world,world.objects.countries).features.filter(f=>f.id!=="010");
    const svg=d3.select("#map"),W=982,H=430;
    const proj=d3.geoEqualEarth().fitExtent([[8,8],[W-8,H-8]],{type:"FeatureCollection",features:feats});
    const path=d3.geoPath(proj);
    const byIso=Object.fromEntries(C.map(c=>[c.iso,c]));
    svg.append("path").datum(d3.geoGraticule10()).attr("d",path).attr("fill","none").attr("stroke","#EAEEF2").attr("stroke-width",.6);
    svg.selectAll("path.c").data(feats).join("path").attr("d",path)
      .attr("fill",f=>byIso[f.id]?col(byIso[f.id].s):"#E1E5EA").attr("stroke","#FFFFFF").attr("stroke-width",.6);
    const hot=[...C].sort((a,b)=>b.s-a.s).slice(0,12);
    const g=svg.append("g");
    hot.forEach(c=>{const [x,y]=proj([c.lng,c.lat]);
      g.append("circle").attr("cx",x).attr("cy",y).attr("r",15).attr("fill","#FFFFFF").attr("stroke","#1F2328").attr("stroke-width",1.4);
      g.append("text").attr("x",x).attr("y",y+5).attr("text-anchor","middle").attr("font-size",14).attr("font-weight",900)
        .attr("font-family","Noto Sans KR, sans-serif").attr("fill","#1F2328").text(c.s);});
  }catch(e){document.getElementById("map").outerHTML='<div style="padding:40px;color:#656D76">지도 로드 실패: '+e.message+'</div>';}
  window.__ready=true;
})();
</script></body></html>`;
}

export function buildCaption(d) {
  const t = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = d.items.slice(0, 5).map((n, i) => `${i + 1}. [${t(n.badgeText)}] ${t(n.title)}`);
  const head = `🌐 <b>GEOMAP 주간 지정학 브리프</b>\n📅 ${t(d.range)} · 평균 리스크 ${d.avg.toFixed(1)}` +
    (d.avgDelta !== null ? ` (${d.avgDelta >= 0 ? '+' : ''}${d.avgDelta.toFixed(1)})` : '');
  let cap = `${head}\n\n${lines.join('\n')}`;
  const tail = `\n\n전체 ${d.items.length}건 → ${SITE}`;
  while ((cap + tail).length > 1000 && lines.length > 1) { lines.pop(); cap = `${head}\n\n${lines.join('\n')}`; }
  return cap + tail;
}

export async function renderInfographic(outPath = `${ROOT}data/infographic.png`, htmlPath = null) {
  const d = collectData();
  const html = buildHtml(d);
  if (htmlPath) writeFileSync(htmlPath, html);
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
    await page.locator('#card').screenshot({ path: outPath });
  } finally {
    await browser.close();
  }
  return { png: outPath, caption: buildCaption(d), data: d };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const out = args.find(a => !a.startsWith('--')) || `${ROOT}data/infographic.png`;
  const hi = args.indexOf('--html');
  const r = await renderInfographic(out, hi >= 0 ? args[hi + 1] : null);
  console.log(`[INFOGRAPHIC] ${r.png}\n--- caption (${r.caption.length} chars) ---\n${r.caption}`);
}
