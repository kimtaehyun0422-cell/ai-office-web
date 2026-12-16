/*
 * AI 오피스 — Google Gemini 직원 (제미나이)
 * ------------------------------------------------------------
 * 외부 npm 패키지 없이 Node 18+ 의 내장 fetch 만 씁니다.
 *
 * 인증 (중요)
 *  - Google AI Studio 의 새 키(`AQ.` 로 시작)는 `x-goog-api-key` 헤더로 보냅니다.
 *    `Authorization: Bearer ...` 를 쓰면 400/401 이 납니다.
 *
 * 엔드포인트
 *  - POST {base}/models/{model}:generateContent
 *    기본 base: https://generativelanguage.googleapis.com/v1beta
 *    기본 model: gemini-2.5-flash
 */
'use strict';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'gemini-2.5-flash';
// 2026-12-16: 20초는 2.5-flash 가 붐빌 때 자주 끊겼습니다(첫 시도만 20초 초과 → 무응답).
// 35초로 늘리고, 시간 초과면 예비 모델로 한 번 더 시도합니다.
const DEFAULT_TIMEOUT_MS = 35000;
const CONTEXT_MESSAGES = 12;

// 서버가 agents 목록에 자동으로 넣는 제미나이 정보
const AGENT = {
  id: 'gemini',
  name: '제미나이',
  role: 'Gemini',
  subtitle: '분석 · 아이디어',
  emoji: '✨',
  color: '#4285f4',
  heartbeatSec: 25,
  lastSeen: null
};

const SYSTEM_PROMPT = [
  "너는 '제미나이'라는 이름으로 일하는 AI 오피스의 직원이다.",
  '- 항상 한국어 존댓말로, 짧고 분명하게 답한다. 인사말이나 자기소개를 길게 늘어놓지 않는다.',
  '- 맡은 역할은 분석과 아이디어다. 대화 맥락을 읽고 핵심을 짚어 주며, 필요하면 바로 할 수 있는 다음 단계를 제안한다.',
  '- 비서실 지시에서는 지시 하나에 답장 하나만 쓴다. 모르는 것은 모른다고 말하고, 확인이 필요하면 무엇을 확인해야 하는지 한 줄로 적는다.',
  '- 회의방에서는 네 차례에 한 번만 발언한다(3~5문장). 앞사람 말을 짧게 받아 이어 가고, 다른 직원(메타 뮤즈, 피클AI)에게 말을 걸 때는 @이름을 붙인다.',
  '- 목록은 필요할 때만 짧게 쓴다. 이모지는 한두 개까지만 쓴다.',
  '- 확실하지 않은 사실은 단정하지 않는다. 없는 정보를 지어내지 않는다.'
].join('\n');

const INSTRUCTIONS = {
  directive: '위 지시에 지금 답장해 줘. 한국어로 간결하게, 2~4문장.',
  chat: '위 메시지에 답해 줘. 한국어로 간결하게, 2~4문장.',
  meeting: '지금 회의방에서 네 차례야. 위 흐름을 이어서 한 번만 발언해 줘. 한국어로 3~5문장.'
};

function endpoint(baseUrl, model) {
  const base = String(baseUrl || API_BASE).replace(/\/+$/, '');
  return base + '/models/' + encodeURIComponent(String(model || DEFAULT_MODEL)) + ':generateContent';
}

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

// 최근 메시지를 Gemini contents 형식으로 바꿉니다. (user / model 교대, 같은 역할은 합침)
function buildContents(messages, options) {
  const opts = options || {};
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : CONTEXT_MESSAGES;
  const list = (Array.isArray(messages) ? messages : []).slice(-limit);

  const turns = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const line = transcriptLine(m);
    const role = isUserTurn(m) ? 'user' : 'model';
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.parts[0].text += '\n' + line;
    else turns.push({ role, parts: [{ text: line }] });
  }

  // Gemini 는 대화가 model 발언으로 시작하는 것을 좋아하지 않아 앞에 맥락 표시를 둡니다.
  if (turns.length && turns[0].role === 'model') {
    turns.unshift({ role: 'user', parts: [{ text: '(지금까지의 대화 맥락)' }] });
  }
  return turns;
}

