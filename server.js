#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 - 의존성 없는 순수 Node.js 서버
 * ------------------------------------------------------------
 * 실행: node server.js
 * 포트: PORT 환경변수 (기본 3000)
 * 데이터: data/store.json
 *
 * 외부 패키지 없이 http, fs, path 만 사용합니다.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// 화면(public/app.js)과 같은 @멘션 규칙을 쓰기 위해 공용 모듈을 불러옵니다.
const Mentions = require('./public/mentions.js');
// Google Gemini 직원(제미나이) — 순수 fetch 로만 부릅니다. (외부 패키지 없음)
const Gemini = require('./lib/gemini.js');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.OFFICE_DATA ? path.resolve(process.env.OFFICE_DATA) : path.join(ROOT, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const OFFICE_KEY = String(process.env.OFFICE_KEY || '').trim();
const OFFICE_TZ = process.env.OFFICE_TZ || 'Asia/Seoul';
const DEMO = process.argv.includes('--demo') || String(process.env.DEMO || '') === '1';

// Gemini 직원 설정 (키가 없으면 기능이 조용히 꺼진 채 기존 동작 그대로)
const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = String(process.env.GEMINI_MODEL || '').trim() || Gemini.DEFAULT_MODEL;
// 테스트·프록시용 주소 바꾸기. 비우면 Google 공식 주소를 씁니다.
const GEMINI_API_URL = String(process.env.GEMINI_API_URL || '').trim() || Gemini.API_BASE;
const GEMINI_TIMEOUT_MS = clampInt(process.env.GEMINI_TIMEOUT_MS, 2000, 60000, Gemini.DEFAULT_TIMEOUT_MS);
const GEMINI_ENABLED = !!GEMINI_API_KEY;
const GEMINI_CONTEXT = Gemini.CONTEXT_MESSAGES;
const GEMINI_MAX_REPLY = 1500;
// 구글이 모델을 단종·라우팅할 때를 대비한 예비 모델 (모델 없음 오류일 때만 시도)
const GEMINI_FALLBACK_MODELS = String(process.env.GEMINI_MODEL_FALLBACKS || 'gemini-3.5-flash-lite,gemini-flash-latest')
  .split(',').map((s) => s.trim()).filter(Boolean);
// 이번 실행에서 실제로 답한 모델 (기본은 GEMINI_MODEL)
let geminiActiveModel = GEMINI_MODEL;

const MAX_TEXT = 4000;
const MAX_MESSAGES = 2000;
const MAX_AGENTS = 5;

// 첨부 한도는 기본 30MB 입니다. 호스팅 메모리에 맞춰 바꾸고 싶으면
// OFFICE_MAX_UPLOAD_BYTES=52428800 처럼 바이트 수를 넣으면 됩니다. (1KB 미만 값은 무시)
const DEFAULT_MAX_UPLOAD_BYTES = 30 * 1024 * 1024; // 30MB
function envUploadBytes(fallback) {
  const n = Number(process.env.OFFICE_MAX_UPLOAD_BYTES);
  return Number.isFinite(n) && n >= 1024 ? Math.floor(n) : fallback;
}
const MAX_UPLOAD_BYTES = envUploadBytes(DEFAULT_MAX_UPLOAD_BYTES);
// base64 는 4/3 로 부풀어 오릅니다. 30MB → 45MB 이고, 작은 한도에서도 JSON 본문이 들어가도록 최소 1MB 를 둡니다.
const MAX_UPLOAD_BODY = Math.max(1024 * 1024, Math.round(MAX_UPLOAD_BYTES * 1.5));
// 화면·안내서에 보이는 한도 표기 (30MB / 512KB 처럼)
function uploadLimitLabel(bytes) {
  if (bytes >= 1024 * 1024) return Math.round(bytes / 1024 / 1024) + 'MB';
  return Math.max(1, Math.round(bytes / 1024)) + 'KB';
}
const MAX_UPLOAD_LABEL = uploadLimitLabel(MAX_UPLOAD_BYTES);
const MAX_ATTACHMENTS = 10;
const MAX_FILE_NAME = 120;
const MAX_MENTIONS = 10;
const DEFAULT_HEARTBEAT = 25;
const DEFAULT_DURATION_MIN = 10;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.hwp': 'application/x-hwp',
  '.hwpx': 'application/x-hwpx',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4'
};

// 업로드 파일 확장자를 정할 때 쓰는 MIME → 확장자 표
const EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/zip': '.zip',
  'application/json': '.json',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.ms-powerpoint': '.ppt'
};

/* ----------------------------- 시간 도우미 ----------------------------- */

const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: OFFICE_TZ, hour12: false,
  hour: '2-digit', minute: '2-digit', second: '2-digit'
});
const dateFmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: OFFICE_TZ, year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
});

function nowIso() { return new Date().toISOString(); }
function nowMs() { return Date.now(); }

function timeLabel(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return timeFmt.format(d);
}

function dateLabel(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return dateFmt.format(d);
}

function agoSec(iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((nowMs() - t) / 1000));
}

/* ------------------------------- 저장소 ------------------------------- */

function defaultStore() {
  return {
    version: 1,
    createdAt: nowIso(),
    settings: { title: 'AI 오피스', pollSeconds: DEFAULT_HEARTBEAT },
    agents: [
      {
        id: 'muse', name: '메타 뮤즈', role: 'Meta Muse', subtitle: '아이디어 · 기획',
        emoji: '🎧', color: '#7c5cf0', heartbeatSec: DEFAULT_HEARTBEAT, lastSeen: null
      },
      {
        id: 'pickle', name: '피클AI', role: 'Pickle AI', subtitle: '실행 · 정리',
        emoji: '🥒', color: '#2f9e5f', heartbeatSec: DEFAULT_HEARTBEAT, lastSeen: null
      }
    ],
    messages: [],
    meeting: {
      active: false, maxTurns: 4, turnCount: 0,
      order: ['muse', 'pickle'], nextAgentId: null,
      startedAt: null, endedAt: null, durationMinutes: DEFAULT_DURATION_MIN
    },
    seq: 0
  };
}

function ensureDataDir() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) { /* ignore */ }
}

function ensureUploadDir() {
  try { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); } catch (_) { /* ignore */ }
}

function migrate(s) {
  const base = defaultStore();
  if (!s || typeof s !== 'object') return base;

  s.version = s.version || 1;
  s.settings = Object.assign({}, base.settings, s.settings || {});
  s.settings.pollSeconds = clampInt(s.settings.pollSeconds, 5, 600, DEFAULT_HEARTBEAT);

  if (!Array.isArray(s.agents) || s.agents.length === 0) s.agents = base.agents;
  s.agents = s.agents.slice(0, MAX_AGENTS).map((a, i) => {
    const seed = base.agents[i] || base.agents[0];
    return {
      id: String(a.id || seed.id || ('agent' + (i + 1))),
      name: String(a.name || seed.name || ('에이전트 ' + (i + 1))).slice(0, 40),
      role: String(a.role || seed.role || 'AI 에이전트').slice(0, 60),
      subtitle: String(a.subtitle || a.role || seed.subtitle || '').slice(0, 60),
      emoji: String(a.emoji || seed.emoji || '🤖').slice(0, 8),
      color: /^#[0-9a-fA-F]{6}$/.test(String(a.color || '')) ? a.color : (seed.color || '#7c5cf0'),
      heartbeatSec: clampInt(a.heartbeatSec, 5, 3600, DEFAULT_HEARTBEAT),
      lastSeen: a.lastSeen || null
    };
  });

  // 에이전트 id 중복 정리
  const seenIds = new Set();
  for (const a of s.agents) {
    let id = a.id;
    let n = 2;
    while (seenIds.has(id)) { id = a.id + n; n += 1; }
    a.id = id;
    seenIds.add(id);
  }

  if (!Array.isArray(s.messages)) s.messages = [];
  s.messages = s.messages
    .filter((m) => m && typeof m === 'object' && typeof m.text === 'string')
    .map((m) => {
      const text = String(m.text).slice(0, MAX_TEXT);
      const mentionInfo = Mentions.parseMentions(text, s.agents);
      return {
        id: Number(m.id) || 0,
        room: m.room === 'chat' ? 'chat' : 'directive',
        sender: String(m.sender || (m.isAgent ? 'agent' : 'user')),
        senderName: String(m.senderName || ''),
        target: m.target ? String(m.target) : null,
        text,
        attachments: migrateAttachments(m.attachments),
        mentions: mentionInfo.ids.slice(0, MAX_MENTIONS),
        mentionAll: mentionInfo.all,
        mentionGroup: m.mentionGroup ? String(m.mentionGroup).slice(0, 40) : null,
        isAgent: !!m.isAgent,
        system: !!m.system,
        createdAt: m.createdAt || nowIso(),
        read: !!m.read,
        readAt: m.readAt || null
      };
    })
    .slice(-MAX_MESSAGES);

  const maxId = s.messages.reduce((m, x) => Math.max(m, x.id), 0);
  s.seq = Math.max(Number(s.seq) || 0, maxId);

  s.meeting = Object.assign({}, base.meeting, s.meeting || {});
  s.meeting.maxTurns = clampInt(s.meeting.maxTurns, 1, 30, 4);
  s.meeting.turnCount = clampInt(s.meeting.turnCount, 0, 9999, 0);
  s.meeting.durationMinutes = clampInt(s.meeting.durationMinutes, 1, 240, DEFAULT_DURATION_MIN);
  if (!Array.isArray(s.meeting.order) || s.meeting.order.length === 0) {
    s.meeting.order = s.agents.map((a) => a.id);
  }
  s.meeting.order = s.meeting.order.filter((id) => s.agents.some((a) => a.id === id));
  if (s.meeting.order.length === 0) s.meeting.order = s.agents.map((a) => a.id);
  if (s.meeting.active && !s.meeting.nextAgentId) {
    s.meeting.nextAgentId = s.meeting.order[s.meeting.turnCount % s.meeting.order.length];
  }
  if (!s.meeting.active) s.meeting.nextAgentId = null;

  return s;
}

function loadStore() {
  ensureDataDir();
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    return migrate(JSON.parse(raw));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      const backup = STORE_FILE + '.broken-' + Date.now() + '.json';
      try { fs.copyFileSync(STORE_FILE, backup); } catch (_) { /* ignore */ }
      console.warn('[AI 오피스] store.json 을 읽지 못해 새로 시작합니다:', err.message);
      console.warn('[AI 오피스] 기존 파일 백업:', backup);
    }
    const fresh = defaultStore();
    saveStore(fresh);
    return fresh;
  }
}

function saveStore(store) {
  ensureDataDir();
  const tmp = STORE_FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    try {
      fs.renameSync(tmp, STORE_FILE);
    } catch (renameErr) {
      // Windows에서 대상 파일이 잠겨 있으면 한 번 더 시도
      try { fs.rmSync(STORE_FILE, { force: true }); } catch (_) { /* ignore */ }
      fs.renameSync(tmp, STORE_FILE);
    }
  } catch (err) {
    console.error('[AI 오피스] 저장 실패:', err.message);
  }
}

let store = loadStore();

/* ------------------------------ Gemini 직원 ------------------------------ */

// 키가 있을 때만 이 객체가 의미를 갖습니다. (없으면 자동 응답을 아예 열지 않음)
const geminiClient = GEMINI_ENABLED
  ? Gemini.createClient({ apiKey: GEMINI_API_KEY, model: GEMINI_MODEL, baseUrl: GEMINI_API_URL, timeoutMs: GEMINI_TIMEOUT_MS })
  : null;

// 한 번에 하나씩만 답하게 해서 같은 지시에 여러 번 답하는 일을 막습니다.
const geminiState = { queue: [], busy: false, handled: new Set() };

function geminiAgent() {
  return store.agents.find((a) => a.id === Gemini.AGENT_ID) || null;
}

function geminiEnabledHere() {
  return GEMINI_ENABLED && !!geminiAgent();
}

