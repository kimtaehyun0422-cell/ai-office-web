/*
 * AI 오피스 — LG 엑사원(K-EXAONE) 직원 (엑사원)
 * ------------------------------------------------------------
 * 외부 npm 패키지 없이 Node 18+ 의 내장 fetch 만 씁니다.
 *
 * 인증
 *  - EXAONE API Platform(docs.exaone.ai)에서 받은 키를
 *    `Authorization: Bearer <EXAONE_API_KEY>` 헤더로 보냅니다.
 *
 * 엔드포인트 (OpenAI 호환)
 *  - POST {base}/chat/completions     기본 base: https://api.exaone.ai/v1
 *  - model: k-exaone_v2.5  (밑줄까지 그대로)
 *  - 응답: choices[0].message.content  (추론 과정 reasoning_content 는 쓰지 않음)
 *
 * 참고
 *  - 텍스트 전용 모델입니다. 사진은 보낼 수 없어 파일 이름만 알려 줍니다.
 *  - 추론(thinking)은 끌 수 없고 max_tokens 에 추론 토큰이 포함됩니다.
 *    그래서 기본 max_tokens 를 넉넉히 두고 reasoning_effort 를 low 로 씁니다.
 */
'use strict';

const API_BASE = 'https://api.exaone.ai/v1';
const DEFAULT_MODEL = 'k-exaone_v2.5';
// 60초로는 무료 API 추론이 끝나기 전에 끊기는 일이 있었습니다(응답이 보통 35~70초).
// 90초로 늘립니다. (미니앱 팀장 프록시·화면 폴링 상한 150초 안에 들어옵니다)
const DEFAULT_TIMEOUT_MS = 90000;
const CONTEXT_MESSAGES = 12;
const DEFAULT_MAX_TOKENS = 3072;
const REASONING_EFFORT = 'low';

// 서버가 agents 목록에 자동으로 넣는 엑사원 정보
const AGENT = {
  id: 'exaone',
  name: '엑사원',
  role: '한국어 특화 · 실무 다듬기',
  subtitle: 'K-EXAONE · 문장 다듬기',
  emoji: '🇰🇷',
  color: '#a50034',
  heartbeatSec: 25,
  lastSeen: null
};

const SYSTEM_PROMPT = [
  "너는 '엑사원'이라는 이름으로 일하는 AI 오피스의 직원이다.",
  '- 항상 한국어 존댓말로, 짧고 분명하게 답한다. 인사말이나 자기소개를 길게 늘어놓지 않는다.',
  '- 맡은 역할은 한국어 문장 다듬기와 실무 정리다. 어색한 표현을 자연스러운 한국어로 고치고, 보고·안내·메일 같은 실무 문장을 바로 쓸 수 있게 정리한다.',
  '- 비서실 지시에서는 지시 하나에 답장 하나만 쓴다. 모르는 것은 모른다고 말하고, 확인이 필요하면 무엇을 확인해야 하는지 한 줄로 적는다.',
  '- 회의방에서는 네 차례에 한 번만 발언한다(3~5문장). 앞사람 말을 짧게 받아 이어 가고, 다른 직원(메타 뮤즈, 피클AI, 제미나이)에게 말을 걸 때는 @이름을 붙인다.',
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

// 텍스트 전용 모델이라 사진 내용은 보낼 수 없습니다. 파일 이름만 알려 줍니다.
function fileNote(attachments) {
  if (!Array.isArray(attachments) || !attachments.length) return '';
  const names = attachments.map((a) => (a && (a.name || a.url)) ? String(a.name || a.url) : '파일');
  return ' [첨부: ' + names.join(', ') + ']';
}

// 대화 한 줄을 "이름: 내용" 형태로 만듭니다. (모델이 화자를 구분할 수 있게)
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

// 최근 메시지를 OpenAI 호환 messages 배열로 바꿉니다. (같은 역할은 한 줄로 합침)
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

// 마지막에 "이제 네가 답해라" 지시를 붙입니다. (마지막이 user 면 같은 턴에 이어 붙임)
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
  const temperature = Number.isFinite(Number(req.temperature)) ? Number(req.temperature) : 0.7;
  const maxTokens = Number(req.maxOutputTokens) > 0
    ? Math.min(8192, Math.round(Number(req.maxOutputTokens)))
    : DEFAULT_MAX_TOKENS;
  const body = {
    model: String(req.model || DEFAULT_MODEL),
    messages: [{ role: 'system', content: systemPrompt }].concat(turns),
    // 추론 토큰이 여기에 함께 들어가므로 넉넉히 잡습니다.
    max_tokens: maxTokens,
    temperature,
    stream: false
  };
  // 응답이 빨리 오도록 추론 강도를 낮춥니다. (K-EXAONE 전용 옵션)
  if (req.reasoningEffort !== null && req.reasoningEffort !== false) {
    body.reasoning_effort = String(req.reasoningEffort || REASONING_EFFORT);
  }
  return body;
}