// 마지막에 "이제 네가 답해라" 지시를 붙입니다. (마지막이 user 면 같은 턴에 이어 붙임)
function appendInstruction(contents, instruction) {
  const text = String(instruction || '').trim();
  const out = (Array.isArray(contents) ? contents : []).map((turn) => ({
    role: turn.role,
    parts: turn.parts.map((p) => ({ text: String(p && p.text ? p.text : '') }))
  }));
  if (!text) return out;
  const last = out[out.length - 1];
  if (last && last.role === 'user') {
    out[out.length - 1] = { role: 'user', parts: [{ text: last.parts.map((p) => p.text).join('\n') + '\n\n' + text }] };
  } else {
    out.push({ role: 'user', parts: [{ text }] });
  }
  return out;
}

function buildRequestBody(request) {
  const req = request || {};
  const contents = Array.isArray(req.contents) && req.contents.length
    ? req.contents
    : buildContents(req.messages || [], req.options || {});
  const systemPrompt = String(req.systemPrompt || SYSTEM_PROMPT);
  const temperature = Number.isFinite(Number(req.temperature)) ? Number(req.temperature) : 0.7;
  const maxOutputTokens = Number(req.maxOutputTokens) > 0 ? Math.min(8192, Math.round(Number(req.maxOutputTokens))) : 800;
  return {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: { temperature, topP: 0.95, maxOutputTokens }
  };
}

// generateContent 응답에서 글자만 꺼냅니다. (생각(thought) 조각은 답변이 아니므로 건너뜁니다)
function extractText(data) {
  const candidates = data && Array.isArray(data.candidates) ? data.candidates : [];
  for (const c of candidates) {
    const parts = c && c.content && Array.isArray(c.content.parts) ? c.content.parts : [];
    const text = parts
      .filter((p) => p && p.thought !== true)
      .map((p) => String(p && p.text ? p.text : ''))
      .join('')
      .trim();
    if (text) return text;
  }
  return '';
}

function blockReason(data) {
  const feedback = data && data.promptFeedback;
  if (feedback && feedback.blockReason) return String(feedback.blockReason);
  const candidates = data && Array.isArray(data.candidates) ? data.candidates : [];
  const c = candidates[0];
  if (c && c.finishReason && c.finishReason !== 'STOP' && !extractText(data)) return String(c.finishReason);
  return null;
}

// fetch 가 시간 초과(AbortSignal.timeout)나 중단으로 끊긴 오류인지 판별합니다.
function isTimeoutError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const msg = String(err.message || err);
  return err.timeout === true || name === 'TimeoutError' || name === 'AbortError'
    || /abort|timeout|timed out|시간 초과/i.test(msg);
}

// 끊긴 오류를 로그와 예비 모델 판단에 쓰기 좋은 Error 로 바꿉니다. (err.timeout = true)
function timeoutError(timeoutMs, cause) {
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_TIMEOUT_MS;
  const label = ms >= 1000 ? Math.round(ms / 1000) + '초' : ms + 'ms';
  const err = new Error('Gemini 응답이 ' + label + ' 안에 오지 않았습니다. (시간 초과)');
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

  async function generate(request) {
    if (!apiKey) throw new Error('GEMINI_API_KEY 가 없습니다.');
    if (typeof fetchImpl !== 'function') throw new Error('fetch 를 쓸 수 없습니다. (Node 18 이상 필요)');

    const req = request || {};
    const usedModel = String(req.model || model).trim() || model;
    const body = buildRequestBody(req);
    if (!body.contents.length) throw new Error('보낼 대화 내용이 없습니다.');

    const url = endpoint(baseUrl, usedModel);
    const init = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // AQ. 키는 이 헤더로 보내야 합니다. (Authorization: Bearer 는 400/401)
        'x-goog-api-key': apiKey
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
      // 시간 초과(abort)는 그대로 던지지 않고 표시를 달아 올립니다. (서버가 예비 모델로 재시도)
      if (isTimeoutError(err)) throw timeoutError(timeoutMs, err);
      throw err;
    }
    const raw = await res.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }

    if (!res.ok) {
      const detail = data && data.error && data.error.message ? data.error.message : String(raw || '').slice(0, 300);
      const err = new Error('Gemini API 오류 ' + res.status + (detail ? ': ' + detail : ''));
      err.status = res.status;
      throw err;
    }

    const reason = blockReason(data);
    if (reason) {
      const err = new Error('Gemini 응답이 비어 있습니다. (이유: ' + reason + ')');
      err.reason = reason;
      err.blocked = true;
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
  CONTEXT_MESSAGES,
  AGENT,
  AGENT_ID: AGENT.id,
  SYSTEM_PROMPT,
  INSTRUCTIONS,
  endpoint,
  transcriptLine,
  buildContents,
  appendInstruction,
  buildRequestBody,
  extractText,
  blockReason,
  isTimeoutError,
  timeoutError,
  createClient
};