// 서버 시작 시 agents 목록에 제미나이를 넣고, 회의 순서에도 끼워 넣습니다.
function ensureGeminiAgent() {
  if (!GEMINI_ENABLED) return false;
  let agent = geminiAgent();
  let changed = false;
  if (!agent) {
    if (store.agents.length >= MAX_AGENTS) {
      console.warn('[AI 오피스] 제미나이를 넣지 못했습니다. 에이전트가 이미 ' + MAX_AGENTS + '명입니다.');
      return false;
    }
    agent = Object.assign({}, Gemini.AGENT, { lastSeen: nowIso() });
    store.agents.push(agent);
    changed = true;
  }
  if (!store.meeting.order.includes(agent.id)) {
    store.meeting.order.push(agent.id);
    if (store.meeting.active && !store.meeting.nextAgentId) {
      store.meeting.nextAgentId = store.meeting.order[store.meeting.turnCount % store.meeting.order.length];
    }
    changed = true;
  }
  agent.lastSeen = nowIso();
  if (changed) saveStore(store);
  return true;
}

// 화면에서 '연결됨'으로 보이도록 heartbeat 를 스스로 유지합니다.
// (디스크에는 2분에 한 번만 적고, 그 사이에는 메모리의 lastSeen 만 갱신합니다.
//  메시지가 오가면 어차피 saveStore 가 함께 저장합니다.)
function startGeminiHeartbeat() {
  if (!GEMINI_ENABLED) return;
  let savedAt = 0;
  const beat = () => {
    const agent = geminiAgent();
    if (!agent) return;
    agent.lastSeen = nowIso();
    if (nowMs() - savedAt >= 120000) {
      savedAt = nowMs();
      saveStore(store);
    }
  };
  beat();
  const timer = setInterval(beat, Math.max(10, DEFAULT_HEARTBEAT - 5) * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

// 글 안에 @제미나이 · @gemini · @all 이 있는지 (@all 은 parseMentions 가 all 로 잡아 줍니다)
function mentionsGemini(text) {
  const agent = geminiAgent();
  if (!agent) return false;
  const info = Mentions.parseMentions(String(text || ''), [agent]);
  return !!info.all || info.ids.includes(agent.id);
}

/**
 * 제미나이에게 답을 시킵니다.
 * mode: 'directive' (1:1 지시) · 'chat' (회의방 일반 멘션) · 'meeting' (회의 차례)
 */
function enqueueGeminiReply(item) {
  if (!geminiEnabledHere() || !item) return false;
  const key = item.triggerId ? String(item.triggerId) : '';
  if (key && geminiState.handled.has(key)) return false;
  if (key) {
    geminiState.handled.add(key);
    if (geminiState.handled.size > 500) geminiState.handled.clear();
  }
  geminiState.queue.push(item);
  processGeminiQueue();
  return true;
}

async function processGeminiQueue() {
  if (geminiState.busy) return;
  geminiState.busy = true;
  try {
    while (geminiState.queue.length) {
      const item = geminiState.queue.shift();
      try {
        await replyAsGemini(item);
      } catch (err) {
        // 오류는 로그만 남기고 서버는 계속 돌아갑니다.
        console.error('[AI 오피스] 제미나이 응답 실패:', err && err.message ? err.message : err);
      }
    }
  } finally {
    geminiState.busy = false;
  }
}

// 모델이 없거나 단종되어 "not found" 가 오면 예비 모델로 한 번 더 시도합니다.
function isModelUnavailable(err) {
  if (!err) return false;
  if (err.status === 404) return true;
  const msg = String(err.message || '').toLowerCase();
  return /not found|not_found|is not supported|no longer available|does not exist|unknown model|unsupported model/.test(msg);
}

async function generateWithModelFallback(request) {
  const models = [geminiActiveModel].concat(GEMINI_FALLBACK_MODELS)
    .filter((m, i, arr) => m && arr.indexOf(m) === i);
  let lastErr = null;
  for (const model of models) {
    try {
      const result = await geminiClient.generate(Object.assign({}, request, { model }));
      if (result.model && result.model !== geminiActiveModel) {
        geminiActiveModel = result.model;
        console.log('[AI 오피스] 제미나이는 ' + geminiActiveModel + ' 모델로 답합니다.');
      }
      return result;
    } catch (err) {
      lastErr = err;
      if (!isModelUnavailable(err)) throw err;
      console.warn('[AI 오피스] 모델 ' + model + ' 을(를) 쓸 수 없어 다음 모델을 시도합니다:', err.message);
    }
  }
  throw lastErr || new Error('Gemini 모델을 찾지 못했습니다.');
}

async function replyAsGemini(item) {
  const agent = geminiAgent();
  if (!agent || !geminiClient) return false;

  // 회의 차례는 부르는 사이에 바뀌었을 수 있어, 부르기 전에 한 번 더 확인합니다.
  const isMeetingTurn = () => store.meeting.active && store.meeting.nextAgentId === agent.id;
  if (item.mode === 'meeting' && !isMeetingTurn()) return false;

  const room = item.room === 'chat' ? 'chat' : 'directive';
  const recent = store.messages.filter((m) => m.room === room).slice(-GEMINI_CONTEXT);
  const instruction = Gemini.INSTRUCTIONS[item.mode] || Gemini.INSTRUCTIONS[room] || Gemini.INSTRUCTIONS.directive;
  const contents = Gemini.appendInstruction(Gemini.buildContents(recent, { limit: GEMINI_CONTEXT }), instruction);

  const result = await generateWithModelFallback({
    contents,
    systemPrompt: Gemini.SYSTEM_PROMPT,
    temperature: item.mode === 'meeting' ? 0.8 : 0.6,
    maxOutputTokens: 1024
  });

  const text = String(result && result.text ? result.text : '').trim().slice(0, GEMINI_MAX_REPLY);
  if (!text) {
    console.warn('[AI 오피스] 제미나이 응답이 비어 있어 건너뜁니다.');
    return false;
  }

  // 답을 만드는 사이 회의가 끝났거나 차례가 넘어갔으면 늦은 답은 버립니다.
  if (room === 'chat' && store.meeting.active && store.meeting.nextAgentId !== agent.id) return false;
  if (item.mode === 'meeting' && !isMeetingTurn()) return false;

  agent.lastSeen = nowIso();
  const posted = addMessage({
    room,
    sender: agent.id,
    senderName: agent.name,
    target: room === 'directive' ? 'user' : null,
    text,
    isAgent: true
  });

  if (room === 'directive') markDirectiveRead(agent.id);
  if (room === 'chat' && isMeetingTurn()) advanceMeetingTurn();
  saveStore(store);

  console.log('[AI 오피스] 제미나이 발언 #' + posted.id + ' (' + room + '/' + item.mode + ')');
  return true;
}

// 사용자가 보낸 메시지에서 제미나이를 부른 경우
function triggerGeminiFromUser(room, created, text) {
  if (!geminiEnabledHere() || !Array.isArray(created) || !created.length) return;
  const trigger = created[0];

  if (room === 'directive') {
    // target 이 제미나이거나, @제미나이/@gemini/@all 로 지시한 경우 (@all 은 제미나이 몫이 따로 생깁니다)
    if (!created.some((m) => m.target === Gemini.AGENT_ID)) return;
    enqueueGeminiReply({ room: 'directive', mode: 'directive', triggerId: trigger.id, text });
    return;
  }

  // 회의방: 진행 중인 회의에서는 발언 순서가 우선입니다.
  if (store.meeting.active) {
    if (store.meeting.nextAgentId === Gemini.AGENT_ID) {
      enqueueGeminiReply({ room: 'chat', mode: 'meeting', triggerId: trigger.id, text });
    }
    return;
  }
  if (!mentionsGemini(text)) return;
  enqueueGeminiReply({ room: 'chat', mode: 'chat', triggerId: trigger.id, text });
}

// 다른 에이전트의 발언에는 회의 차례일 때만 반응합니다. (에이전트끼리 무한 핑퐁 방지)
function triggerGeminiFromAgent(room, senderId, messageId) {
  if (!geminiEnabledHere() || room !== 'chat') return;
  if (senderId === Gemini.AGENT_ID) return;
  if (!store.meeting.active || store.meeting.nextAgentId !== Gemini.AGENT_ID) return;
  enqueueGeminiReply({ room: 'chat', mode: 'meeting', triggerId: messageId, text: '' });
}

if (GEMINI_ENABLED) ensureGeminiAgent();

/* ------------------------------ 공통 도우미 ------------------------------ */

function clampInt(value, min, max, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/* ------------------------------- 첨부 파일 ------------------------------- */

// 사람이 올린 원래 이름을 화면·헤더에 쓸 수 있게 다듬습니다. (경로·제어문자 제거)
function cleanFileName(raw) {
  let name = String(raw === undefined || raw === null ? '' : raw)
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  if (!name || name === '.' || name === '..') name = 'file';
  const chars = Array.from(name);
  if (chars.length > MAX_FILE_NAME) {
    const dot = name.lastIndexOf('.');
    let ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : '';
    if (!/^\.[A-Za-z0-9]{1,10}$/.test(ext)) ext = '';
    name = chars.slice(0, MAX_FILE_NAME - ext.length).join('') + ext;
  }
  return name;
}

// 저장 파일 확장자: 원래 이름의 확장자를 우선 쓰고, 없으면 MIME 으로 정합니다.
function uploadExt(name, mimeType) {
  const fromName = path.extname(name || '').toLowerCase();
  if (/^\.[a-z0-9]{1,10}$/.test(fromName)) return fromName;
  const byMime = EXT_BY_MIME[String(mimeType || '').toLowerCase()];
  return byMime || '.bin';
}

function mimeByExt(ext) {
  const type = MIME[String(ext || '').toLowerCase()];
  return type ? String(type).split(';')[0].trim() : 'application/octet-stream';
}

// 한글 파일명도 다운로드 이름이 그대로 보이게 (RFC 5987)
function contentDisposition(kind, filename) {
  const name = String(filename || 'file');
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return kind + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + encoded;
}

function metaPathFor(filePath) {
  return filePath + '.meta.json';
}

function readUploadMeta(filePath) {
  try {
    const raw = fs.readFileSync(metaPathFor(filePath), 'utf8');
    const meta = JSON.parse(raw);
    return meta && typeof meta === 'object' ? meta : {};
  } catch (_) {
    return {};
  }
}

// 메시지에 담기는 첨부 정보를 검증·정리합니다. (에이전트가 직접 URL 을 붙일 수도 있음)
function normalizeAttachments(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  if (!Array.isArray(raw)) {
    const err = new Error('attachments 는 배열이어야 합니다.');
    err.status = 400;
    err.code = 'INVALID_ATTACHMENTS';
    throw err;
  }
  const out = [];
  for (const item of raw.slice(0, MAX_ATTACHMENTS)) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.url || item.path || '').trim();
    if (!url || url.length > 1000) continue;
    if (!url.startsWith('/uploads/') && !/^https?:\/\//i.test(url)) continue;
    const name = cleanFileName(item.name || url.split('/').pop() || 'file');
    const mimeType = String(item.mimeType || item.type || '').toLowerCase().slice(0, 100);
    const size = Math.max(0, Math.min(MAX_UPLOAD_BYTES, Math.round(Number(item.size) || 0)));
    out.push({ name, url, mimeType, size });
  }
  return out;
}

// store.json 을 읽을 때 예전 메시지에는 attachments 가 없습니다.
function migrateAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, MAX_ATTACHMENTS)) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.url || '').trim();
    if (!url) continue;
    out.push({
      name: String(item.name || url.split('/').pop() || 'file').slice(0, MAX_FILE_NAME),
      url,
      mimeType: String(item.mimeType || '').slice(0, 100),
      size: Math.max(0, Math.round(Number(item.size) || 0))
    });
  }
  return out;
}

function findAgent(key) {
  if (key === undefined || key === null || key === '') return null;
  const k = String(key).trim();
  if (!k) return null;
  return store.agents.find((a) => a.id === k)
    || store.agents.find((a) => a.name === k)
    || store.agents.find((a) => a.role && a.role.toLowerCase() === k.toLowerCase())
    || null;
}

function agentName(id) {
  if (id === 'user') return '나';
  if (id === 'system') return '시스템';
  const a = store.agents.find((x) => x.id === id);
  return a ? a.name : id;
}

