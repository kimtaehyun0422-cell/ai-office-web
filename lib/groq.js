/*
 * AI 오피스 — Groq 직원 (그록 · GPT-OSS)
 * ------------------------------------------------------------
 * 외부 npm 패키지 없이 Node 18+ 의 내장 fetch 만 씁니다.
 *
 * Groq 은 OpenAI 호환이라 주소만 바꿔 그대로 부를 수 있습니다.
 *  - POST {base}/chat/completions   기본 base: https://api.groq.com/openai/v1
 *  - Authorization: Bearer <GROQ_API_KEY>
 *  - model: 기본 openai/gpt-oss-120b (GROQ_MODEL 로 바꿀 수 있음)
 *  - 응답: choices[0].message.content  (추론 과정은 message.reasoning 으로 따로 옵니다)
 *
 * 참고 (2026-12-16 Groq 문서 확인)
 *  - 출력 길이는 `max_completion_tokens` 를 씁니다. (예전 `max_tokens` 는 폐기 표시)
 *  - gpt-oss 계열만 `reasoning_effort`(low·medium·high)를 받습니다. 다른 모델에 보내면 400 이 납니다.
 *  - gpt-oss 는 `reasoning_format` 을 지원하지 않고, 추론은 `reasoning` 필드로 옵니다.
 *    그래서 답을 꺼낼 때 content 만 쓰고 reasoning 은 버립니다.
 *  - 무료 한도(분당·일일)가 있어 429 가 오면 그 사실을 로그에 남기고 다음 모델/다음 턴에서 다시 시도합니다.
 */
'use strict';

const API_BASE = 'https://api.groq.com/openai/v1';
// 2026-12-16 기준 Groq 무료 한도에서 쓸 수 있는 기본 모델 (빠른 응답 · 한국어 무난)
const DEFAULT_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_TIMEOUT_MS = 25000;
const CONTEXT_MESSAGES = 12;
const DEFAULT_MAX_TOKENS = 1200;

// 서버가 agents 목록에 자동으로 넣는 Groq 정보
const AGENT = {
  id: 'groq',
  name: '그록',
  role: 'Groq',
  subtitle: 'GPT-OSS · 빠른 초안',
  emoji: '⚡',
  color: '#f55036',
  heartbeatSec: 25,
  lastSeen: null
};

const SYSTEM_PROMPT = [
  "너는 '그록'이라는 이름으로 일하는 AI 오피스의 직원이다. Groq 의 GPT-OSS 모델로 움직인다.",
  '- 항상 한국어 존댓말로, 짧고 분명하게 답한다. 인사말이나 자기소개를 길게 늘어놓지 않는다.',
  '- 맡은 역할은 빠른 초안과 요점 정리다. 답을 늘어놓기 전에 결론부터 말하고, 바로 쓸 수 있는 문장·목록으로 준다.',
  '- 비서실 지시에서는 지시 하나에 답장 하나만 쓴다. 모르는 것은 모른다고 말하고, 확인이 필요하면 무엇을 확인해야 하는지 한 줄로 적는다.',
  '- 회의방에서는 네 차례에 한 번만 발언한다(3~5문장). 앞사람 말을 짧게 받아 이어 가고, 다른 직원(피클AI, 메타 뮤즈, 제미나이, 엑사원, 엔비디아)에게 말을 걸 때는 @이름을 붙인다.',
  '- 답변 앞에 "그록:" 같은 이름표를 붙이지 않는다. 다른 직원을 부를 때만 @이름을 쓴다.',
  '- 목록은 필요할 때만 짧게 쓴다. 이모지는 한두 개까지만 쓴다.',
  '- 확실하지 않은 사실은 단정하지 않는다. 없는 정보를 지어내지 않는다.'
].join('\n');

const INSTRUCTIONS = {
  directive: '위 지시에 지금 답장해 줘. 한국어로 간결하게, 2~4문장.',
  chat: '위 메시지에 답해 줘. 한국어로 간결하게, 2~4문장.',
  meeting: '지금 회의방에서 네 차례야. 위 흐름을 이어서 한 번만 발언해 줘. 한국어로 3~5문장.'
};

function endpoint(baseUrl) {
  const base = String(baseUrl || API_BASE).replace(/\/+$/, '');
  return base + '/chat/completions';
}

function fileNote(attachments) {
  if (!Array.isArray(attachments) || !attachments.length) return '';
  const names = attachments.map((a) => (a && (a.name || a.url)) ? String(a.name || a.url) : '파일');
  return ' [첨부: ' + names.join(', ') + ']';
}

function transcriptLine(message) {
  const m = message || {};
  const text = String(m.text === undefined || m.text === null ? '' : m.text).trim();
  const who = m.system ? '시스템' : (m.isAgent ? String(m.senderName || m.sender || 'AI') : '나');
  return who + ': ' + text + fileNote(m.attachments);
}

function isUserTurn(message) {
  const m = message || {};
  if (m.isAgent) return false;
  if (m.system) return false;
  return true;
}

