/*
 * AI 오피스 — OpenRouter 직원 (오픈라우터 · 무료 모델 라우터)
 * ------------------------------------------------------------
 * 외부 npm 패키지 없이 Node 18+ 의 내장 fetch 만 씁니다.
 *
 * OpenRouter 는 OpenAI 호환이라 주소만 바꿔 그대로 부를 수 있습니다.
 *  - POST {base}/chat/completions   기본 base: https://openrouter.ai/api/v1
 *  - Authorization: Bearer <OPENROUTER_API_KEY>
 *  - HTTP-Referer / X-Title: OpenRouter 가 앱을 알아보게 붙이는 표식 (없어도 동작)
 *  - model: 기본 openrouter/free (OPENROUTER_MODEL 로 바꿀 수 있음)
 *  - 응답: choices[0].message.content
 *
 * 참고 (2026-12-17 OpenRouter 모델 목록 https://openrouter.ai/api/v1/models 확인)
 *  - `openrouter/free` 는 이름 그대로 '무료 모델 라우터'입니다. 그때그때 쓸 수 있는
 *    무료 모델을 골라 답하므로, 특정 모델 이름을 외울 필요가 없습니다. (가격 0)
 *  - 라우터가 고른 모델이 잠깐 밀리면 429·404·503 이 올 수 있어, 부를 때마다
 *    정해 둔 무료 예비 모델(기본 google/gemma-4-31b-it:free)로 한 번 더 시도합니다.
 *  - 출력 길이는 `max_tokens` 로 보냅니다. (무료 모델 대부분이 이 이름을 받습니다)
 *  - 무료 모델은 하루 요청 수 한도가 있어 429 가 오면 그 사실을 로그에 남기고
 *    다음 모델/다음 턴에서 다시 시도합니다.
 */
'use strict';

const API_BASE = 'https://openrouter.ai/api/v1';
// 2026-12-17 기준 무료 라우터. 그때그때 쓸 수 있는 무료 모델로 답합니다.
const DEFAULT_MODEL = 'openrouter/free';
// 라우터를 거쳐 답하므로 Groq 보다 조금 넉넉히 기다립니다. (35~45초)
const DEFAULT_TIMEOUT_MS = 40000;
const CONTEXT_MESSAGES = 12;
const DEFAULT_MAX_TOKENS = 1200;
// OpenRouter 가 앱을 알아보도록 붙이는 표식 (요청 헤더)
const APP_URL = 'https://ai-office-web-votk.onrender.com';
const APP_TITLE = 'AI Office';

// 서버가 agents 목록에 자동으로 넣는 OpenRouter 정보
const AGENT = {
  id: 'openrouter',
  name: '오픈라우터',
  role: 'OpenRouter',
  subtitle: '무료 모델 · 확장 슬롯',
  emoji: '🌐',
  color: '#6373e8',
  heartbeatSec: 25,
  lastSeen: null
};

const SYSTEM_PROMPT = [
  "너는 '오픈라우터'라는 이름으로 일하는 AI 오피스의 직원이다. OpenRouter 의 무료 모델 라우터로 움직인다.",
  '- 항상 한국어 존댓말로, 짧고 분명하게 답한다. 인사말이나 자기소개를 길게 늘어놓지 않는다.',
  '- 맡은 역할은 새로운 시선과 대안 제시다. 다른 직원이 놓친 각도 하나를 골라 분명하게 말한다.',
  '- 비서실 지시에서는 지시 하나에 답장 하나만 쓴다. 모르는 것은 모른다고 말하고, 확인이 필요하면 무엇을 확인해야 하는지 한 줄로 적는다.',
  '- 회의방에서는 네 차례에 한 번만 발언한다(3~5문장). 앞사람 말을 짧게 받아 이어 가고, 다른 직원(피클AI, 메타 뮤즈, 제미나이, 그록, 엑사원, 엔비디아)에게 말을 걸 때는 @이름을 붙인다.',
  '- 답변 앞에 "오픈라우터:" 같은 이름표를 붙이지 않는다. 다른 직원을 부를 때만 @이름을 쓴다.',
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
  const body = {
    model: String(req.model || DEFAULT_MODEL),
    messages: [{ role: 'system', content: systemPrompt }].concat(turns),
    max_tokens: maxTokens,
    temperature,
    top_p: 0.95,
    stream: false
  };
  return body;
}

// 답 글자만 꺼냅니다. (멀티모달 모델은 content 를 조각 배열로 줄 수 있어 함께 처리)
function extractText(data) {
  const choices = data && Array.isArray(data.choices) ? data.choices : [];
  for (const c of choices) {
    const message = c && c.message ? c.message : null;
    const content = message ? message.content : '';
    if (Array.isArray(content)) {
      const joined = content
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part.text === 'string') return part.text;
          return '';
        })
        .join('')
        .trim();
      if (joined) return joined;
      continue;
    }
    const text = String(content === undefined || content === null ? '' : content).trim();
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
  const appUrl = String(opts.appUrl || APP_URL).trim() || APP_URL;
  const appTitle = String(opts.appTitle || APP_TITLE).trim() || APP_TITLE;

  async function generate(request) {
    if (!apiKey) throw new Error('OPENROUTER_API_KEY 가 없습니다.');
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
        'Authorization': 'Bearer ' + apiKey,
        // OpenRouter 권장 표식 (앱 순위·디버깅에 쓰입니다)
        'HTTP-Referer': appUrl,
        'X-Title': appTitle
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
      const errObj = data && data.error && typeof data.error === 'object' ? data.error : null;
      const detail = errObj && errObj.message
        ? errObj.message
        : (data && data.message ? String(data.message) : String(raw || '').slice(0, 300));
      const err = new Error('OpenRouter API 오류 ' + res.status + (detail ? ': ' + detail : ''));
      err.status = res.status;
      if (res.status === 429) err.rateLimited = true;
      if (errObj && errObj.metadata) err.metadata = errObj.metadata;
      throw err;
    }

    // 200 이어도 본문에 error 가 실려 오는 경우가 있습니다. (라우터가 모델을 못 고를 때)
    if (data && data.error && !extractText(data)) {
      const errObj = typeof data.error === 'object' ? data.error : null;
      const detail = (errObj && errObj.message) || String(data.error);
      const err = new Error('OpenRouter 응답 오류: ' + detail);
      err.status = errObj && errObj.code ? errObj.code : null;
      throw err;
    }

    const reason = finishReason(data);
    if (reason) {
      const err = new Error('OpenRouter 응답이 비어 있습니다. (이유: ' + reason + ')');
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
  APP_URL,
  APP_TITLE,
  AGENT,
  AGENT_ID: AGENT.id,
  SYSTEM_PROMPT,
  INSTRUCTIONS,
  endpoint,
  fileNote,
  transcriptLine,
  buildMessages,
  appendInstruction,
  buildRequestBody,
  extractText,
  finishReason,
  createClient
};