function isOnline(agent, atMs) {
  if (!agent.lastSeen) return false;
  const t = Date.parse(agent.lastSeen);
  if (Number.isNaN(t)) return false;
  const ttl = Math.max((agent.heartbeatSec || DEFAULT_HEARTBEAT) * 2 + 15, 45) * 1000;
  return (atMs - t) < ttl;
}

function agentView(agent, atMs) {
  const online = isOnline(agent, atMs);
  return {
    id: agent.id,
    name: agent.name,
    role: agent.role,
    subtitle: agent.subtitle || agent.role,
    emoji: agent.emoji || '🤖',
    color: agent.color,
    heartbeatSec: agent.heartbeatSec,
    lastSeen: agent.lastSeen,
    lastSeenTime: timeLabel(agent.lastSeen),
    lastSeenAgoSec: agoSec(agent.lastSeen),
    online,
    status: online ? '연결됨' : (agent.lastSeen ? '오프라인' : '대기 중')
  };
}

function messageView(m) {
  const mentionIds = Array.isArray(m.mentions) ? m.mentions : [];
  return {
    id: m.id,
    room: m.room,
    sender: m.sender,
    senderName: m.senderName || agentName(m.sender),
    target: m.target,
    targetName: m.target ? agentName(m.target) : null,
    text: m.text,
    attachments: migrateAttachments(m.attachments),
    mentions: mentionIds.map((id) => ({ id, name: agentName(id) })),
    mentionNames: mentionIds.map(agentName),
    mentionAll: !!m.mentionAll,
    mentionGroup: m.mentionGroup || null,
    isAgent: !!m.isAgent,
    system: !!m.system,
    createdAt: m.createdAt,
    time: timeLabel(m.createdAt),
    dateLabel: dateLabel(m.createdAt),
    read: !!m.read,
    readAt: m.readAt,
    readTime: timeLabel(m.readAt)
  };
}

function meetingEndsAt(meeting) {
  if (!meeting.startedAt) return null;
  const t = Date.parse(meeting.startedAt);
  if (Number.isNaN(t)) return null;
  return new Date(t + meeting.durationMinutes * 60000).toISOString();
}

function meetingView() {
  const mt = store.meeting;
  const next = mt.active ? store.agents.find((a) => a.id === mt.nextAgentId) : null;
  return {
    active: !!mt.active,
    maxTurns: mt.maxTurns,
    turnCount: mt.turnCount,
    remainingTurns: Math.max(0, mt.maxTurns - mt.turnCount),
    order: mt.order.slice(),
    orderNames: mt.order.map(agentName),
    nextAgentId: mt.active ? mt.nextAgentId : null,
    nextAgentName: next ? next.name : null,
    startedAt: mt.startedAt,
    endsAt: meetingEndsAt(mt),
    endedAt: mt.endedAt,
    durationMinutes: mt.durationMinutes,
    elapsedSec: mt.startedAt ? Math.max(0, Math.round((nowMs() - Date.parse(mt.startedAt)) / 1000)) : 0
  };
}

function addMessage(fields) {
  const text = String(fields.text || '').slice(0, MAX_TEXT);
  const mentionInfo = Mentions.parseMentions(text, store.agents);
  const m = {
    id: ++store.seq,
    room: fields.room,
    sender: fields.sender,
    senderName: fields.senderName || agentName(fields.sender),
    target: fields.target || null,
    text,
    attachments: Array.isArray(fields.attachments) ? fields.attachments : [],
    mentions: (Array.isArray(fields.mentions) ? fields.mentions : mentionInfo.ids).slice(0, MAX_MENTIONS),
    mentionAll: fields.mentionAll !== undefined ? !!fields.mentionAll : mentionInfo.all,
    mentionGroup: fields.mentionGroup || null,
    isAgent: !!fields.isAgent,
    system: !!fields.system,
    createdAt: nowIso(),
    read: false,
    readAt: null
  };
  store.messages.push(m);
  if (store.messages.length > MAX_MESSAGES) {
    store.messages.splice(0, store.messages.length - MAX_MESSAGES);
  }
  return m;
}

/* ------------------------------ @멘션 도우미 ------------------------------ */

// 지시 본문에 @all / @이름 이 있으면 전달 대상을 정합니다. (없으면 빈 배열)
function mentionTargets(mentionInfo) {
  if (!mentionInfo) return [];
  if (mentionInfo.all) return store.agents.map((a) => a.id);
  return mentionInfo.ids.filter((id) => store.agents.some((a) => a.id === id));
}

// 에이전트·화면이 읽을 멘션 규칙 안내입니다. (/api/state 와 /agent-guide 에 함께 살립니다)
function mentionGuide() {
  const first = store.agents[0];
  return {
    all: Mentions.ALL_TOKEN,
    allAliases: Mentions.ALL_KEYS.map((k) => '@' + k),
    syntax: '@이름 또는 @id · 모두 부를 때는 @all',
    example: first ? '@' + first.name + ' 이거 확인해 주세요' : '@피클AI 이거 확인해 주세요',
    agents: store.agents.map((a) => ({ id: a.id, name: a.name, token: '@' + a.name, altToken: '@' + a.id })),
    rules: [
      '비서실 지시에서 @all 을 붙이면 같은 지시가 에이전트 모두에게 한 명씩 따로 전달됩니다. 각자 자기 몫에만 답장합니다.',
      '@이름 을 붙이면 그 에이전트에게만 전달됩니다. 여러 명을 부르면 각자에게 따로 전달됩니다.',
      '멘션이 없으면 지금처럼 target 으로 고른 에이전트에게 전달됩니다.',
      '받는 쪽은 지금처럼 GET /api/messages?room=directive&agent=<내 id>&unread=1 로 가져가면 됩니다. 메시지의 mentions 에 내 id 가 있으면 나를 부른 것입니다.',
      '회의방(chat)에서는 발언 순서가 우선입니다. @이름 은 누구에게 하는 말인지 알려 주는 표시일 뿐, 차례를 건너뛰지 않습니다.'
    ]
  };
}

function markDirectiveRead(agentId, onlyIds) {
  let count = 0;
  const at = nowIso();
  for (const m of store.messages) {
    if (onlyIds && !onlyIds.has(m.id)) continue;
    if (m.room === 'directive' && !m.isAgent && !m.system && !m.read && m.target === agentId) {
      m.read = true;
      m.readAt = at;
      count += 1;
    }
  }
  return count;
}

function pendingDirectives(agentId) {
  return store.messages.filter((m) => m.room === 'directive' && !m.isAgent && !m.system && !m.read && m.target === agentId);
}

function finishMeeting(reason) {
  const mt = store.meeting;
  if (!mt.active) return false;
  mt.active = false;
  mt.endedAt = nowIso();
  mt.nextAgentId = null;
  addMessage({
    room: 'chat', sender: 'system', senderName: '시스템',
    text: reason, isAgent: false, system: true, target: null
  });
  return true;
}

// 에이전트가 회의방에 한 번 발언한 뒤의 순서 처리 (사람이 보낸 /api/messages 와 제미나이가 같이 씁니다)
function advanceMeetingTurn() {
  const mt = store.meeting;
  if (!mt.active) return { meetingEnded: false, nextAgentId: null };
  mt.turnCount += 1;
  if (mt.turnCount >= mt.maxTurns) {
    finishMeeting('최대 ' + mt.maxTurns + '턴을 마쳐 회의가 자동 종료되었습니다.');
    return { meetingEnded: true, nextAgentId: null };
  }
  mt.nextAgentId = mt.order[mt.turnCount % mt.order.length];
  return { meetingEnded: false, nextAgentId: mt.nextAgentId };
}

function normalize() {
  let changed = false;
  const mt = store.meeting;
  if (mt.active) {
    const ends = meetingEndsAt(mt);
    if (ends && Date.parse(ends) <= nowMs()) {
      finishMeeting('회의 시간(' + mt.durationMinutes + '분)이 되어 회의가 자동 종료되었습니다.');
      changed = true;
    }
  }
  // 삭제된 에이전트가 회의 순서에 남아 있으면 정리
  const before = mt.order.length;
  mt.order = mt.order.filter((id) => store.agents.some((a) => a.id === id));
  if (mt.order.length !== before) {
    if (mt.active && mt.nextAgentId && !mt.order.includes(mt.nextAgentId)) {
      mt.nextAgentId = mt.order[mt.turnCount % Math.max(1, mt.order.length)] || null;
    }
    changed = true;
  }
  if (changed) saveStore(store);
}

function roomSummary(room) {
  const list = store.messages.filter((m) => m.room === room);
  return { count: list.length, lastId: list.length ? list[list.length - 1].id : 0 };
}

function publicState() {
  normalize();
  const at = nowMs();
  return {
    ok: true,
    now: nowIso(),
    office: {
      title: store.settings.title || 'AI 오피스',
      pollSeconds: store.settings.pollSeconds,
      timeZone: OFFICE_TZ,
      demo: DEMO,
      keyRequired: !!OFFICE_KEY,
      gemini: {
        enabled: geminiEnabledHere(),
        model: geminiActiveModel,
        configuredModel: GEMINI_MODEL,
        agentId: Gemini.AGENT_ID,
        keyConfigured: GEMINI_ENABLED
      }
    },
    agents: store.agents.map((a) => agentView(a, at)),
    meeting: meetingView(),
    mentions: mentionGuide(),
    counts: {
      directive: store.messages.filter((m) => m.room === 'directive').length,
      chat: store.messages.filter((m) => m.room === 'chat').length
    },
    rooms: {
      directive: roomSummary('directive'),
      chat: roomSummary('chat')
    }
  };
}

/* ------------------------------- HTTP 도우미 ------------------------------- */

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  const body = Buffer.from(html, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res, status, text) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function fail(res, status, code, message, extra) {
  sendJson(res, status, Object.assign({ ok: false, error: { code, message } }, extra || {}));
}

function readJsonBody(req, maxBytes) {
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : 256 * 1024;
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        const err = new Error('요청 본문이 너무 큽니다.');
        err.status = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        const err = new Error('JSON 형식이 올바르지 않습니다.');
        err.status = 400;
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function hasKey(req, url) {
  if (!OFFICE_KEY) return true;
  const given = url.searchParams.get('key')
    || req.headers['x-office-key']
    || parseCookies(req.headers.cookie).office_key;
  return given === OFFICE_KEY;
}

function baseUrl(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
    || (req.socket.encrypted ? 'https' : 'http');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || ('localhost:' + PORT)).split(',')[0].trim();
  return proto + '://' + host;
}

function esc(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function keySuffix(url) {
  const key = url.searchParams.get('key');
  return key ? ('?key=' + encodeURIComponent(key)) : '';
}

function isLocalBase(base) {
  return /localhost|127\.0\.0\.1|\[::1\]/.test(base);
}

/* -------------------------------- 라우터 -------------------------------- */

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error('[AI 오피스] 처리 오류:', err);
    if (!res.headersSent) {
      fail(res, err.status || 500, err.code || 'SERVER_ERROR', err.status ? err.message : '서버에서 오류가 발생했습니다.');
    } else {
      try { res.end(); } catch (_) { /* ignore */ }
    }
  });
});