// 최근 메시지를 OpenAI 호환 messages 배열로 바꿉니다. (같은 역할은 한 덩어리로 합침)
function buildMessages(messages, options) {
  const opts = options || {};
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : CONTEXT_MESSAGES;
  const list = (Array.isArray(messages) ? messages : []).slice(-limit);

  const turns = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const line = transcriptLine(m);
    if (!line.trim()) continue;
    const role = isUserTurn(m) ? 'user' : 'assistant';
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content += '\n' + line;
    else turns.push({ role, content: line });
  }
  return turns;
}

function appendInstruction(messages, instruction) {
  const text = String(instruction || '').trim();
  const out = (Array.isArray(messages) ? messages : []).map((turn) => ({
    role: turn.role,
    content: String(turn.content === undefined || turn.content === null ? '' : turn.content)
  }));
  if (!text) return out;
  const last = out[out.length - 1];
  if (last && last.role === 'user') {
    out[out.length - 1] = { role: 'user', content: last.content + '\n\n' + text };
  } else {
    out.push({ role: 'user', content: text });
  }
  return out;
}

// gpt-oss 계열만 reasoning_effort 를 받습니다. (다른 모델에 보내면 400)
function supportsReasoningEffort(model) {
  return /^openai\/gpt-oss/i.test(String(model || ''));
}

function buildRequestBody(request) {
  const req = request || {};
  const systemPrompt = String(req.systemPrompt || SYSTEM_PROMPT);
  const baseTurns = Array.isArray(req.messages) && req.messages.length
    ? req.messages
    : buildMessages(req.chatMessages || [], req.options || {});
  const turns = appendInstruction(baseTurns, req.instruction);
  const temperature = Number.isFinite(Number(req.temperature)) ? Number(req.temperature) : 0.6;
  const maxTokens = Number(req.maxOutputTokens) > 0
    ? Math.min(8192, Math.round(Number(req.maxOutputTokens)))
    : DEFAULT_MAX_TOKENS;
  const model = String(req.model || DEFAULT_MODEL);
  const body = {
    model,
    messages: [{ role: 'system', content: systemPrompt }].concat(turns),
    max_completion_tokens: maxTokens,
    temperature,
    top_p: 0.95,
    stream: false
  };
  if (supportsReasoningEffort(model)) {
    // 회의에서 답이 늦지 않도록 추론은 가볍게 (기본 medium → low)
    body.reasoning_effort = String(req.reasoningEffort || 'low');
  }
  return body;
}

// 답 글자만 꺼냅니다. (reasoning 필드의 추론 과정은 답이 아니므로 건너뜁니다)
function extractText(data) {
  const choices = data && Array.isArray(data.choices) ? data.choices : [];
  for (const c of choices) {
    const message = c && c.message ? c.message : null;
    const text = String(message && message.content !== undefined && message.content !== null ? message.content : '').trim();
    if (text) return text;
  }
  return '';
}

function finishReason(data) {
  const choices = data && Array.isArray(data.choices) ? data.choices : [];
  const c = choices[0];
  if (c && c.finish_reason && c.finish_reason !== 'stop' && !extractText(data)) return String(c.finish_reason);
  return null;
}

function createClient(options) {
  const opts = options || {};
  const apiKey = String(opts.apiKey || '').trim();
  const model = String(opts.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const baseUrl = String(opts.baseUrl || API_BASE).trim() || API_BASE;
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;

  async function generate(request) {
    if (!apiKey) throw new Error('GROQ_API_KEY 가 없습니다.');
    if (typeof fetchImpl !== 'function') throw new Error('fetch 를 쓸 수 없습니다. (Node 18 이상 필요)');

    const req = request || {};
    const usedModel = String(req.model || model).trim() || model;
    const body = buildRequestBody(Object.assign({}, req, { model: usedModel }));
    const turns = body.messages.filter((m) => m.role !== 'system');
    if (!turns.length) throw new Error('보낼 대화 내용이 없습니다.');

    const url = endpoint(baseUrl);
    const init = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': 'Bearer ' + apiKey
      },
      body: JSON.stringify(body)
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(timeoutMs);
    }

    const res = await fetchImpl(url, init);
    const raw = await res.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }

    if (!res.ok) {
      const detail = data && data.error && data.error.message
        ? data.error.message
        : (data && data.message ? String(data.message) : String(raw || '').slice(0, 300));
      const err = new Error('Groq API 오류 ' + res.status + (detail ? ': ' + detail : ''));
      err.status = res.status;
      if (res.status === 429) err.rateLimited = true;
      throw err;
    }

    const reason = finishReason(data);
    if (reason) {
      const err = new Error('Groq 응답이 비어 있습니다. (이유: ' + reason + ')');
      err.reason = reason;
      err.truncated = reason === 'length';
      throw err;
    }
    return { text: extractText(data), raw: data, model: usedModel, status: res.status };
  }

  return { generate, model, baseUrl };
}

module.exports = {
  API_BASE,
  DEFAULT_MODEL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_TOKENS,
  CONTEXT_MESSAGES,
  AGENT,
  AGENT_ID: AGENT.id,
  SYSTEM_PROMPT,
  INSTRUCTIONS,
  endpoint,
  fileNote,
  transcriptLine,
  buildMessages,
  appendInstruction,
  supportsReasoningEffort,
  buildRequestBody,
  extractText,
  finishReason,
  createClient
};
