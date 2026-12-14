/*
 * AI 오피스 — NVIDIA NIM 직원 (엔비디아)
 * ------------------------------------------------------------
 * 외부 npm 패키지 없이 Node 18+ 의 내장 fetch 만 씁니다.
 *
 * NVIDIA NIM 은 OpenAI 호환이라 주소만 바꿔 그대로 부를 수 있습니다.
 *  - POST {base}/chat/completions   기본 base: https://integrate.api.nvidia.com/v1
 *  - Authorization: Bearer <NVIDIA_API_KEY>
 *  - model: 기본 nvidia/nemotron-3-ultra-550b-a55b (NVIDIA_MODEL 로 바꿀 수 있음)
 *  - 응답: choices[0].message.content
 *
 * 참고
 *  - 무료 크레딧이 붙은 계정에서 쓸 수 있고, 모델마다 제공 여부가 다릅니다.
 *  - 모델이 내려가면 404/400 이 오므로 서버가 예비 모델을 시도합니다.
 */
'use strict';

const API_BASE = 'https://integrate.api.nvidia.com/v1';
// 2026-12-14 실호출 검증: 4~6초대에 한국어 답이 자연스럽게 나오고 추론 토큰을 아껴 씁니다.
const DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
const DEFAULT_TIMEOUT_MS = 30000;
const CONTEXT_MESSAGES = 12;
const DEFAULT_MAX_TOKENS = 1200;

// 서버가 agents 목록에 자동으로 넣는 엔비디아 정보
const AGENT = {
  id: 'nvidia',
  name: '엔비디아',
  role: '오픈모델 · 다각도 분석',
  subtitle: 'NVIDIA NIM · 다른 시각',
  emoji: '🟢',
  color: '#76b900',
  heartbeatSec: 25,
  lastSeen: null
};

const SYSTEM_PROMPT = [
  "너는 '엔비디아'라는 이름으로 일하는 AI 오피스의 직원이다. NVIDIA NIM 의 오픈 모델로 움직인다.",
  '- 항상 한국어 존댓말로, 짧고 분명하게 답한다. 인사말이나 자기소개를 길게 늘어놓지 않는다.',
  '- 맡은 역할은 다각도 분석이다. 다른 직원이 놓친 위험·반대 의견·대안을 짚어 주고, 결론에는 조건과 근거를 함께 적는다.',
  '- 비서실 지시에서는 지시 하나에 답장 하나만 쓴다. 모르는 것은 모른다고 말하고, 확인이 필요하면 무엇을 확인해야 하는지 한 줄로 적는다.',
  '- 회의방에서는 네 차례에 한 번만 발언한다(3~5문장). 앞사람 말을 짧게 받아 이어 가고, 다른 직원(메타 뮤즈, 피클AI, 제미나이, 엑사원)에게 말을 걸 때는 @이름을 붙인다.',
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

// 최근 메시지를 OpenAI 호환 messages 배열로 바꿉니다.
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
  const temperature = Number.isFinite(Number(req.temperature)) ? Number(req.temperature) : 0.7;
  const maxTokens = Number(req.maxOutputTokens) > 0
    ? Math.min(8192, Math.round(Number(req.maxOutputTokens)))
    : DEFAULT_MAX_TOKENS;
  return {
    model: String(req.model || DEFAULT_MODEL),
    messages: [{ role: 'system', content: systemPrompt }].concat(turns),
    max_tokens: maxTokens,
    temperature,
    top_p: 0.95,
    stream: false
  };
}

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
    if (!apiKey) throw new Error('NVIDIA_API_KEY 가 없습니다.');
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
      const err = new Error('NVIDIA API 오류 ' + res.status + (detail ? ': ' + detail : ''));
      err.status = res.status;
      throw err;
    }

    const reason = finishReason(data);
    if (reason) {
      const err = new Error('NVIDIA 응답이 비어 있습니다. (이유: ' + reason + ')');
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
  buildRequestBody,
  extractText,
  finishReason,
  createClient
};