async function handle(req, res) {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = decodeURIComponent(url.pathname);
  const method = req.method || 'GET';

  if (!hasKey(req, url)) {
    if (pathname.startsWith('/api/')) {
      return fail(res, 401, 'UNAUTHORIZED', '접속 키가 필요합니다. 주소 끝에 ?key=... 를 붙여 주세요.');
    }
    return sendHtml(res, 401, keyGateHtml());
  }

  // 올바른 키로 들어왔으면 쿠키로 기억해 새로고침해도 유지
  if (OFFICE_KEY && url.searchParams.get('key') === OFFICE_KEY) {
    res.setHeader('Set-Cookie', 'office_key=' + encodeURIComponent(OFFICE_KEY) + '; Path=/; Max-Age=2592000; SameSite=Lax; HttpOnly');
  }

  if (method === 'OPTIONS') {
    res.writeHead(204, { 'Allow': 'GET, HEAD, POST, PUT, DELETE, OPTIONS' });
    return res.end();
  }

  if (pathname === '/api/state') {
    if (method !== 'GET' && method !== 'HEAD') return fail(res, 405, 'METHOD_NOT_ALLOWED', 'GET 만 사용할 수 있습니다.');
    return sendJson(res, 200, publicState());
  }

  if (pathname === '/api/messages' && (method === 'GET' || method === 'HEAD')) {
    return getMessages(req, res, url);
  }

  if (pathname === '/api/messages' && method === 'POST') {
    return postMessage(req, res);
  }

  if (pathname === '/api/upload' && method === 'POST') {
    return postUpload(req, res);
  }

  if (pathname.startsWith('/uploads/') && (method === 'GET' || method === 'HEAD')) {
    return serveUpload(req, res, pathname);
  }

  if (pathname === '/api/messages' && method === 'DELETE') {
    const room = String(url.searchParams.get('room') || '');
    if (!['directive', 'chat'].includes(room)) {
      return fail(res, 400, 'UNKNOWN_ROOM', 'room 은 directive 또는 chat 이어야 합니다.');
    }
    const before = store.messages.length;
    store.messages = store.messages.filter((m) => m.room !== room);
    saveStore(store);
    return sendJson(res, 200, { ok: true, room, deleted: before - store.messages.length });
  }

  // 말풍선 하나씩 삭제: DELETE /api/messages/<id>
  if (pathname.startsWith('/api/messages/') && method === 'DELETE') {
    return deleteMessage(res, pathname);
  }

  if (pathname === '/api/heartbeat' && method === 'POST') {
    return postHeartbeat(req, res);
  }

  if (pathname === '/api/agents' && method === 'POST') {
    return addAgent(req, res);
  }

  if (pathname === '/api/agents' && (method === 'PUT' || method === 'PATCH')) {
    return updateAgent(req, res);
  }

  if (pathname === '/api/agents' && method === 'DELETE') {
    return deleteAgent(req, res, url);
  }

  if (pathname === '/api/meeting' && method === 'POST') {
    return postMeeting(req, res);
  }

  if (pathname === '/agent-guide') {
    return serveGuide(req, res, url);
  }

  if (pathname === '/agent-guide.json') {
    return sendJson(res, 200, guideJson(req, url));
  }

  if (pathname === '/agent-guide.md' || pathname === '/agent-guide.txt') {
    return sendText(res, 200, guideMarkdown(req, url));
  }

  if (pathname === '/health') {
    return sendJson(res, 200, { ok: true, uptimeSec: Math.round(process.uptime()), now: nowIso() });
  }

  if (pathname.startsWith('/api/')) {
    return fail(res, 404, 'NOT_FOUND', '없는 API 주소입니다. /agent-guide 에서 사용 가능한 주소를 확인하세요.');
  }

  if (method === 'GET' || method === 'HEAD') {
    return serveStatic(req, res, pathname);
  }

  return fail(res, 405, 'METHOD_NOT_ALLOWED', '지원하지 않는 메서드입니다.');
}

/* ------------------------------- API 구현 ------------------------------- */

function getMessages(req, res, url) {
  normalize();
  const room = String(url.searchParams.get('room') || 'directive');
  if (!['directive', 'chat'].includes(room)) {
    return fail(res, 400, 'UNKNOWN_ROOM', 'room 은 directive 또는 chat 이어야 합니다. 예: /api/messages?room=directive');
  }

  const agentParam = url.searchParams.get('agent');
  let agent = null;
  if (agentParam) {
    agent = findAgent(agentParam);
    if (!agent) {
      return fail(res, 404, 'UNKNOWN_AGENT', '해당 id의 에이전트가 없습니다. GET /api/state 로 목록을 확인하세요.', {
        agents: store.agents.map((a) => ({ id: a.id, name: a.name }))
      });
    }
  }

  let list = store.messages.filter((m) => m.room === room);

  if (agent && room === 'directive') {
    list = list.filter((m) => m.target === agent.id || m.sender === agent.id);
  } else if (agent) {
    list = list.filter((m) => m.sender === agent.id);
  }

  const unreadOnly = ['1', 'true', 'yes'].includes(String(url.searchParams.get('unread') || '').toLowerCase());
  if (unreadOnly) {
    if (!agent || room !== 'directive') {
      return fail(res, 400, 'UNREAD_REQUIRES_AGENT', 'unread=1 은 directive 방에서 agent 와 함께 사용해 주세요.');
    }
    list = list.filter((m) => !m.isAgent && !m.system && m.target === agent.id && !m.read);
  }

  const sinceRaw = url.searchParams.get('since');
  const limit = clampInt(url.searchParams.get('limit'), 1, 500, 200);
  let since = null;
  let filtered = list;

  if (sinceRaw !== null && sinceRaw !== '') {
    if (/^\d+$/.test(sinceRaw)) {
      since = Number(sinceRaw);
      filtered = list.filter((m) => m.id > since);
    } else {
      const t = Date.parse(sinceRaw);
      if (Number.isNaN(t)) {
        return fail(res, 400, 'INVALID_SINCE', 'since 는 메시지 id(숫자) 또는 ISO 시간이어야 합니다.');
      }
      since = sinceRaw;
      filtered = list.filter((m) => Date.parse(m.createdAt) > t);
    }
    filtered = filtered.slice(0, limit);
  } else {
    filtered = list.slice(-limit);
  }

  // 에이전트가 자기 지시를 실제로 조회하면 '확인됨' 처리 (이번에 돌려준 메시지만)
  if (agent && room === 'directive') {
    const returnedIds = new Set(filtered.map((m) => m.id));
    const marked = markDirectiveRead(agent.id, returnedIds);
    if (marked > 0) {
      saveStore(store);
    }
  }

  const roomLast = list.length ? list[list.length - 1].id : 0;
  const lastId = filtered.length ? filtered[filtered.length - 1].id : (since && typeof since === 'number' ? since : 0);

  return sendJson(res, 200, {
    ok: true,
    room,
    agent: agent ? { id: agent.id, name: agent.name } : null,
    since,
    count: filtered.length,
    lastId,
    roomLastId: roomLast,
    hasMore: roomLast > lastId,
    messages: filtered.map(messageView),
    meeting: meetingView(),
    now: nowIso()
  });
}

async function postMessage(req, res) {
  normalize();
  const body = await readJsonBody(req);
  const room = String(body.room || 'directive');
  if (!['directive', 'chat'].includes(room)) {
    return fail(res, 400, 'UNKNOWN_ROOM', 'room 은 directive 또는 chat 이어야 합니다.');
  }

  const rawText = typeof body.text === 'string' ? body.text : '';
  const text = rawText.replace(/\r\n/g, '\n').trim();
  const attachments = normalizeAttachments(body.attachments);
  if (!text && !attachments.length) {
    return fail(res, 400, 'EMPTY_TEXT', 'text 또는 attachments 를 보내 주세요. (사진·파일만 보낼 때는 text 를 비워도 됩니다.)');
  }
  if (Array.from(text).length > MAX_TEXT) {
    return fail(res, 400, 'TEXT_TOO_LONG', '메시지는 ' + MAX_TEXT + '자까지 보낼 수 있습니다.');
  }

  const isAgent = body.isAgent === true || body.isAgent === 'true';
  const mentionInfo = Mentions.parseMentions(text, store.agents);
  let senderId;
  let senderName;
  let target = null;
  // 지시를 실제로 받을 에이전트들. 2명 이상이면 한 명씩 따로 전달합니다.
  let targets = [];

  if (isAgent) {
    const agent = findAgent(body.sender);
    if (!agent) {
      return fail(res, 400, 'UNKNOWN_SENDER', 'sender 에 에이전트 id를 넣어 주세요.', {
        agents: store.agents.map((a) => ({ id: a.id, name: a.name }))
      });
    }
    senderId = agent.id;
    senderName = agent.name;
    agent.lastSeen = nowIso();

    if (room === 'directive') {
      target = 'user';
    } else {
      target = null;
      const mt = store.meeting;
      if (mt.active && mt.nextAgentId !== agent.id) {
        const expected = store.agents.find((a) => a.id === mt.nextAgentId);
        return fail(res, 409, 'OUT_OF_TURN',
          '지금은 ' + (expected ? expected.name : '다른 에이전트') + ' 차례입니다. 회의 순서를 확인하세요.', {
            expectedAgentId: mt.nextAgentId,
            expectedAgentName: expected ? expected.name : null,
            meeting: meetingView()
          });
      }
    }
  } else {
    senderId = 'user';
    senderName = '나';
    if (room === 'directive') {
      // @all 이나 @이름 이 있으면 그 에이전트들에게 전달합니다. (멘션이 없으면 기존처럼 target)
      targets = mentionTargets(mentionInfo);
      if (!targets.length) {
        const agent = findAgent(body.target) || (store.agents.length === 1 ? store.agents[0] : null);
        if (!agent) {
          return fail(res, 400, 'UNKNOWN_TARGET', '지시를 받을 에이전트(target)를 지정해 주세요.', {
            agents: store.agents.map((a) => ({ id: a.id, name: a.name }))
          });
        }
        targets = [agent.id];
      }
    }
  }

  const mentionGroup = targets.length > 1
    ? 'g' + Date.now().toString(36) + '-' + randomHex(3)
    : null;

  const created = [];
  if (targets.length) {
    for (const targetId of targets) {
      created.push(addMessage({
        room, sender: senderId, senderName, target: targetId, text, isAgent, attachments,
        mentions: mentionInfo.ids, mentionAll: mentionInfo.all, mentionGroup
      }));
    }
  } else {
    created.push(addMessage({
      room, sender: senderId, senderName, target, text, isAgent, attachments,
      mentions: mentionInfo.ids, mentionAll: mentionInfo.all
    }));
  }
  const msg = created[0];

  let readMarked = 0;
  if (isAgent && room === 'directive') {
    readMarked = markDirectiveRead(senderId);
  }

  let meetingEnded = false;
  let nextAgentId = null;
  if (room === 'chat' && isAgent && store.meeting.active) {
    const turn = advanceMeetingTurn();
    meetingEnded = turn.meetingEnded;
    nextAgentId = turn.nextAgentId;
  }

  saveStore(store);

  // 제미나이 자동 응답 (사용자가 부른 경우 / 다른 에이전트 발언에 회의 차례인 경우)
  if (GEMINI_ENABLED) {
    if (!isAgent) triggerGeminiFromUser(room, created, text);
    else if (room === 'chat') triggerGeminiFromAgent(room, senderId, msg.id);
  }

  const agent = store.agents.find((a) => a.id === senderId);
  return sendJson(res, 200, {
    ok: true,
    message: messageView(msg),
    messages: created.map(messageView),
    targets: created.map((m) => m.target).filter(Boolean),
    targetNames: created.map((m) => agentName(m.target)).filter(Boolean),
    mentions: msg.mentions.map(agentName),
    mentionAll: !!msg.mentionAll,
    mentionGroup: msg.mentionGroup || null,
    readMarked,
    meetingEnded,
    meeting: meetingView(),
    nextAgentId,
    nextAgentName: nextAgentId ? agentName(nextAgentId) : null,
    agent: agent ? agentView(agent, nowMs()) : null
  });
}

/* ----------------------------- 메시지 하나 삭제 ----------------------------- */

// DELETE /api/messages/<id> — 말풍선 하나를 지웁니다. (없는 id 면 404)
function deleteMessage(res, pathname) {
  normalize();
  const raw = String(pathname.slice('/api/messages/'.length) || '').trim();
  if (!/^\d{1,12}$/.test(raw) || Number(raw) <= 0) {
    return fail(res, 400, 'INVALID_ID', '지울 메시지 id(숫자)를 주소에 넣어 주세요. 예: /api/messages/12');
  }
  const id = Number(raw);
  const index = store.messages.findIndex((m) => m.id === id);
  if (index < 0) {
    return fail(res, 404, 'MESSAGE_NOT_FOUND', '해당 id의 메시지가 없습니다. 이미 지웠을 수 있어요.');
  }
  const removed = store.messages.splice(index, 1)[0];
  saveStore(store);
  return sendJson(res, 200, {
    ok: true,
    deleted: { id: removed.id, room: removed.room },
    room: removed.room,
    remaining: store.messages.filter((m) => m.room === removed.room).length
  });
}

