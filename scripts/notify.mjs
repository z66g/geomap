/**
 * 인포그래픽 렌더 → 텔레그램 전송 (실패 시 기존 텍스트 알림으로 폴백)
 *   node scripts/notify.mjs
 */
import { readFileSync } from 'fs';
import { renderInfographic } from './render-infographic.mjs';
import { sendInfographic, sendTelegram, sendTelegramError } from './notify-telegram.mjs';

const out = '/tmp/geomap-weekly.png';
try {
  const { png, caption } = await renderInfographic(out);
  const ok = await sendInfographic(png, caption);
  if (!ok) throw new Error('sendPhoto failed');
} catch (err) {
  console.warn(`[NOTIFY] infographic path failed (${err.message}) — text fallback`);
  const news = JSON.parse(readFileSync(new URL('../data/news.json', import.meta.url), 'utf8'));
  const cu = JSON.parse(readFileSync(new URL('../data/country-updates.json', import.meta.url), 'utf8'));
  await sendTelegram(news.items, Object.keys(cu.updates || {}).length, Object.keys(cu.connections || {}).length, '-');
  if (!process.env.TELEGRAM_BOT_TOKEN) process.exit(0);
  await sendTelegramError(`인포그래픽 생성 실패 → 텍스트로 대체: ${err.message}`);
}
