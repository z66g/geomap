import Anthropic from '@anthropic-ai/sdk';
import { COUNTRY_IDS } from './config.mjs';
import {
  formatArticles, loadCountries,
  buildNewsPrompt, buildCountryUpdatesPrompt, buildConnectionsPrompt
} from './prompts.mjs';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL = 'claude-haiku-4-5';

/**
 * Claude 응답에서 JSON만 추출
 * (간혹 ```json 코드블록으로 감싸서 반환하는 경우 대응)
 */
function extractJson(text) {
  const trimmed = text.trim();
  // 코드블록 제거
  const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (codeBlockMatch) return codeBlockMatch[1];
  // 첫 { 또는 [ 부터 끝까지 추출
  const jsonStart = trimmed.search(/[{[]/);
  if (jsonStart > 0) return trimmed.slice(jsonStart);
  return trimmed;
}

async function callClaude(prompt, maxTokens = 4096) {
  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    temperature: 0.3,
    messages: [{ role: 'user', content: prompt }]
  });
  if (msg.stop_reason === 'max_tokens') {
    throw new Error(`Response truncated at max_tokens=${maxTokens}. Increase limit.`);
  }
  return msg.content[0].text;
}

// ── LLM 호출 ──

export async function generateNews(articles) {
  console.log('[LLM] Generating news...');
  const prompt = buildNewsPrompt(formatArticles(articles));
  const text = await callClaude(prompt, 8192);
  const news = JSON.parse(extractJson(text));
  console.log(`[LLM] News generated: ${news.length} items`);
  return news;
}

export async function generateCountryUpdates(articles) {
  console.log('[LLM] Generating country updates...');
  const prompt = buildCountryUpdatesPrompt(formatArticles(articles), loadCountries());
  const text = await callClaude(prompt, 32000);
  const updates = JSON.parse(extractJson(text));

  const updatedCount = Object.keys(updates).length;
  console.log(`[LLM] Country updates: ${updatedCount}/${COUNTRY_IDS.length} countries updated`);
  return updates;
}

export async function generateConnectionUpdates(articles) {
  console.log('[LLM] Generating connection updates...');
  const prompt = buildConnectionsPrompt(formatArticles(articles));
  const text = await callClaude(prompt, 16000);
  const updates = JSON.parse(extractJson(text));

  const updatedCount = Object.keys(updates).length;
  console.log(`[LLM] Connection updates: ${updatedCount} relations updated`);
  return updates;
}