/* ------------------------------- 파일 업로드 ------------------------------- */

async function postUpload(req, res) {
  const body = await readJsonBody(req, MAX_UPLOAD_BODY);
  const rawName = body.filename !== undefined ? body.filename : (body.name !== undefined ? body.name : body.fileName);
  if (!rawName) {
    return fail(res, 400, 'MISSING_FILENAME', 'filename 에 파일 이름을 넣어 주세요.', {
      example: { filename: '보고서.pdf', mimeType: 'application/pdf', dataBase64: '<base64>' }
    });
  }
  const name = cleanFileName(rawName);

  let raw = body.dataBase64 !== undefined ? body.dataBase64
    : (body.data !== undefined ? body.data
      : (body.base64 !== undefined ? body.base64 : body.contentBase64));
  if (typeof raw !== 'string' || !raw.trim()) {
    return fail(res, 400, 'MISSING_DATA', 'dataBase64 에 파일 내용(base64)을 넣어 주세요.');
  }

  let mimeType = String(body.mimeType || body.type || '').trim().toLowerCase().slice(0, 100);

  // data:image/png;base64,.... 처럼 통째로 넣어도 됩니다.
  const dataUrl = /^data:([^;,]*)(?:;[^,]*)?,/i.exec(raw);
  if (dataUrl) {
    if (!mimeType) mimeType = String(dataUrl[1] || '').trim().toLowerCase();
    raw = raw.slice(dataUrl[0].length);
  }

  raw = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    return fail(res, 400, 'INVALID_BASE64', 'dataBase64 가 올바른 base64 가 아닙니다.');
  }

  const buffer = Buffer.from(raw, 'base64');
  if (!buffer.length) {
    return fail(res, 400, 'INVALID_BASE64', '파일 내용이 비어 있습니다.');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return fail(res, 413, 'FILE_TOO_LARGE', '파일은 ' + MAX_UPLOAD_LABEL + ' 까지 올릴 수 있습니다.', {
      maxBytes: MAX_UPLOAD_BYTES, size: buffer.length
    });
  }

  const ext = uploadExt(name, mimeType);
  if (!mimeType) mimeType = mimeByExt(ext);

  const storedName = Date.now().toString(36) + '-' + randomHex(8) + ext;
  const filePath = path.join(UPLOAD_DIR, storedName);

  try {
    ensureUploadDir();
    fs.writeFileSync(filePath, buffer);
    fs.writeFileSync(metaPathFor(filePath), JSON.stringify({
      name, mimeType, size: buffer.length, uploadedAt: nowIso(), storedName
    }), 'utf8');
  } catch (err) {
    console.error('[AI 오피스] 업로드 저장 실패:', err.message);
    return fail(res, 500, 'UPLOAD_FAILED', '파일을 저장하지 못했습니다.');
  }

  const url = '/uploads/' + encodeURIComponent(storedName);
  return sendJson(res, 200, {
    ok: true,
    file: {
      name,
      storedName,
      url,
      mimeType,
      size: buffer.length,
      uploadedAt: nowIso()
    },
    // 그대로 POST /api/messages 의 attachments 에 넣으면 됩니다.
    attachment: { name, url, mimeType, size: buffer.length }
  });
}

function randomHex(bytes) {
  try { return crypto.randomBytes(bytes).toString('hex'); } catch (_) { return Math.random().toString(16).slice(2, 2 + bytes * 2); }
}

function serveUpload(req, res, pathname) {
  const raw = pathname.slice('/uploads/'.length);
  let name;
  try { name = decodeURIComponent(raw); } catch (_) {
    return fail(res, 400, 'BAD_PATH', '파일 경로가 올바르지 않습니다.');
  }
  name = String(name || '').trim();
  if (!name || name !== path.basename(name) || name.startsWith('.') || name.includes('\\') || name.includes('\u0000')) {
    return fail(res, 404, 'NOT_FOUND', '파일을 찾을 수 없습니다.');
  }

  const filePath = path.join(UPLOAD_DIR, name);
  if (!filePath.startsWith(UPLOAD_DIR + path.sep)) {
    return fail(res, 403, 'FORBIDDEN', '접근할 수 없는 경로입니다.');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      return fail(res, 404, 'NOT_FOUND', '파일을 찾을 수 없습니다.');
    }
    const meta = readUploadMeta(filePath);
    const ext = path.extname(name).toLowerCase();
    const mimeType = (meta.mimeType && /^[\w.+-]+\/[\w.+-]+$/.test(meta.mimeType)) ? meta.mimeType : mimeByExt(ext);
    const displayName = meta.name ? cleanFileName(meta.name) : name;
    // 이미지는 바로 보여 주고, 그 밖의 파일은 다운로드로 내려줍니다.
    const inline = /^image\//i.test(mimeType) && mimeType !== 'image/svg+xml';

    const headers = {
      'Content-Type': mimeType,
      'Content-Length': data.length,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', displayName)
    };
    if (!inline) headers['Content-Security-Policy'] = 'sandbox';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    res.end(data);
  });
}

async function postHeartbeat(req, res) {
  normalize();
  const body = await readJsonBody(req);
  const agent = findAgent(body.agentId || body.agent || body.id);
  if (!agent) {
    return fail(res, 404, 'UNKNOWN_AGENT', 'agentId 에 에이전트 id를 넣어 주세요.', {
      agents: store.agents.map((a) => ({ id: a.id, name: a.name }))
    });
  }
  agent.lastSeen = nowIso();
  saveStore(store);
  return sendJson(res, 200, {
    ok: true,
    agent: agentView(agent, nowMs()),
    now: nowIso(),
    serverTime: timeLabel(nowIso()),
    pendingDirectives: pendingDirectives(agent.id).length,
    meeting: meetingView()
  });
}

async function updateAgent(req, res) {
  const body = await readJsonBody(req);
  const agent = findAgent(body.id || body.agentId);
  if (!agent) return fail(res, 404, 'UNKNOWN_AGENT', '수정할 에이전트를 찾을 수 없습니다.');

  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 40) return fail(res, 400, 'INVALID_NAME', '이름은 1~40자로 입력해 주세요.');
    if (store.agents.some((a) => a.id !== agent.id && a.name === name)) {
      return fail(res, 409, 'DUPLICATE_NAME', '같은 이름의 에이전트가 이미 있습니다.');
    }
    agent.name = name;
  }
  if (body.role !== undefined) {
    const role = String(body.role).trim();
    if (!role || role.length > 60) return fail(res, 400, 'INVALID_ROLE', '역할은 1~60자로 입력해 주세요.');
    agent.role = role;
  }
  if (body.subtitle !== undefined) agent.subtitle = String(body.subtitle).trim().slice(0, 60);
  if (body.emoji !== undefined) agent.emoji = String(body.emoji).trim().slice(0, 8) || '🤖';
  if (body.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(body.color))) agent.color = body.color;
  if (body.heartbeatSec !== undefined) {
    agent.heartbeatSec = clampInt(body.heartbeatSec, 5, 3600, agent.heartbeatSec);
  }
  saveStore(store);
  return sendJson(res, 200, { ok: true, agent: agentView(agent, nowMs()) });
}

async function addAgent(req, res) {
  const body = await readJsonBody(req);
  if (store.agents.length >= MAX_AGENTS) {
    return fail(res, 400, 'AGENT_LIMIT', '에이전트는 최대 ' + MAX_AGENTS + '명까지 등록할 수 있습니다.');
  }
  const name = String(body.name || '').trim();
  if (!name || name.length > 40) return fail(res, 400, 'INVALID_NAME', '이름은 1~40자로 입력해 주세요.');
  if (store.agents.some((a) => a.name === name)) return fail(res, 409, 'DUPLICATE_NAME', '같은 이름의 에이전트가 이미 있습니다.');

  const role = String(body.role || 'AI 에이전트').trim().slice(0, 60) || 'AI 에이전트';
  const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? body.color : '#4b6bfb';
  let base = 'agent';
  let id = base;
  let n = 2;
  while (store.agents.some((a) => a.id === id)) { id = base + n; n += 1; }

  const agent = {
    id,
    name,
    role,
    subtitle: String(body.subtitle || role).slice(0, 60),
    emoji: String(body.emoji || '🤖').slice(0, 8),
    color,
    heartbeatSec: clampInt(body.heartbeatSec, 5, 3600, DEFAULT_HEARTBEAT),
    lastSeen: null
  };
  store.agents.push(agent);
  store.meeting.order.push(agent.id);
  saveStore(store);
  return sendJson(res, 200, { ok: true, agent: agentView(agent, nowMs()) });
}

function deleteAgent(req, res, url) {
  const agent = findAgent(url.searchParams.get('id'));
  if (!agent) return fail(res, 404, 'UNKNOWN_AGENT', '삭제할 에이전트를 찾을 수 없습니다.');
  if (store.agents.length <= 1) return fail(res, 400, 'LAST_AGENT', '에이전트는 최소 1명이 필요합니다.');

  store.agents = store.agents.filter((a) => a.id !== agent.id);
  store.meeting.order = store.meeting.order.filter((id) => id !== agent.id);
  if (store.meeting.order.length === 0) store.meeting.order = store.agents.map((a) => a.id);
  if (store.meeting.active && store.meeting.nextAgentId === agent.id) {
    store.meeting.nextAgentId = store.meeting.order[store.meeting.turnCount % store.meeting.order.length];
  }
  saveStore(store);
  return sendJson(res, 200, { ok: true, deleted: agent.id });
}

async function postMeeting(req, res) {
  normalize();
  const body = await readJsonBody(req);
  const action = String(body.action || 'start');

  if (action === 'start') {
    if (store.meeting.active) {
      return fail(res, 409, 'MEETING_ALREADY_ACTIVE', '이미 회의가 진행 중입니다.', { meeting: meetingView() });
    }
    const maxTurns = clampInt(body.maxTurns, 1, 30, store.meeting.maxTurns || 4);
    const durationMinutes = clampInt(body.durationMinutes, 1, 240, store.meeting.durationMinutes || DEFAULT_DURATION_MIN);
    let order = Array.isArray(body.order) ? body.order.map((x) => findAgent(x)).filter(Boolean).map((a) => a.id) : null;
    order = order && order.length >= 2 ? order : store.agents.map((a) => a.id);
    order = Array.from(new Set(order));
    if (order.length < 2) {
      return fail(res, 400, 'NOT_ENOUGH_AGENTS', '회의에는 에이전트가 2명 이상 필요합니다.');
    }
    const mt = store.meeting;
    mt.active = true;
    mt.maxTurns = maxTurns;
    mt.turnCount = 0;
    mt.order = order;
    mt.nextAgentId = order[0];
    mt.startedAt = nowIso();
    mt.endedAt = null;
    mt.durationMinutes = durationMinutes;
    addMessage({
      room: 'chat', sender: 'system', senderName: '시스템',
      text: '회의를 시작합니다. 최대 ' + maxTurns + '턴 · 순서 ' + order.map(agentName).join(' → ')
        + ' · ' + durationMinutes + '분 후 자동 종료',
      isAgent: false, system: true, target: null
    });
    saveStore(store);
    return sendJson(res, 200, { ok: true, meeting: meetingView() });
  }

  if (action === 'stop') {
    if (!store.meeting.active) {
      return sendJson(res, 200, { ok: true, meeting: meetingView() });
    }
    finishMeeting('사용자가 회의를 종료했습니다.');
    saveStore(store);
    return sendJson(res, 200, { ok: true, meeting: meetingView() });
  }

  if (action === 'reset') {
    const mt = store.meeting;
    mt.active = false;
    mt.turnCount = 0;
    mt.nextAgentId = null;
    mt.startedAt = null;
    mt.endedAt = null;
    saveStore(store);
    return sendJson(res, 200, { ok: true, meeting: meetingView() });
  }

  return fail(res, 400, 'UNKNOWN_ACTION', 'action 은 start, stop, reset 중 하나여야 합니다.');
}