// choices[0].message.content 만 꺼냅니다. (reasoning_content 는 최종 답변이 아님)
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

function isTimeoutError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const msg = String(err.message || err);
  return err.timeout === true || name === 'TimeoutError' || name === 'AbortError'
    || /abort|timeout|timed out|시간 초과/i.test(msg);
}

// 끊긴 오류를 로그에 남기기 좋은 Error 로 바꿉니다. (err.timeout = true)
function timeoutError(timeoutMs, cause) {
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_TIMEOUT_MS;
  const label = ms >= 1000 ? Math.round(ms / 1000) + '초' : ms + 'ms';
  const err = new Error('EXAONE 응답이 ' + label + ' 안에 오지 않았습니다. (시간 초과)');
  err.timeout = true;
  err.timeoutMs = ms;
  err.cause = cause;
  return err;
}

function createClient(options) {
  const opts = options || {};
  const apiKey = String(opts.apiKey || '').trim();
  const model = String(opts.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const baseUrl = String(opts.baseUrl || API_BASE).trim() || API_BASE;
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const reasoningEffort = opts.reasoningEffort === undefined ? REASONING_EFFORT : opts.reasoningEffort;

  async function generate(request) {
    if (!apiKey) throw new Error('EXAONE_API_KEY 가 없습니다.');
    if (typeof fetchImpl !== 'function') throw new Error('fetch 를 쓸 수 없습니다. (Node 18 이상 필요)');

    const req = request || {};
    const usedModel = String(req.model || model).trim() || model;
    const body = buildRequestBody(Object.assign({}, req, { model: usedModel, reasoningEffort }));
    const turns = body.messages.filter((m) => m.role !== 'system');
    if (!turns.length) throw new Error('보낼 대화 내용이 없습니다.');

    const url = endpoint(baseUrl);
    const init = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey
      },
      body: JSON.stringify(body)
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(timeoutMs);
    }

    let res;
    try {
      res = await fetchImpl(url, init);
    } catch (err) {
      // 추론이 길어 시간 초과로 끊기면 표시를 달아 올립니다.
      if (isTimeoutError(err)) throw timeoutError(timeoutMs, err);
      throw err;
    }
    const raw = await res.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }

    if (!res.ok) {
      const detail = data && data.error && data.error.message
        ? data.error.message
        : (data && data.message ? data.message : String(raw || '').slice(0, 300));
      const err = new Error('EXAONE API 오류 ' + res.status + (detail ? ': ' + detail : ''));
      err.status = res.status;
      throw err;
    }

    const reason = finishReason(data);
    if (reason) {
      const err = new Error('EXAONE 응답이 비어 있습니다. (이유: ' + reason + ')');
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
  REASONING_EFFORT,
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
  isTimeoutError,
  timeoutError,
  createClient
};