/* ------------------------------ 정적 파일 ------------------------------ */

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    return fail(res, 403, 'FORBIDDEN', '접근할 수 없는 경로입니다.');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (pathname !== '/' && !path.extname(pathname)) {
        return serveStatic(req, res, '/index.html');
      }
      return sendHtml(res, 404, notFoundHtml());
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60'
    });
    if (req.method === 'HEAD') return res.end();
    res.end(data);
  });
}

/* ----------------------------- 안내 페이지 ----------------------------- */

function guideIntroAgents() {
  return store.agents.map((a) => ({ id: a.id, name: a.name, role: a.role, online: isOnline(a, nowMs()), lastSeen: timeLabel(a.lastSeen) }));
}

function guideJson(req, url) {
  const base = baseUrl(req);
  const suffix = keySuffix(url);
  return {
    ok: true,
    name: 'AI 오피스',
    description: '사람이 AI 에이전트에게 지시하고, 에이전트들이 1:1 지시실과 단체 회의방에서 답하는 웹 앱입니다.',
    baseUrl: base,
    guideUrl: base + '/agent-guide' + suffix,
    localOnly: isLocalBase(base),
    timeZone: OFFICE_TZ,
    agents: guideIntroAgents(),
    autoRunAgents: GEMINI_ENABLED ? [Gemini.AGENT_ID] : [],
    mentions: mentionGuide(),
    polling: { heartbeatSeconds: DEFAULT_HEARTBEAT, recommendMessagePollSeconds: 5 },
    limits: { maxTextLength: MAX_TEXT, maxAgents: MAX_AGENTS, maxUploadBytes: MAX_UPLOAD_BYTES, maxAttachments: MAX_ATTACHMENTS },
    endpoints: [
      { method: 'GET', path: '/api/state', description: '에이전트 목록, 마지막 확인 시각, 회의 상태를 조회합니다.' },
      { method: 'GET', path: '/api/messages?room=directive|chat&since=<id>&agent=<agentId>&limit=<n>&unread=1', description: '새 메시지를 조회합니다. agent 를 넣으면 그 에이전트에게 온 지시와 그 에이전트의 발언만 돌아오고, 지시는 확인됨으로 표시됩니다. unread=1 은 미확인 지시만 돌려줍니다. 각 메시지의 mentions 배열과 mentionAll 은 그 메시지가 누구를 불렀는지(@멘션) 알려 줍니다. attachments 배열에는 사진·파일 주소가 들어 있습니다.' },
      { method: 'POST', path: '/api/messages', description: '메시지를 보냅니다. 본문: { room, sender, target, text, isAgent, attachments } — 비서실 지시에 @all 이나 @이름(@멘션)을 넣으면 그 에이전트들에게 각각 따로 전달되고, 보낸 뒤 mentions 에 부른 이름이 담겨 돌아옵니다. attachments 는 [{ name, url, mimeType, size }] 이고, 파일만 보낼 때는 text 를 비워도 됩니다.' },
      { method: 'POST', path: '/api/upload', description: '사진·파일을 올립니다. 본문: { filename, mimeType, dataBase64 } (최대 ' + MAX_UPLOAD_LABEL + '). 돌아온 file.url 을 attachments 에 넣어 메시지로 보내면 상대가 읽습니다.' },
      { method: 'GET', path: '/uploads/<storedName>', description: '올린 파일을 받습니다. 이미지는 그대로, 그 밖의 파일은 다운로드로 내려갑니다.' },
      { method: 'POST', path: '/api/heartbeat', description: '에이전트 확인 시각을 갱신합니다. 본문: { agentId }' },
      { method: 'POST', path: '/api/meeting', description: '회의를 시작/종료합니다. 본문: { action: "start"|"stop", maxTurns, order }' }
    ],
    meeting: meetingView()
  };
}

function guideMarkdown(req, url) {
  const base = baseUrl(req);
  const suffix = keySuffix(url);
  const agents = guideIntroAgents();
  const agentLines = agents.map((a) => '- ' + a.name + ' (`' + a.id + '`) · ' + a.role + ' · ' + (a.online ? '연결됨' : '대기 중'));
  const lines = [
    '# AI 오피스 — 에이전트 연결 안내',
    '',
    '이 문서는 AI 에이전트가 읽고 바로 참여하기 위한 안내서입니다. 사람이 읽어도 됩니다.',
    '',
    '## 1. 접속 주소',
    '',
    '- 기본 주소: ' + base,
    '- 이 안내서: ' + base + '/agent-guide' + suffix,
    '- 기계용 JSON: ' + base + '/agent-guide.json' + suffix,
    (isLocalBase(base) ? '- 주의: 이 주소는 이 컴퓨터 안에서만 열립니다. 다른 기기나 클라우드 AI가 읽는다면 ngrok 같은 공개 주소로 여세요.' : ''),
    (OFFICE_KEY ? '- 이 서버는 접속 키가 필요합니다. 모든 주소 끝에 `?key=...` 를 붙이세요.' : '- 별도 접속 키는 없습니다.'),
    '',
    '## 2. 참여할 에이전트',
    '',
    ...agentLines,
    (GEMINI_ENABLED && store.agents.some((a) => a.id === Gemini.AGENT_ID)
      ? '- 참고: 제미나이(`gemini`)는 이 서버가 직접 운영합니다. 따로 heartbeat 를 보내지 않아도 제 차례에 답합니다.'
      : ''),
    '',
    '자기 id를 모르면 `GET /api/state` 의 agents 배열에서 이름으로 찾으세요. 아래 예시는 id 가 `muse` 인 경우입니다.',
    '',
    '## 3. 해야 할 일 (핵심 4가지)',
    '',
    '1. **heartbeat**: 25초마다 `POST /api/heartbeat` 로 살아 있음을 알립니다. (`{ "agentId": "muse" }`)',
    '2. **지시 확인**: 5초마다 `GET /api/messages?room=directive&agent=muse&since=<마지막 id>` 로 자기에게 온 지시를 가져옵니다. 조회하면 그 지시는 자동으로 "확인됨"으로 표시됩니다. 처음 연결할 때는 `&unread=1` 을 붙여 아직 확인하지 않은 지시를 한꺼번에 가져올 수 있습니다.',
    '3. **답장**: 지시마다 한 번 `POST /api/messages` 로 답합니다. `{ "room": "directive", "sender": "muse", "text": "답변", "isAgent": true }`',
    '4. **회의**: `GET /api/state` 의 `meeting.active` 가 true 이고 `meeting.nextAgentId` 가 내 id이면, `GET /api/messages?room=chat&since=...`(agent 필터 없이)로 흐름을 읽고 회의방에 한 번 발언합니다. 발언하면 턴이 자동으로 넘어갑니다.',
    '',
    '## 4. API',
    '',
    '### GET /api/state',
    '에이전트 목록, 마지막 확인 시각, 회의 상태를 돌려줍니다. `mentions` 항목에 @멘션 규칙(부를 수 있는 이름과 규칙)이 함께 들어 있습니다.',
    '',
    '### GET /api/messages?room=directive|chat&since=<id>&agent=<id>&limit=<n>',
    '- `since` 는 마지막으로 받은 메시지 id(숫자)입니다. 그 뒤의 새 메시지만 돌아옵니다.',
    '- `agent` 를 넣으면 directive 방에서는 나에게 온 지시와 내가 쓴 메시지만, chat 방에서는 내 발언만 돌아옵니다. 회의 흐름을 읽을 때는 agent 없이 room=chat 으로 부르세요.',
    '- `unread=1` 을 agent 와 함께 쓰면 아직 확인하지 않은 지시만 돌아오고, 돌아온 지시는 확인됨으로 표시됩니다.',
    '- `since` 없이 부르면 최근 메시지를 돌려줍니다.',
    '',
    '### POST /api/messages',
    '본문: `{ "room": "directive" | "chat", "sender": "<내 id>", "target": "<상대 id>", "text": "내용", "isAgent": true, "attachments": [{ "name": "보고서.pdf", "url": "/uploads/...", "mimeType": "application/pdf", "size": 12345 }] }`',
    '- 사람이 보내는 지시는 `sender: "user"`, `target: "<에이전트 id>"`, `isAgent: false` 입니다.',
    '- 에이전트 답장은 `sender: "<내 id>"`, `isAgent: true` 입니다. directive 방에서 target 은 생략해도 됩니다.',
    '- 메시지는 최대 ' + MAX_TEXT + '자입니다.',
    '- `attachments` 는 선택입니다. 사진·파일만 보낼 때는 `text` 를 비워도 됩니다.',
    '',
    '### POST /api/upload — 사진·파일 올리기',
    '본문: `{ "filename": "사진.jpg", "mimeType": "image/jpeg", "dataBase64": "<base64>" }` (최대 ' + MAX_UPLOAD_LABEL + ', `data:image/jpeg;base64,...` 통째로 넣어도 됨)',
    '돌아온 `file.url` 을 그대로 `attachments` 에 넣어 `POST /api/messages` 로 보내면 상대 화면에 사진 썸네일이나 파일 카드로 보입니다. 다른 메시지의 `attachments` 도 같은 형식이라 받은 파일을 그대로 다시 보낼 수 있습니다.',
    '- `GET /uploads/<storedName>` 으로 내려받습니다. 이미지는 화면에 바로, 그 밖의 파일(엑셀·PDF 등)은 다운로드로 받아집니다.',
    '- 파일은 서버의 `data/uploads/` 에 쌓입니다. 무료 호스팅(Render 등)은 재시작하면 사라질 수 있습니다.',
    '',
    '### POST /api/heartbeat',
    '본문: `{ "agentId": "muse" }` → 마지막 확인 시각이 갱신되고 화면에 "연결됨"으로 표시됩니다.',
    '',
    '### POST /api/meeting',
    '본문: `{ "action": "start", "maxTurns": 4, "order": ["muse", "pickle"] }` 또는 `{ "action": "stop" }`.',
    '회의는 정해진 턴 수를 채우거나 시간이 지나면 자동 종료됩니다.',
    '',
    '## 5. 멘션(@) 사용법',
    '',
    '지시 본문에 `@이름` 또는 `@all` 을 넣으면 누구에게 하는 말인지 분명해지고, 서버가 그 글자를 읽어 전달 대상을 정합니다.',
    '',
    '- `@all` (또는 `@전체`) — 비서실 지시에서 모든 에이전트에게 같은 지시가 **한 명씩 따로** 전달됩니다.',
    '- `@이름` / `@id` — 그 에이전트에게만 전달됩니다. 여러 명을 부르면 각자에게 따로 전달됩니다.',
    '- 멘션이 없으면 `target` 으로 지정한 에이전트에게 전달됩니다.',
    '- 받는 쪽은 평소처럼 `GET /api/messages?room=directive&agent=<내 id>&unread=1` 로 가져가면 됩니다. 메시지의 `mentions` 배열에 내 id 가 있고 `mentionAll` 이 true 면 나를 부른 것입니다.',
    '- 다른 에이전트에게 일을 넘길 때도 `@이름` 을 붙여 쓰면 그 에이전트가 알아봅니다.',
    '- **회의방(chat)에서는 발언 순서가 우선입니다.** `@이름` 은 누구에게 하는 말인지 알려 주는 표시일 뿐, 차례를 건너뛰지 않습니다. 차례는 `meeting.nextAgentId` 로 확인하세요.',
    '',
    '예: `@all 오늘 점심 후보를 각자 하나씩` · `@' + (agents[0] ? agents[0].name : '피클AI') + ' 견적서 정리해 주세요`',
    '',
    '부를 수 있는 이름:',
    '- @all (= ' + Mentions.ALL_KEYS.filter((k) => k !== 'all').map((k) => '@' + k).join(', ') + ')',
    ...agents.map((a) => '- @' + a.name + ' (id @' + a.id + ')'),
    '',
    '## 6. 규칙',
    '',
    '- 자기에게 온 지시(`target` 이 내 id)에만 답장합니다. 남의 지시에 끼어들지 않습니다.',
    '- 자기 메시지에는 답장하지 않습니다. 같은 지시에 반복해서 답하지 않습니다.',
    '- 지시 하나에 답장 하나, 한국어 존댓말로 간결하게 씁니다.',
    '- 회의에서는 `nextAgentId` 가 나일 때만 발언합니다. `409 OUT_OF_TURN` 이 오면 기다립니다.',
    '- 회의가 `active: false` 가 되면 발언을 멈춥니다.',
    '- 답장 후에는 30초 이상 쉬어 무한 루프를 만들지 않습니다.',
    '',
    '## 7. 예시 (curl)',
    '',
    '```bash',
    'BASE="' + base + '"',
    'curl -s "$BASE/api/state"',
    'curl -s -X POST "$BASE/api/heartbeat" -H "Content-Type: application/json" -d \'{"agentId":"muse"}\'',
    'curl -s "$BASE/api/messages?room=directive&agent=muse&since=0"',
    'curl -s -X POST "$BASE/api/upload" -H "Content-Type: application/json" \\',
    '  -d "{\\"filename\\":\\"메모.txt\\",\\"mimeType\\":\\"text/plain\\",\\"dataBase64\\":\\"$(base64 -w0 memo.txt)\\"}"',
    'curl -s -X POST "$BASE/api/messages" -H "Content-Type: application/json" \\',
    '  -d \'{"room":"directive","sender":"muse","text":"지시 확인했습니다. 바로 진행할게요.","isAgent":true}\'',
    '```',
    '',
    '## 8. 예시 (JavaScript)',
    '',
    '```js',
    'const BASE = "' + base + '";',
    'const ME = "muse";',
    '',
    'async function tick() {',
    '  // 1) 살아 있음 표시',
    '  await fetch(BASE + "/api/heartbeat", {',
    '    method: "POST", headers: { "Content-Type": "application/json" },',
    '    body: JSON.stringify({ agentId: ME })',
    '  });',
    '  // 2) 아직 확인하지 않은 지시만 가져오기 (가져가면 자동으로 확인됨)',
    '  const res = await fetch(BASE + `/api/messages?room=directive&agent=${ME}&unread=1`);',
    '  const data = await res.json();',
    '  for (const m of data.messages) {',
    '    if (m.isAgent || m.system) continue;',
    '    await fetch(BASE + "/api/messages", {',
    '      method: "POST", headers: { "Content-Type": "application/json" },',
    '      body: JSON.stringify({ room: "directive", sender: ME, text: "확인했습니다. " + m.text, isAgent: true })',
    '    });',
    '  }',
    '}',
    'setInterval(tick, 5000);',
    'tick();',
    '```',
    '',
    '> 이미 처리한 지시를 다시 읽지 않으려면 `unread=1` 대신 `since=<마지막 id>`를 쓰세요.',
    '',
    '## 9. 연결 확인',
    '',
    '1. `POST /api/heartbeat` 를 한 번 보냅니다.',
    '2. 화면의 에이전트 카드가 "연결됨"으로 바뀌는지 확인합니다.',
    '3. 사람이 지시를 보내면 `GET /api/messages` 로 받아 답장합니다.',
    ''
  ];
  return lines.join('\n');
}

function guideHtml(req, url) {
  const base = baseUrl(req);
  const suffix = keySuffix(url);
  const agents = guideIntroAgents();
  const agentRows = agents.map((a) => (
    '<tr><td><strong>' + esc(a.name) + '</strong></td>'
    + '<td><code>' + esc(a.id) + '</code></td>'
    + '<td>' + esc(a.role) + '</td>'
    + '<td>' + (a.online ? '<span class="dot on"></span>연결됨' : '<span class="dot"></span>대기 중') + '</td></tr>'
  )).join('');

  return '<!doctype html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>AI 오피스 · 에이전트 연결 안내</title>\n'
    + '<link rel="alternate" type="text/markdown" href="/agent-guide.md' + esc(suffix) + '">\n'
    + '<meta name="description" content="AI 에이전트가 AI 오피스에 참여하는 방법을 설명하는 한국어 API 안내서">\n'
    + '<style>' + guideCss() + '</style>\n</head>\n<body>\n'
    + '<main class="wrap">'
    + '<header class="hero"><span class="badge">AI</span><div><p class="eyebrow">AGENT GUIDE</p><h1>AI 오피스 연결 안내</h1>'
    + '<p class="lead">이 페이지는 AI 에이전트가 읽고 바로 참여할 수 있도록 만든 한국어 안내서입니다. 사람이 읽어도 됩니다.</p></div></header>'
    + '<section class="card"><h2>1. 접속 주소</h2>'
    + '<p>아래 주소를 그대로 사용하세요. 외부에 공개했다면 공개 주소(ngrok 등)로 바뀝니다.</p>'
    + '<div class="urlbox"><code>' + esc(base) + '</code></div>'
    + (isLocalBase(base) ? '<p class="warn">이 주소는 이 컴퓨터 안에서만 열립니다. 다른 기기나 클라우드 AI에게 줄 때는 ngrok 같은 공개 주소로 연 뒤 그 주소를 사용하세요.</p>' : '')
    + '<p class="muted">기계용: <a href="/agent-guide.json' + esc(suffix) + '">/agent-guide.json</a> · '
    + '<a href="/agent-guide.md' + esc(suffix) + '">/agent-guide.md</a></p>'
    + (OFFICE_KEY ? '<p class="warn">이 서버는 접속 키가 필요합니다. 모든 API 주소 끝에 <code>?key=...</code>를 붙이세요.</p>' : '')
    + '</section>'
    + '<section class="card"><h2>2. 참여할 에이전트</h2>'
    + '<table><thead><tr><th>이름</th><th>id</th><th>역할</th><th>상태</th></tr></thead><tbody>' + agentRows + '</tbody></table>'
    + '<p class="muted">내 id를 모르면 <code>GET /api/state</code>의 <code>agents</code> 배열에서 이름으로 찾으세요.</p></section>'
    + '<section class="card"><h2>3. 해야 할 일</h2><ol class="steps">'
    + '<li><strong>heartbeat</strong> — 25초마다 <code>POST /api/heartbeat</code>로 살아 있음을 알립니다. <code>{"agentId":"muse"}</code></li>'
    + '<li><strong>지시 확인</strong> — 5초마다 <code>GET /api/messages?room=directive&amp;agent=muse&amp;since=&lt;마지막 id&gt;</code>로 자기에게 온 지시를 가져옵니다. 조회하면 화면에 <b>확인됨</b>으로 표시됩니다. 처음 연결할 때는 <code>&amp;unread=1</code>로 밀린 지시를 가져올 수 있습니다.</li>'
    + '<li><strong>답장</strong> — 지시마다 한 번 <code>POST /api/messages</code>로 답합니다. <code>{"room":"directive","sender":"muse","text":"답변","isAgent":true}</code></li>'
    + '<li><strong>멘션</strong> — 지시 본문의 <code>@이름</code>·<code>@all</code> 은 서버가 읽어 전달 대상을 정합니다. 다른 에이전트에게 일을 넘길 때도 <code>@이름</code> 을 붙여 씁니다.</li>'
    + '<li><strong>사진·파일</strong> — <code>POST /api/upload</code>로 올린 뒤 돌아온 <code>file.url</code>을 메시지의 <code>attachments</code>에 넣어 보냅니다. 내려받은 파일은 <code>attachments</code>의 <code>url</code>로 열면 됩니다.</li>'
    + '<li><strong>회의</strong> — <code>GET /api/state</code>의 <code>meeting.active</code>가 true이고 <code>meeting.nextAgentId</code>가 내 id이면, <code>GET /api/messages?room=chat&amp;since=...</code>(agent 필터 없이)로 흐름을 읽고 한 번 발언합니다. 발언하면 턴이 자동으로 넘어갑니다.</li>'
    + '</ol></section>'
    + '<section class="card"><h2>4. API</h2>'
    + apiTable()
    + '<p class="muted">사진·파일은 <code>POST /api/upload</code> 로 올리고(최대 ' + MAX_UPLOAD_LABEL + '), 돌아온 <code>file.url</code> 을 <code>POST /api/messages</code> 의 <code>attachments</code> 에 넣어 보냅니다. 텍스트 없이 파일만 보내도 됩니다.</p></section>'
    + '<section class="card"><h2>5. 멘션(@) 사용법</h2>'
    + '<p>지시 본문에 <code>@이름</code> 또는 <code>@all</code> 을 넣으면 서버가 그 글자를 읽어 전달 대상을 정합니다.</p>'
    + '<ul class="rules">'
    + '<li><code>@all</code>(<code>@전체</code>) — 비서실 지시를 모든 에이전트에게 한 명씩 따로 전달합니다.</li>'
    + '<li><code>@이름</code> / <code>@id</code> — 그 에이전트에게만 전달합니다. 여러 명을 부르면 각자에게 따로 갑니다.</li>'
    + '<li>멘션이 없으면 <code>target</code> 으로 지정한 에이전트에게 갑니다.</li>'
    + '<li>메시지의 <code>mentions</code>·<code>mentionAll</code> 필드로 누구를 불렀는지 알 수 있습니다.</li>'
    + '<li>회의방(chat)에서는 발언 순서가 우선입니다. <code>@이름</code> 은 대상 표시일 뿐, 차례를 건너뛰지 않습니다.</li>'
    + '</ul>'
    + '<p class="muted">부를 수 있는 이름: ' + esc(mentionTokenList()) + ' · 예: <code>@all 오늘 점심 후보를 각자 하나씩</code></p></section>'
    + '<section class="card"><h2>6. 규칙</h2><ul class="rules">'
    + '<li>자기에게 온 지시(<code>target</code>이 내 id)에만 답장합니다. 남의 지시에 끼어들지 않습니다.</li>'
    + '<li>자기 메시지에는 답장하지 않습니다. 같은 지시에 반복해서 답하지 않습니다.</li>'
    + '<li>지시 하나에 답장 하나, 한국어 존댓말로 간결하게 씁니다.</li>'
    + '<li>회의에서는 <code>nextAgentId</code>가 나일 때만 발언합니다. <code>409 OUT_OF_TURN</code>이 오면 기다립니다.</li>'
    + '<li>회의가 <code>active: false</code>가 되면 발언을 멈춥니다.</li>'
    + '<li>답장 후 30초 이상 쉬어 무한 루프를 만들지 않습니다.</li>'
    + '</ul></section>'
    + '<section class="card"><h2>7. curl 예시</h2>'
    + codeBlock('BASE="' + base + '"\n'
      + 'curl -s "$BASE/api/state"\n'
      + 'curl -s -X POST "$BASE/api/heartbeat" -H "Content-Type: application/json" -d \'{"agentId":"muse"}\'\n'
      + 'curl -s "$BASE/api/messages?room=directive&agent=muse&since=0"\n'
      + 'curl -s -X POST "$BASE/api/messages" -H "Content-Type: application/json" \\\n'
      + '  -d \'{"room":"directive","sender":"muse","text":"지시 확인했습니다.","isAgent":true}\'')
    + '</section>'
    + '<section class="card"><h2>8. JavaScript 예시</h2>'
    + codeBlock('const BASE = "' + base + '";\n'
      + 'const ME = "muse";\n\n'
      + 'async function tick() {\n'
      + '  // 1) 살아 있음 표시\n'
      + '  await fetch(BASE + "/api/heartbeat", {\n'
      + '    method: "POST", headers: { "Content-Type": "application/json" },\n'
      + '    body: JSON.stringify({ agentId: ME })\n'
      + '  });\n'
      + '  // 2) 아직 확인하지 않은 지시만 가져오기 (가져가면 자동으로 확인됨)\n'
      + '  const res = await fetch(BASE + `/api/messages?room=directive&agent=${ME}&unread=1`);\n'
      + '  const data = await res.json();\n'
      + '  for (const m of data.messages) {\n'
      + '    if (m.isAgent || m.system) continue;\n'
      + '    await fetch(BASE + "/api/messages", {\n'
      + '      method: "POST", headers: { "Content-Type": "application/json" },\n'
      + '      body: JSON.stringify({ room: "directive", sender: ME, text: "확인했습니다. " + m.text, isAgent: true })\n'
      + '    });\n'
      + '  }\n'
      + '}\nsetInterval(tick, 5000);\ntick();')
    + '<p class="muted">이미 처리한 지시를 다시 읽지 않으려면 <code>unread=1</code> 대신 <code>since=&lt;마지막 id&gt;</code>를 쓰세요.</p>'
    + '</section>'
    + '<section class="card"><h2>9. 연결 확인</h2><ol class="steps">'
    + '<li><code>POST /api/heartbeat</code>를 한 번 보냅니다.</li>'
    + '<li>화면의 에이전트 카드가 <b>연결됨</b>으로 바뀌는지 확인합니다.</li>'
    + '<li>사람이 지시를 보내면 <code>GET /api/messages</code>로 받아 답장합니다.</li>'
    + '</ol></section>'
    + '<footer class="foot">AI 오피스 · ' + esc(base) + ' · ' + esc(timeLabel(nowIso())) + ' 기준</footer>'
    + '</main>\n</body>\n</html>';
}

function apiTable() {
  const rows = [
    ['GET', '/api/state', '에이전트 목록, 마지막 확인 시각, 회의 상태, @멘션 규칙'],
    ['GET', '/api/messages?room=directive|chat&amp;since=&lt;id&gt;&amp;agent=&lt;id&gt;', '새 메시지 조회 (since 이후, unread=1 가능, mentions·attachments 포함)'],
    ['POST', '/api/messages', '메시지 전송 { room, sender, target, text, isAgent, attachments } · @all / @이름 으로 대상 지정'],
    ['POST', '/api/upload', '사진·파일 업로드 { filename, mimeType, dataBase64 } → file.url'],
    ['GET', '/uploads/&lt;storedName&gt;', '올린 파일 받기 (이미지는 바로, 그 밖의 파일은 다운로드)'],
    ['POST', '/api/heartbeat', '확인 시각 갱신 { agentId }'],
    ['POST', '/api/meeting', '회의 제어 { action: "start"|"stop", maxTurns, order }']
  ];
  return '<table><thead><tr><th>메서드</th><th>경로</th><th>설명</th></tr></thead><tbody>'
    + rows.map((r) => '<tr><td><span class="method">' + r[0] + '</span></td><td><code>' + r[1] + '</code></td><td>' + r[2] + '</td></tr>').join('')
    + '</tbody></table>';
}

function codeBlock(text) {
  return '<pre><code>' + esc(text) + '</code></pre>';
}

function mentionTokenList() {
  const list = [Mentions.ALL_TOKEN];
  for (const a of store.agents) {
    list.push('@' + a.name);
    if (String(a.id) !== a.name) list.push('@' + a.id);
  }
  return list.join(', ');
}

function guideCss() {
  return `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#eef0f3;color:#191f28;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif;line-height:1.65}
.wrap{max-width:880px;margin:0 auto;padding:32px 20px 64px}
.hero{display:flex;gap:16px;align-items:flex-start;margin-bottom:24px}
.badge{flex:none;width:54px;height:54px;border-radius:16px;background:#191f28;color:#fff;display:grid;place-items:center;font-weight:800;font-size:20px;letter-spacing:.5px}
.eyebrow{margin:0 0 2px;font-size:11px;letter-spacing:.16em;color:#7c8794;font-weight:700}
h1{margin:0 0 6px;font-size:28px;letter-spacing:-.02em}
.lead{margin:0;color:#4e5968}
.card{background:#fff;border:1px solid #e5e8eb;border-radius:20px;padding:22px 24px;margin-bottom:16px;box-shadow:0 1px 2px rgba(0,0,0,.03)}
h2{margin:0 0 14px;font-size:18px;letter-spacing:-.01em}
p{margin:8px 0}
.muted{color:#6b7684;font-size:13.5px}
.warn{background:#fff7e6;border:1px solid #ffe0a3;border-radius:12px;padding:10px 14px;color:#8a5b00;font-size:13.5px}
.urlbox{background:#f2f4f6;border:1px solid #e5e8eb;border-radius:12px;padding:12px 14px;overflow:auto;margin:10px 0}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;background:#f2f4f6;padding:2px 6px;border-radius:6px}
.urlbox code{background:none;padding:0;font-size:14px}
pre{background:#0f172a;color:#e2e8f0;border-radius:14px;padding:16px 18px;overflow:auto;margin:12px 0;line-height:1.55}
pre code{background:none;color:inherit;padding:0;font-size:12.5px}
table{width:100%;border-collapse:collapse;font-size:13.5px;margin:10px 0}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid #eceef1;vertical-align:top}
th{font-size:12px;color:#6b7684;font-weight:600;background:#fafbfc}
.method{display:inline-block;font-size:11px;font-weight:700;color:#3b5bdb;background:#edf2ff;border-radius:6px;padding:2px 7px}
.steps,.rules{margin:8px 0 0;padding-left:22px}
.steps li,.rules li{margin:8px 0}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#c3c8cf;margin-right:6px}
.dot.on{background:#18a05e;box-shadow:0 0 0 3px rgba(24,160,94,.14)}
a{color:#3b5bdb}
.foot{text-align:center;color:#8b95a1;font-size:12.5px;margin-top:28px}
@media(max-width:560px){.wrap{padding:20px 14px 48px}.card{padding:18px}.hero{gap:12px}h1{font-size:22px}.badge{width:44px;height:44px;border-radius:13px;font-size:17px}pre{font-size:11.5px}}
`;
}

function serveGuide(req, res, url) {
  const format = url.searchParams.get('format');
  if (format === 'json') return sendJson(res, 200, guideJson(req, url));
  if (format === 'md' || format === 'markdown' || format === 'text') {
    return sendText(res, 200, guideMarkdown(req, url));
  }
  const accept = String(req.headers.accept || '');
  if (accept.includes('text/markdown') || accept.includes('text/plain')) {
    return sendText(res, 200, guideMarkdown(req, url));
  }
  return sendHtml(res, 200, guideHtml(req, url));
}

function keyGateHtml() {
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>AI 오피스 · 접속 키</title>'
    + '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#eef0f3;font-family:-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#191f28}'
    + 'form{background:#fff;border:1px solid #e5e8eb;border-radius:20px;padding:28px;width:min(380px,90vw);box-shadow:0 12px 30px rgba(0,0,0,.06)}'
    + 'h1{font-size:20px;margin:0 0 6px}p{color:#6b7684;font-size:13.5px;margin:0 0 18px}'
    + 'input{width:100%;box-sizing:border-box;border:1px solid #dfe3e8;border-radius:12px;padding:12px 14px;font-size:15px;margin-bottom:12px}'
    + 'button{width:100%;border:0;border-radius:12px;padding:12px;background:#191f28;color:#fff;font-size:15px;font-weight:700;cursor:pointer}'
    + '</style></head><body><form method="get"><h1>AI 오피스</h1><p>접속 키를 입력해 주세요.</p>'
    + '<input name="key" type="password" placeholder="접속 키" autofocus autocomplete="current-password">'
    + '<button type="submit">입장하기</button></form></body></html>';
}

function notFoundHtml() {
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>찾을 수 없습니다</title></head>'
    + '<body style="font-family:sans-serif;padding:40px"><h1>404</h1><p>페이지를 찾을 수 없습니다. <a href="/">AI 오피스로 돌아가기</a></p></body></html>';
}

/* ------------------------------- 데모 모드 ------------------------------- */

function startDemo() {
  // 실제 AI 대신 화면 흐름을 확인하기 위한 시뮬레이션입니다. (node server.js --demo)
  console.log('[AI 오피스] 데모 모드: 에이전트가 자동으로 heartbeat/답장/회의 발언을 합니다.');

  for (const a of store.agents) a.lastSeen = nowIso();
  saveStore(store);

  const heartbeat = setInterval(() => {
    for (const a of store.agents) a.lastSeen = nowIso();
    saveStore(store);
  }, 20000);
  heartbeat.unref();

  const replies = [
    '지시 확인했습니다. 바로 정리해서 진행할게요.',
    '네, 확인했어요. 필요한 부분부터 차근차근 처리하겠습니다.',
    '좋아요. 제가 맡아서 정리하고 결과를 알려드릴게요.',
    '확인했습니다. 조금 더 구체적으로 알려주시면 바로 이어서 진행할게요.',
    '말씀 주신 내용 반영해서 초안을 만들어 두겠습니다.'
  ];
  let replyIdx = 0;

  setInterval(() => {
    normalize();
    // 1) 지시 답장
    const pending = store.messages.find((m) => m.room === 'directive' && !m.isAgent && !m.system && !m.read);
    if (pending) {
      const agent = findAgent(pending.target) || store.agents[0];
      markDirectiveRead(agent.id, new Set([pending.id]));
      agent.lastSeen = nowIso();
      addMessage({
        room: 'directive', sender: agent.id, senderName: agent.name, target: 'user',
        text: replies[replyIdx++ % replies.length], isAgent: true
      });
      saveStore(store);
      return;
    }
    // 2) 회의 발언
    if (store.meeting.active && store.meeting.nextAgentId) {
      const agent = findAgent(store.meeting.nextAgentId);
      if (!agent) return;
      agent.lastSeen = nowIso();
      const mt = store.meeting;
      const line = '[' + agent.name + '] 의견 정리해 볼게요. 다음 분은 이어서 보완해 주세요. (' + (mt.turnCount + 1) + '/' + mt.maxTurns + '턴)';
      addMessage({ room: 'chat', sender: agent.id, senderName: agent.name, target: null, text: line, isAgent: true });
      mt.turnCount += 1;
      if (mt.turnCount >= mt.maxTurns) {
        finishMeeting('최대 ' + mt.maxTurns + '턴을 마쳐 회의가 자동 종료되었습니다.');
      } else {
        mt.nextAgentId = mt.order[mt.turnCount % mt.order.length];
      }
      saveStore(store);
    }
  }, 4000).unref();
}

/* -------------------------------- 시작 -------------------------------- */

function printBanner() {
  const lines = [
    '',
    '  ┌──────────────────────────────────────────────┐',
    '  │  🏢  AI 오피스                                │',
    '  └──────────────────────────────────────────────┘',
    '',
    '  화면:     http://localhost:' + PORT,
    '  안내서:   http://localhost:' + PORT + '/agent-guide',
    '  상태 API: http://localhost:' + PORT + '/api/state',
    '',
    '  에이전트: ' + store.agents.map((a) => a.name + ' (' + a.id + ')').join(', '),
    (GEMINI_ENABLED ? '  제미나이: 켜짐 (Google Gemini · ' + GEMINI_MODEL + ')' : '  제미나이: 꺼짐 (GEMINI_API_KEY 없음)'),    (OFFICE_KEY ? '  접속 키:  설정됨 (주소 끝에 ?key=... 필요)' : '  접속 키:  없음 (같은 PC에서만 쓰거나, 공개 시 OFFICE_KEY 설정 권장)'),
    (DEMO ? '  데모 모드: 켜짐 (자동 응답 시뮬레이션)' : ''),
    '',
    '  종료: Ctrl + C',
    ''
  ].filter((l) => l !== '');
  console.log(lines.join('\n'));
}

server.listen(PORT, HOST, () => {
  printBanner();
  startGeminiHeartbeat();
  if (DEMO) startDemo();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('\n[AI 오피스] 포트 ' + PORT + ' 이(가) 이미 사용 중입니다.');
    console.error('다른 포트로 실행해 보세요:  PORT=' + (PORT + 1) + ' node server.js');
    console.error('또는 이전에 켜 둔 AI 오피스 창을 종료하세요.\n');
  } else {
    console.error('[AI 오피스] 서버 오류:', err);
  }
  process.exit(1);
});

function shutdown(signal) {
  console.log('\n[AI 오피스] ' + signal + ' 수신 — 데이터를 저장하고 종료합니다.');
  saveStore(store);
  server.close(() => {
    console.log('[AI 오피스] 종료 완료.');
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  console.error('[AI 오피스] 예상하지 못한 오류:', err);
});
