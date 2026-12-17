#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 - 의존성 없는 순수 Node.js 서버
 * ------------------------------------------------------------
 * 실행: node server.js
 * 포트: PORT 환경변수 (기본 3000)
 * 데이터: data/store.json
 *
 * 외부 패키지 없이 http, fs, path, zlib 만 사용합니다.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// 응답 압축(gzip)은 Node 내장 zlib 만 씁니다. (무료 Render 대역폭 절감)
const zlib = require('zlib');
// 화면(public/app.js)과 같은 @멘션 규칙을 쓰기 위해 공용 모듈을 불러옵니다.
const Mentions = require('./public/mentions.js');
// Google Gemini 직원(제미나이) — 순수 fetch 로만 부릅니다. (외부 패키지 없음)
const Gemini = require('./lib/gemini.js');
// LG 엑사원(K-EXAONE) 직원 — OpenAI 호환 API
const Exaone = require('./lib/exaone.js');
// NVIDIA NIM 직원 — OpenAI 호환 API
const Nvidia = require('./lib/nvidia.js');
// Groq 직원(그록 · GPT-OSS) — OpenAI 호환 API
const Groq = require('./lib/groq.js');
// OpenRouter 직원(오픈라우터 · 무료 모델 라우터) — OpenAI 호환 API
const OpenRouter = require('./lib/openrouter.js');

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
const GEMINI_TIMEOUT_MS = clampInt(process.env.GEMINI_TIMEOUT_MS, 2000, 120000, Gemini.DEFAULT_TIMEOUT_MS);
const GEMINI_ENABLED = !!GEMINI_API_KEY;
const GEMINI_CONTEXT = Gemini.CONTEXT_MESSAGES;
const GEMINI_MAX_REPLY = 1500;
// 구글이 모델을 단종·라우팅하거나 그 모델만 붐빌 때를 대비한 예비 모델
// (모델 없음 · 503 high demand · 429 분당 한도 · 첫 모델 시간 초과일 때 시도)
const GEMINI_FALLBACK_MODELS = String(process.env.GEMINI_MODEL_FALLBACKS || 'gemini-3.5-flash-lite,gemini-flash-latest')
  .split(',').map((s) => s.trim()).filter(Boolean);
// 이번 실행에서 실제로 답한 모델 (기본은 GEMINI_MODEL)
let geminiActiveModel = GEMINI_MODEL;

// LG 엑사원(K-EXAONE) 직원 설정 (키가 없으면 기능이 조용히 꺼진 채 기존 동작 그대로)
const EXAONE_API_KEY = String(process.env.EXAONE_API_KEY || '').trim();
const EXAONE_MODEL = String(process.env.EXAONE_MODEL || '').trim() || Exaone.DEFAULT_MODEL;
const EXAONE_API_URL = String(process.env.EXAONE_API_URL || '').trim() || Exaone.API_BASE;
const EXAONE_TIMEOUT_MS = clampInt(process.env.EXAONE_TIMEOUT_MS, 2000, 120000, Exaone.DEFAULT_TIMEOUT_MS);
const EXAONE_ENABLED = !!EXAONE_API_KEY;
const EXAONE_CONTEXT = Exaone.CONTEXT_MESSAGES;
const EXAONE_MAX_REPLY = 1500;
// 엑사원 모델 이름이 바뀌었거나 그 모델만 밀릴 때를 대비한 예비 모델
// (모델 없음 · 503 · 429 일 때 시도. 시간 초과는 90초를 한 번 더 기다리지 않습니다)
const EXAONE_FALLBACK_MODELS = String(process.env.EXAONE_MODEL_FALLBACKS || 'k-exaone,k-exaone-2.5')
  .split(',').map((s) => s.trim()).filter(Boolean);
let exaoneActiveModel = EXAONE_MODEL;

// NVIDIA NIM 직원 설정
const NVIDIA_API_KEY = String(process.env.NVIDIA_API_KEY || '').trim();
const NVIDIA_MODEL = String(process.env.NVIDIA_MODEL || '').trim() || Nvidia.DEFAULT_MODEL;
const NVIDIA_API_URL = String(process.env.NVIDIA_API_URL || '').trim() || Nvidia.API_BASE;
const NVIDIA_TIMEOUT_MS = clampInt(process.env.NVIDIA_TIMEOUT_MS, 2000, 120000, Nvidia.DEFAULT_TIMEOUT_MS);
const NVIDIA_ENABLED = !!NVIDIA_API_KEY;
const NVIDIA_CONTEXT = Nvidia.CONTEXT_MESSAGES;
const NVIDIA_MAX_REPLY = 1200;
// 앞 모델이 내려가거나 일시 장애(DEGRADED)일 때 차례로 시도합니다.
// 2026-12-14 실호출 검증: super-vl → nano-omni → laguna 순서로 모두 한국어 답이 나옵니다.
const NVIDIA_FALLBACK_MODELS = String(process.env.NVIDIA_MODEL_FALLBACKS
  || 'nvidia/nemotron-3.5-super-vl-120b-a12b,nvidia/nemotron-3-nano-omni-30b-a3b-reasoning,poolside/laguna-xs-2.1')
  .split(',').map((s) => s.trim()).filter(Boolean);
let nvidiaActiveModel = NVIDIA_MODEL;

// Groq 직원 설정 (무료 API · OpenAI 호환, 키가 없으면 조용히 꺼짐)
const GROQ_API_KEY = String(process.env.GROQ_API_KEY || '').trim();
const GROQ_MODEL = String(process.env.GROQ_MODEL || '').trim() || Groq.DEFAULT_MODEL;
const GROQ_API_URL = String(process.env.GROQ_API_URL || '').trim() || Groq.API_BASE;
const GROQ_TIMEOUT_MS = clampInt(process.env.GROQ_TIMEOUT_MS, 2000, 120000, Groq.DEFAULT_TIMEOUT_MS);
const GROQ_ENABLED = !!GROQ_API_KEY;
const GROQ_CONTEXT = Groq.CONTEXT_MESSAGES;
const GROQ_MAX_REPLY = 1500;
// 기본 모델이 내려가거나 그 계정에서 제공되지 않을 때 차례로 시도합니다.
const GROQ_FALLBACK_MODELS = String(process.env.GROQ_MODEL_FALLBACKS || 'openai/gpt-oss-20b')
  .split(',').map((s) => s.trim()).filter(Boolean);
let groqActiveModel = GROQ_MODEL;

// OpenRouter 직원 설정 (무료 모델 라우터 · OpenAI 호환, 키가 없으면 조용히 꺼짐)
const OPENROUTER_API_KEY = String(process.env.OPENROUTER_API_KEY || '').trim();
const OPENROUTER_MODEL = String(process.env.OPENROUTER_MODEL || '').trim() || OpenRouter.DEFAULT_MODEL;
const OPENROUTER_API_URL = String(process.env.OPENROUTER_API_URL || '').trim() || OpenRouter.API_BASE;
const OPENROUTER_TIMEOUT_MS = clampInt(process.env.OPENROUTER_TIMEOUT_MS, 2000, 120000, OpenRouter.DEFAULT_TIMEOUT_MS);
const OPENROUTER_ENABLED = !!OPENROUTER_API_KEY;
const OPENROUTER_CONTEXT = OpenRouter.CONTEXT_MESSAGES;
const OPENROUTER_MAX_REPLY = 1500;
// 무료 라우터가 고른 모델이 밀리거나(429·404·503) 그 모델이 빠지면 차례로 시도합니다.
// 둘 다 2026-12-17 OpenRouter 모델 목록에서 확인한 무료 모델입니다.
// 무료 라우터가 추론 모델을 고를 때가 있어, 본문이 잘리면 예비 모델로 한 번 더 부릅니다.
// 환경변수로 예비 모델을 정했다고 해도, 아래 기본값은 항상 맨 뒤에 붙여 둡니다.
// (예전 세션에서 환경변수를 비워 두어 예비 모델이 하나도 없던 적이 있습니다)
const OPENROUTER_FALLBACK_BUILTIN = ['nvidia/nemotron-3.5-lightning:free', 'google/gemma-4-31b-it:free'];
const OPENROUTER_FALLBACK_MODELS = String(process.env.OPENROUTER_MODEL_FALLBACKS
  || 'google/gemma-4-31b-it:free,nvidia/nemotron-3.5-lightning:free')
  .split(',').map((s) => s.trim()).filter(Boolean)
  .concat(OPENROUTER_FALLBACK_BUILTIN)
  .filter((m, i, arr) => arr.indexOf(m) === i);
let openrouterActiveModel = OPENROUTER_MODEL;

const MAX_TEXT = 4000;
const MAX_MESSAGES = 2000;
// 기본 직원(피클AI·메타 뮤즈) + API 직원(제미나이·엑사원·엔비디아·그록·오픈라우터)까지 7명이 최대라
// 사용자가 직접 추가할 여유까지 두고 8명으로 잡습니다.
const MAX_AGENTS = 8;
// 주제별 작업방은 30개까지
const MAX_ROOMS = 30;
const MAX_ROOM_NAME = 40;
const MAX_NICKNAME = 20;
const MAX_ASSIGN_ROLE = 60;
const MAX_ASSIGN_NOTE = 200;
// 회의 안건 길이와 회의록 보관량 (회의록 탭에서 지난 회의를 카드로 봅니다)
const MAX_AGENDA = 200;
const MAX_MEETING_LOG = 60;
const MAX_MINUTES_ITEMS = 80;
const DEFAULT_NICKNAME = '사용자';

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
// 백업 파일은 메시지 2000건까지 담기므로 넉넉히 받습니다.
const MAX_BACKUP_BODY = 24 * 1024 * 1024;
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
// 회의 제한 시간 기본값은 30분입니다. 화면에서는 10·20·30·60분 중에서 고를 수 있습니다.
const DEFAULT_DURATION_MIN = 30;
// 예전 기본값(10분)으로 저장된 회의를 30분으로 옮길 때, 사용자가 직접 고른 10분은 건드리지 않습니다.
const LEGACY_DURATION_MIN = 10;

// 회의 기본 발언 순서 (사용자가 정한 순서): 제미나이 → 그록 → 피클AI → 엔비디아 → 엑사원
// 2026-12-17에 합류한 오픈라우터는 그 다섯 뒤에 붙습니다.
// 메타 뮤즈는 회의가 멈추지 않도록 기본 순서에서 빼 두었습니다.
// (직원 목록에는 그대로 남아 있어 설정에서 '다시 보이기'하면 쓸 수 있습니다)
// 여기 없는 직원(사용자가 직접 추가한 에이전트, 다시 켠 뮤즈)은 그 뒤에 붙습니다.
const DEFAULT_MEETING_ORDER = ['gemini', 'groq', 'pickle', 'nvidia', 'exaone', 'openrouter'];

// 예전 버전이 '기본값'으로 저장해 둔 회의 순서들입니다.
// 방 설정에 이 순서가 남아 있으면 새 기본 순서로 자연스럽게 옮깁니다. (직접 고른 순서는 건드리지 않습니다)
const LEGACY_DEFAULT_MEETING_ORDERS = [
  // 2026-12-16까지의 기본 순서 (오픈라우터 합류 전)
  ['gemini', 'groq', 'pickle', 'nvidia', 'exaone'],
  ['gemini', 'pickle', 'muse', 'nvidia', 'exaone', 'groq'],
  ['gemini', 'pickle', 'muse', 'nvidia', 'exaone'],
  ['pickle', 'gemini', 'nvidia', 'exaone', 'groq'],
  ['pickle', 'gemini', 'muse', 'nvidia', 'exaone'],
  ['pickle', 'muse'],
  ['muse', 'pickle']
];

function sameIdList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

// ids 안에 있는 직원만 남긴 옛 기본 순서와 같은지 봅니다.
function isLegacyDefaultOrder(order, ids) {
  return LEGACY_DEFAULT_MEETING_ORDERS.some((legacy) =>
    sameIdList(order, legacy.filter((id) => ids.indexOf(id) >= 0)));
}

// 지금 있는 직원만 남겨 회의 기본 순서를 만듭니다.
// hiddenIds 를 주면 숨긴 직원은 빼고 만듭니다. (회의에서는 숨긴 직원의 차례가 오지 않으므로)
function defaultMeetingOrder(agents, hiddenIds) {
  const hidden = (Array.isArray(hiddenIds) ? hiddenIds : []).map((id) => String(id));
  const ids = (Array.isArray(agents) ? agents : []).map((a) => a.id).filter((id) => hidden.indexOf(id) < 0);
  const order = DEFAULT_MEETING_ORDER.filter((id) => ids.indexOf(id) >= 0);
  for (const id of ids) if (order.indexOf(id) < 0) order.push(id);
  return order;
}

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

// 기본 방 2개 (지우거나 이름을 바꿀 수 없음)
const BUILTIN_ROOMS = [
  { id: 'directive', name: '비서실 지시', emoji: '🗂', type: 'directive' },
  { id: 'chat', name: '에이전트 채팅방', emoji: '💬', type: 'chat' }
];

function emptyMeeting() {
  return {
    active: false, maxTurns: 5, turnCount: 0,
    order: [], nextAgentId: null, agenda: '',
    startedAt: null, endedAt: null, durationMinutes: DEFAULT_DURATION_MIN,
    // 사용자가 직접 고른 시간인지 (아니면 기본값 → 예전 기본값이면 30분으로 옮깁니다)
    durationChosen: false
  };
}

// 저장소를 읽을 때 쓰는 회의 상태 정리 (전역 store 를 건드리지 않는 순수 함수)
function normalizeMeeting(src, agents, hiddenIds) {
  const mt = Object.assign(emptyMeeting(), src && typeof src === 'object' ? src : {});
  const ids = (Array.isArray(agents) ? agents : []).map((a) => a.id);
  const hidden = (Array.isArray(hiddenIds) ? hiddenIds : []).map((id) => String(id));
  mt.active = !!mt.active;
  mt.maxTurns = clampInt(mt.maxTurns, 1, 30, 5);
  mt.turnCount = clampInt(mt.turnCount, 0, 9999, 0);
  mt.agenda = cleanAgenda(mt.agenda);
  mt.durationMinutes = clampInt(mt.durationMinutes, 1, 240, DEFAULT_DURATION_MIN);
  mt.durationChosen = !!mt.durationChosen;
  // 진행 중인 회의는 그대로 두고, 대기 중인 회의만 옛 기본값(10분)을 새 기본값(30분)으로 옮깁니다.
  // 사용자가 직접 고른 10분(durationChosen)은 그대로 둡니다.
  if (!mt.active && !mt.durationChosen && mt.durationMinutes === LEGACY_DURATION_MIN) {
    mt.durationMinutes = DEFAULT_DURATION_MIN;
  }
  mt.order = Array.isArray(mt.order) ? mt.order.filter((id) => ids.indexOf(id) >= 0) : [];
  mt.order = Array.from(new Set(mt.order));
  // 숨긴 직원은 대기 중인 회의 순서에서 뺍니다. (차례가 와도 답하지 않아 회의가 멈추므로)
  if (!mt.active) mt.order = mt.order.filter((id) => hidden.indexOf(id) < 0);
  // 비어 있거나, 예전 기본 순서(옛 버전이 저장한 기본값)나 직원 목록 순서 그대로면 새 기본 순서를 씁니다.
  // 진행 중인 회의는 차례가 엇갈리지 않도록 그대로 둡니다.
  if (!mt.order.length
    || (!mt.active && (sameIdList(mt.order, ids) || isLegacyDefaultOrder(mt.order, ids)))) {
    mt.order = defaultMeetingOrder(agents, hidden);
  }
  mt.nextAgentId = mt.nextAgentId && ids.indexOf(mt.nextAgentId) >= 0 ? mt.nextAgentId : null;
  if (mt.active && !mt.nextAgentId) mt.nextAgentId = mt.order[mt.turnCount % mt.order.length] || null;
  if (!mt.active) mt.nextAgentId = null;
  mt.startedAt = mt.startedAt || null;
  mt.endedAt = mt.endedAt || null;
  return mt;
}

function cleanRoomName(raw, fallback) {
  const name = String(raw === undefined || raw === null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const value = name || fallback || '새 작업방';
  return Array.from(value).slice(0, MAX_ROOM_NAME).join('');
}

function cleanEmoji(raw, fallback) {
  const value = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!value) return fallback || '🗂';
  return Array.from(value).slice(0, 4).join('');
}

function cleanAgenda(raw) {
  return String(raw === undefined || raw === null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_AGENDA);
}

function cleanNickname(raw) {
  const value = String(raw === undefined || raw === null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!value) return DEFAULT_NICKNAME;
  return Array.from(value).slice(0, MAX_NICKNAME).join('');
}

// 방마다 직원별 담당 역할/메모
function cleanAssignments(raw, agents) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const a of agents) {
    const item = raw[a.id];
    if (!item || typeof item !== 'object') continue;
    const role = String(item.role === undefined || item.role === null ? '' : item.role).trim().slice(0, MAX_ASSIGN_ROLE);
    const note = String(item.note === undefined || item.note === null ? '' : item.note).trim().slice(0, MAX_ASSIGN_NOTE);
    if (role || note) out[a.id] = { role, note };
  }
  return out;
}

function defaultStore() {
  const createdAt = nowIso();
  const agents = [
    {
      id: 'muse', name: '메타 뮤즈', role: 'Meta Muse', subtitle: '아이디어 · 기획',
      emoji: '🎧', color: '#7c5cf0', heartbeatSec: DEFAULT_HEARTBEAT, lastSeen: null
    },
    {
      id: 'pickle', name: '피클AI', role: 'Pickle AI', subtitle: '실행 · 정리',
      emoji: '🥒', color: '#2f9e5f', heartbeatSec: DEFAULT_HEARTBEAT, lastSeen: null
    }
  ];
  const roomList = BUILTIN_ROOMS.map((r) => ({
    id: r.id, name: r.name, emoji: r.emoji, type: r.type, builtin: true,
    createdAt, assignments: {}
  }));
  const order = defaultMeetingOrder(agents);
  const meetings = {};
  for (const r of roomList) meetings[r.id] = Object.assign(emptyMeeting(), { order: order.slice() });

  return {
    version: 2,
    createdAt,
    settings: { title: 'AI 오피스', pollSeconds: DEFAULT_HEARTBEAT, userNickname: DEFAULT_NICKNAME },
    agents,
    messages: [],
    roomList,
    meetings,
    meetingLog: [],
    // 예전 프로그램·스크립트가 store.meeting 을 읽어도 되도록 chat 방 회의를 그대로 비춥니다.
    meeting: meetings.chat,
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

  s.version = 2;
  s.settings = Object.assign({}, base.settings, s.settings || {});
  s.settings.pollSeconds = clampInt(s.settings.pollSeconds, 5, 600, DEFAULT_HEARTBEAT);
  s.settings.userNickname = cleanNickname(s.settings.userNickname);
  s.settings.hiddenAgents = Array.isArray(s.settings.hiddenAgents)
    ? Array.from(new Set(s.settings.hiddenAgents.map((x) => String(x)).filter(Boolean))).slice(0, 40)
    : [];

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
        room: String(m.room || 'directive'),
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

  /* ---- 방 목록 (기본 방 2개 + 주제별 작업방) ---- */
  const incomingRooms = Array.isArray(s.roomList) ? s.roomList : [];
  const roomList = BUILTIN_ROOMS.map((r) => {
    const found = incomingRooms.find((x) => x && x.id === r.id) || {};
    return {
      id: r.id,
      name: r.name,
      emoji: r.emoji,
      type: r.type,
      builtin: true,
      createdAt: found.createdAt || s.createdAt || nowIso(),
      assignments: cleanAssignments(found.assignments, s.agents)
    };
  });
  const seenRoomIds = new Set(roomList.map((r) => r.id));
  for (const raw of incomingRooms) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || seenRoomIds.has(id)) continue;
    if (raw.builtin) continue;
    seenRoomIds.add(id);
    roomList.push({
      id,
      name: cleanRoomName(raw.name, '새 작업방'),
      emoji: cleanEmoji(raw.emoji, '🗂'),
      type: 'topic',
      builtin: false,
      createdAt: raw.createdAt || nowIso(),
      assignments: cleanAssignments(raw.assignments, s.agents)
    });
    if (roomList.length >= MAX_ROOMS + BUILTIN_ROOMS.length) break;
  }
  s.roomList = roomList;

  /* ---- 방마다 독립된 회의 상태 ---- */
  const rawMeetings = (s.meetings && typeof s.meetings === 'object' && !Array.isArray(s.meetings)) ? s.meetings : {};
  const legacyChat = (s.meeting && typeof s.meeting === 'object') ? s.meeting : null;
  const meetings = {};
  for (const r of s.roomList) {
    const source = rawMeetings[r.id] || (r.id === 'chat' ? legacyChat : null) || {};
    meetings[r.id] = normalizeMeeting(source, s.agents, s.settings.hiddenAgents);
  }
  s.meetings = meetings;
  // 기존 외부 봇·스크립트 호환: 최상위 meeting 은 chat 방 회의를 그대로 가리킵니다.
  s.meeting = s.meetings.chat;

  /* ---- 회의록 (없으면 빈 목록) ---- */
  const rawLog = Array.isArray(s.meetingLog) ? s.meetingLog : [];
  s.meetingLog = rawLog
    .filter((e) => e && typeof e === 'object' && e.room)
    .map((e) => ({
      id: String(e.id || ('mt_' + randomHex(4))).slice(0, 40),
      room: String(e.room).slice(0, 40),
      roomName: String(e.roomName || e.room || '').slice(0, 40),
      agenda: cleanAgenda(e.agenda),
      maxTurns: clampInt(e.maxTurns, 1, 30, 5),
      durationMinutes: clampInt(e.durationMinutes, 1, 240, DEFAULT_DURATION_MIN),
      orderNames: Array.isArray(e.orderNames) ? e.orderNames.map((n) => String(n).slice(0, 40)).slice(0, MAX_AGENTS) : [],
      startedAt: e.startedAt || null,
      endedAt: e.endedAt || null,
      status: e.status === 'active' ? 'active' : 'ended',
      turnCount: clampInt(e.turnCount, 0, 9999, 0),
      reason: e.reason ? String(e.reason).slice(0, 200) : null,
      minutes: (Array.isArray(e.minutes) ? e.minutes : [])
        .filter((m) => m && typeof m === 'object')
        .map((m) => ({
          id: Number(m.id) || 0,
          senderName: String(m.senderName || '').slice(0, 40),
          sender: String(m.sender || ''),
          isAgent: !!m.isAgent,
          system: !!m.system,
          text: String(m.text || '').slice(0, 1200),
          createdAt: m.createdAt || null
        }))
        .slice(-MAX_MINUTES_ITEMS)
    }))
    .slice(-MAX_MEETING_LOG);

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

/* --------------------------- AI 직원 자동 응답 엔진 --------------------------- */
/*
 * 제미나이(Google) · 엑사원(LG) · 엔비디아(NVIDIA) · 그록(Groq) · 오픈라우터(OpenRouter)는 서버가 직접 운영하는 직원입니다.
 * 키가 없으면 그 직원은 조용히 꺼지고, 나머지 기능(지시·회의·멘션)은 그대로 동작합니다.
 *
 * - 지시실(directive): target 이 나이거나 @이름/@all 로 불렸을 때 한 번 답합니다.
 * - 회의방(chat)·작업방(topic): 회의가 진행 중이면 내 차례일 때만, 아니면 @이름 으로 불렸을 때 답합니다.
 * - 에이전트끼리 무한 핑퐁하지 않도록, 회의 밖에서는 다른 직원의 발언에 반응하지 않습니다.
 */

const autoAgents = [];

function registerAutoAgent(def) {
  const auto = {
    id: def.id,
    label: def.label || def.module.AGENT.name,
    module: def.module,
    format: def.format || 'openai',
    enabled: !!def.enabled,
    client: def.client || null,
    activeModel: def.model,
    configuredModel: def.model,
    fallbacks: Array.isArray(def.fallbacks) ? def.fallbacks.slice() : [],
    // 시간 초과(abort)일 때 예비 모델로 다시 시도할 횟수 (기본 0 = 재시도 안 함)
    retryOnTimeout: Number(def.retryOnTimeout) > 0 ? Number(def.retryOnTimeout) : 0,
    // 한 번 부를 때 기다리는 시간 (ms). /api/state 로 실제 적용값을 확인할 수 있게 둡니다.
    timeoutMs: Number(def.timeoutMs) > 0
      ? Number(def.timeoutMs)
      : (Number(def.module && def.module.DEFAULT_TIMEOUT_MS) > 0 ? Number(def.module.DEFAULT_TIMEOUT_MS) : null),
    contextLimit: def.contextLimit || def.module.CONTEXT_MESSAGES || 12,
    maxReply: def.maxReply || 1500,
    maxOutputTokens: def.maxOutputTokens || 1024,
    // 마지막으로 답한 때 / 실패한 때와 그 이유 — /api/state 의 office.<직원> 에서 볼 수 있습니다.
    // (키가 맞는지, 한도에 걸렸는지 화면만 보고도 알 수 있게 메모리에만 남깁니다)
    lastSuccessAt: null,
    lastErrorAt: null,
    lastError: null,
    lastErrorStatus: null,
    state: { queue: [], busy: false, handled: new Set() }
  };
  autoAgents.push(auto);
  return auto;
}

function autoAgentById(id) {
  const key = String(id || '');
  return autoAgents.find((a) => a.id === key) || null;
}

function autoStaffAgent(autoOrId) {
  const auto = typeof autoOrId === 'string' ? autoAgentById(autoOrId) : autoOrId;
  if (!auto) return null;
  return store.agents.find((a) => a.id === auto.id) || null;
}

function autoEnabledHere(autoOrId) {
  const auto = typeof autoOrId === 'string' ? autoAgentById(autoOrId) : autoOrId;
  if (!auto || !auto.enabled || !auto.client) return false;
  return !!autoStaffAgent(auto);
}

// 모든 방(기본 방 2개 + 주제별 작업방)의 id
function allRoomIds() {
  return (Array.isArray(store.roomList) ? store.roomList : []).map((r) => r.id);
}

// 서버 시작 시 직원을 agents 목록에 넣고, 모든 방의 회의 순서에도 끼워 넣습니다.
function ensureAutoAgent(autoOrId) {
  const auto = typeof autoOrId === 'string' ? autoAgentById(autoOrId) : autoOrId;
  if (!auto || !auto.enabled) return false;
  let agent = autoStaffAgent(auto);
  let changed = false;
  if (!agent) {
    if (store.agents.length >= MAX_AGENTS) {
      console.warn('[AI 오피스] ' + auto.label + ' 을(를) 넣지 못했습니다. 에이전트가 이미 ' + MAX_AGENTS + '명입니다.');
      return false;
    }
    agent = Object.assign({}, auto.module.AGENT, { lastSeen: nowIso() });
    store.agents.push(agent);
    changed = true;
  }
  for (const roomId of allRoomIds()) {
    const mt = meetingFor(roomId);
    if (mt.order.indexOf(agent.id) < 0) {
      // 기본 순서대로 돌던 방이면 새 직원까지 넣어 기본 순서로 다시 맞추고,
      // 손으로 정해 둔 순서라면 뒤에 붙입니다.
      const wasDefault = sameIdList(mt.order, defaultMeetingOrder(store.agents.filter((a) => a.id !== agent.id)));
      mt.order.push(agent.id);
      if (wasDefault) mt.order = defaultMeetingOrder(store.agents);
      if (mt.active && !mt.nextAgentId) mt.nextAgentId = mt.order[mt.turnCount % mt.order.length];
      changed = true;
    }
  }
  agent.lastSeen = nowIso();
  if (changed) saveStore(store);
  return true;
}

function ensureAllAutoAgents() {
  let any = false;
  for (const auto of autoAgents) {
    if (!auto.enabled) continue;
    if (ensureAutoAgent(auto)) any = true;
  }
  return any;
}

// 화면에서 '연결됨'으로 보이도록 heartbeat 를 스스로 유지합니다.
// (디스크에는 2분에 한 번만 적고, 그 사이에는 메모리의 lastSeen 만 갱신합니다.)
function startAutoHeartbeats() {
  const running = autoAgents.filter((a) => a.enabled);
  if (!running.length) return;
  let savedAt = 0;
  const beat = () => {
    let touched = false;
    for (const auto of running) {
      const agent = autoStaffAgent(auto);
      if (!agent) continue;
      agent.lastSeen = nowIso();
      touched = true;
    }
    if (touched && nowMs() - savedAt >= 120000) {
      savedAt = nowMs();
      saveStore(store);
    }
  };
  beat();
  const timer = setInterval(beat, Math.max(10, DEFAULT_HEARTBEAT - 5) * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

// 글 안에 @이름 · @id · @all 이 있는지 (@all 은 parseMentions 가 all 로 잡아 줍니다)
function mentionsAuto(text, autoOrId) {
  const auto = typeof autoOrId === 'string' ? autoAgentById(autoOrId) : autoOrId;
  const agent = autoStaffAgent(auto);
  if (!agent) return false;
  const info = Mentions.parseMentions(String(text || ''), [agent]);
  return !!info.all || info.ids.indexOf(agent.id) >= 0;
}

function enqueueAutoReply(autoOrId, item) {
  const auto = typeof autoOrId === 'string' ? autoAgentById(autoOrId) : autoOrId;
  if (!auto || !autoEnabledHere(auto) || !item) return false;
  const key = item.triggerId ? String(item.triggerId) : '';
  if (key && auto.state.handled.has(key)) return false;
  if (key) {
    auto.state.handled.add(key);
    if (auto.state.handled.size > 500) auto.state.handled.clear();
  }
  auto.state.queue.push(item);
  processAutoQueue(auto);
  return true;
}

async function processAutoQueue(auto) {
  if (!auto || auto.state.busy) return;
  auto.state.busy = true;
  try {
    while (auto.state.queue.length) {
      const item = auto.state.queue.shift();
      try {
        await replyAsAuto(auto, item);
      } catch (err) {
        // 오류는 로그와 직원 상태에 남기고 서버는 계속 돌아갑니다.
        auto.lastError = String(err && err.message ? err.message : err).slice(0, 300);
        auto.lastErrorAt = nowIso();
        auto.lastErrorStatus = err && err.status ? Number(err.status) : null;
        console.error('[AI 오피스] ' + auto.label + ' 응답 실패:', err && err.message ? err.message : err);
      }
    }
  } finally {
    auto.state.busy = false;
  }
}

// 시간 초과는 그 모델이 유난히 느릴 때 납니다. 예비 모델은 훨씬 빨리 답하는 경우가 많으므로
// 제미나이(retryOnTimeout: 1)만 다른 모델로 한 번 더 시도합니다.
// 엑사원은 기본 시간 초과가 90초라 한 번 더 기다리면 미니앱 폴링 상한(150초)에 닿기 때문입니다.
function isTimeoutError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const msg = String(err.message || err);
  return err.timeout === true || name === 'TimeoutError' || name === 'AbortError'
    || /abort|timeout|timed out|시간 초과/i.test(msg);
}

// 모델이 없거나 단종된 경우("not found")뿐 아니라, 그 모델만 잠시 밀리거나 느릴 때 오는
// 503 Overloaded / 429 분당 한도 / 시간 초과(abort) 도 예비 모델로 넘어가도록 잡습니다.
function isModelUnavailable(err, auto) {
  if (!err) return false;
  if (err.status === 404 || err.status === 410) return true;
  // 본문이 잘려 비었으면(err.truncated) 그 모델이 추론에 토큰을 다 쓴 것이라
  // 다음 모델로 한 번 더 시도합니다. (오픈라우터 무료 라우터에서 종종 생김)
  if (err.truncated) return true;
  // 503 은 서비스가 잠깐 밀릴 때 옵니다. (Gemini "high demand", NIM Overloaded)
  // 그 모델만 붐비는 것일 수 있으니 예비 모델로 한 번 더 시도합니다.
  if (err.status === 503) return true;
  // 429 는 분당·일일 한도입니다. 모델마다 한도가 따로 잡히는 경우가 있어 예비 모델도 시도합니다.
  if (err.status === 429) return true;
  if (isTimeoutError(err)) return !!(auto && Number(auto.retryOnTimeout) > 0);
  const msg = String(err.message || '').toLowerCase();
  if (/degraded|cannot be invoked|temporarily unavailable|overloaded|high demand|is not available|not available|service unavailable/.test(msg)) return true;
  return /not found|not_found|is not supported|no longer available|does not exist|unknown model|unsupported model|invalid model|deprecated/.test(msg);
}

async function generateWithFallback(auto, request) {
  const models = [auto.activeModel].concat(auto.fallbacks)
    .filter((m, i, arr) => m && arr.indexOf(m) === i);
  // 시간 초과로 다른 모델을 다시 부르는 횟수 상한 (0 이면 재시도하지 않음)
  const timeoutBudget = Number(auto.retryOnTimeout) > 0 ? Number(auto.retryOnTimeout) : 0;
  let timeouts = 0;
  let lastErr = null;
  // 어떤 모델이 왜 실패했는지 오류 문구에 남깁니다. (무료 라우터처럼 종류가 바뀌는 곳에서 원인 파악용)
  const tried = [];
  for (const model of models) {
    try {
      const result = await auto.client.generate(Object.assign({}, request, { model }));
      if (result.model && result.model !== auto.activeModel) {
        auto.activeModel = result.model;
        console.log('[AI 오피스] ' + auto.label + ' 은(는) ' + auto.activeModel + ' 모델로 답합니다.');
      }
      return result;
    } catch (err) {
      lastErr = err;
      tried.push(model + (err && err.truncated ? '(잘림)' : (err && err.status ? '(' + err.status + ')' : '')));
      // 오래 기다린 끝의 시간 초과는 전체 대기 시간을 지키려고 정해진 횟수까지만 재시도합니다.
      if (isTimeoutError(err)) {
        timeouts += 1;
        if (timeouts > timeoutBudget) break;
      }
      if (!isModelUnavailable(err, auto)) break;
      console.warn('[AI 오피스] 모델 ' + model + ' 을(를) 쓸 수 없어 다음 모델을 시도합니다: ' + err.message);
    }
  }
  if (lastErr && tried.length > 1) {
    lastErr.message = String(lastErr.message || '') + ' [시도: ' + tried.join(', ') + ']';
  }
  throw lastErr || new Error(auto.label + ' 모델을 찾지 못했습니다.');
}

/* ---- 시스템 프롬프트: 사용자 호칭 + 방 이름 + 담당 역할 ---- */

function userNickname() {
  return cleanNickname(store.settings.userNickname);
}

function roomDisplayName(roomId) {
  const rec = roomRecord(roomId);
  if (rec) return rec.name;
  const b = builtinRoom(roomId);
  if (b) return b.name;
  return String(roomId || '방');
}

function assignmentFor(roomId, agentId) {
  const rec = roomRecord(roomId);
  if (!rec || !rec.assignments || typeof rec.assignments !== 'object') return null;
  const item = rec.assignments[agentId];
  return item && typeof item === 'object' ? item : null;
}

function systemPromptFor(auto, roomId, agent) {
  const parts = [auto.module.SYSTEM_PROMPT];
  const nick = userNickname();
  if (nick && nick !== DEFAULT_NICKNAME) {
    parts.push('사용자를 부를 때는 "' + nick + '"이라고 부른다.');
  }
  const asg = assignmentFor(roomId, agent.id);
  const lines = ['[지금 방] "' + roomDisplayName(roomId) + '"'];
  if (asg && asg.role) lines.push('네 담당: ' + asg.role);
  if (asg && asg.note) lines.push('담당 메모: ' + asg.note);
  parts.push(lines.join('\n'));
  return parts.join('\n\n');
}

async function replyAsAuto(auto, item) {
  const agent = autoStaffAgent(auto);
  if (!agent || !auto.client) return false;

  const room = isKnownRoom(item.room) ? item.room : 'chat';
  // 회의 차례는 부르는 사이에 바뀌었을 수 있어, 부르기 전에 한 번 더 확인합니다.
  const isMeetingTurn = () => {
    const mt = meetingFor(room);
    return !!mt.active && mt.nextAgentId === agent.id;
  };
  if (item.mode === 'meeting' && !isMeetingTurn()) return false;

  const recent = store.messages.filter((m) => m.room === room).slice(-auto.contextLimit);
  const instruction = auto.module.INSTRUCTIONS[item.mode] || auto.module.INSTRUCTIONS[room] || auto.module.INSTRUCTIONS.directive;
  const systemPrompt = systemPromptFor(auto, room, agent);
  const temperature = item.mode === 'meeting' ? 0.8 : 0.6;
  const request = auto.format === 'gemini'
    ? {
      contents: auto.module.appendInstruction(auto.module.buildContents(recent, { limit: auto.contextLimit }), instruction),
      systemPrompt,
      temperature,
      maxOutputTokens: auto.maxOutputTokens
    }
    : {
      chatMessages: recent,
      instruction,
      systemPrompt,
      temperature,
      maxOutputTokens: auto.maxOutputTokens
    };

  let result = null;
  try {
    result = await generateWithFallback(auto, request);
  } catch (err) {
    // 회의 중에는 실패로 회의가 멈추지 않도록, 다음 차례로 넘겨 줍니다. (무한 루프 방지 포함)
    if (item.mode === 'meeting') skipMeetingTurnAfterFailure(auto, agent, room, '잠시 응답하지 않아');
    throw err;
  }

  const text = String(result && result.text ? result.text : '').trim().slice(0, auto.maxReply);
  if (!text) {
    console.warn('[' + auto.label + '] 응답이 비어 있어 건너뜁니다.');
    if (item.mode === 'meeting') skipMeetingTurnAfterFailure(auto, agent, room, '답을 비워 보내');
    return false;
  }

  // 답을 만드는 사이 회의가 끝났거나 차례가 넘어갔으면 늦은 답은 버립니다.
  if (item.mode === 'meeting' && !isMeetingTurn()) return false;
  const mtNow = meetingFor(room);
  if (roomKind(room) !== 'directive' && mtNow.active && mtNow.nextAgentId !== agent.id) return false;

  agent.lastSeen = nowIso();
  auto.lastSuccessAt = nowIso();
  auto.lastError = null;
  auto.lastErrorStatus = null;
  const posted = addMessage({
    room,
    sender: agent.id,
    senderName: agent.name,
    target: room === 'directive' ? 'user' : null,
    text,
    isAgent: true
  });

  if (room === 'directive') markDirectiveRead(agent.id);
  let nextAutoId = null;
  if (isMeetingTurn()) {
    // 누군가 제대로 발언했으니 '연속 실패' 기록은 지웁니다.
    resetMeetingFailStreak(room);
    const turn = advanceMeetingTurn(room);
    if (!turn.meetingEnded && turn.nextAgentId && autoAgentById(turn.nextAgentId)) nextAutoId = turn.nextAgentId;
  }
  saveStore(store);

  console.log('[AI 오피스] ' + auto.label + ' 발언 #' + posted.id + ' (' + room + '/' + item.mode + ')');

  // 다음 차례도 서버가 운영하는 직원이면 이어서 발언합니다. (회의 최대 턴 안에서만)
  if (nextAutoId) {
    enqueueAutoReply(nextAutoId, { room, mode: 'meeting', triggerId: posted.id, text: '' });
  }
  return true;
}

// 사용자가 보낸 메시지에서 서버 직원을 부른 경우
function triggerAutoFromUser(room, created, text) {
  if (!Array.isArray(created) || !created.length) return;
  const trigger = created[0];
  for (const auto of autoAgents) {
    if (!autoEnabledHere(auto)) continue;

    if (roomKind(room) === 'directive') {
      // target 이 그 직원이거나, @이름/@id/@all 로 지시한 경우 (@all 은 직원마다 몫이 따로 생깁니다)
      if (!created.some((m) => m.target === auto.id)) continue;
      enqueueAutoReply(auto, { room, mode: 'directive', triggerId: trigger.id, text });
      continue;
    }

    // 회의·작업방: 진행 중인 회의에서는 발언 순서가 우선입니다.
    const mt = meetingFor(room);
    if (mt.active) {
      if (mt.nextAgentId === auto.id) {
        enqueueAutoReply(auto, { room, mode: 'meeting', triggerId: trigger.id, text });
      }
      continue;
    }
    if (!mentionsAuto(text, auto)) continue;
    enqueueAutoReply(auto, { room, mode: 'chat', triggerId: trigger.id, text });
  }
}

// 다른 에이전트의 발언에는 회의 차례일 때만 반응합니다. (무한 핑퐁 방지)
function triggerAutoFromAgent(room, senderId, messageId) {
  if (roomKind(room) === 'directive') return;
  for (const auto of autoAgents) {
    if (!autoEnabledHere(auto)) continue;
    if (senderId === auto.id) continue;
    const mt = meetingFor(room);
    if (!mt.active || mt.nextAgentId !== auto.id) continue;
    enqueueAutoReply(auto, { room, mode: 'meeting', triggerId: messageId, text: '' });
  }
}

/* ---- 직원 등록 ---- */

registerAutoAgent({
  id: 'gemini',
  label: '제미나이',
  module: Gemini,
  format: 'gemini',
  enabled: GEMINI_ENABLED,
  model: GEMINI_MODEL,
  fallbacks: GEMINI_FALLBACK_MODELS,
  retryOnTimeout: 1,
  timeoutMs: GEMINI_TIMEOUT_MS,
  contextLimit: GEMINI_CONTEXT,
  maxReply: GEMINI_MAX_REPLY,
  maxOutputTokens: 1024,
  client: GEMINI_ENABLED
    ? Gemini.createClient({ apiKey: GEMINI_API_KEY, model: GEMINI_MODEL, baseUrl: GEMINI_API_URL, timeoutMs: GEMINI_TIMEOUT_MS })
    : null
});

registerAutoAgent({
  id: 'exaone',
  label: '엑사원',
  module: Exaone,
  format: 'openai',
  enabled: EXAONE_ENABLED,
  model: EXAONE_MODEL,
  fallbacks: EXAONE_FALLBACK_MODELS,
  timeoutMs: EXAONE_TIMEOUT_MS,
  contextLimit: EXAONE_CONTEXT,
  maxReply: EXAONE_MAX_REPLY,
  maxOutputTokens: Exaone.DEFAULT_MAX_TOKENS,
  client: EXAONE_ENABLED
    ? Exaone.createClient({ apiKey: EXAONE_API_KEY, model: EXAONE_MODEL, baseUrl: EXAONE_API_URL, timeoutMs: EXAONE_TIMEOUT_MS })
    : null
});

registerAutoAgent({
  id: 'nvidia',
  label: '엔비디아',
  module: Nvidia,
  format: 'openai',
  enabled: NVIDIA_ENABLED,
  model: NVIDIA_MODEL,
  fallbacks: NVIDIA_FALLBACK_MODELS,
  timeoutMs: NVIDIA_TIMEOUT_MS,
  contextLimit: NVIDIA_CONTEXT,
  maxReply: NVIDIA_MAX_REPLY,
  maxOutputTokens: 1024,
  client: NVIDIA_ENABLED
    ? Nvidia.createClient({ apiKey: NVIDIA_API_KEY, model: NVIDIA_MODEL, baseUrl: NVIDIA_API_URL, timeoutMs: NVIDIA_TIMEOUT_MS })
    : null
});

registerAutoAgent({
  id: 'groq',
  label: '그록',
  module: Groq,
  format: 'openai',
  enabled: GROQ_ENABLED,
  model: GROQ_MODEL,
  fallbacks: GROQ_FALLBACK_MODELS,
  timeoutMs: GROQ_TIMEOUT_MS,
  contextLimit: GROQ_CONTEXT,
  maxReply: GROQ_MAX_REPLY,
  maxOutputTokens: 1024,
  client: GROQ_ENABLED
    ? Groq.createClient({ apiKey: GROQ_API_KEY, model: GROQ_MODEL, baseUrl: GROQ_API_URL, timeoutMs: GROQ_TIMEOUT_MS })
    : null
});

registerAutoAgent({
  id: 'openrouter',
  label: '오픈라우터',
  module: OpenRouter,
  format: 'openai',
  enabled: OPENROUTER_ENABLED,
  model: OPENROUTER_MODEL,
  fallbacks: OPENROUTER_FALLBACK_MODELS,
  timeoutMs: OPENROUTER_TIMEOUT_MS,
  contextLimit: OPENROUTER_CONTEXT,
  maxReply: OPENROUTER_MAX_REPLY,
  maxOutputTokens: 1024,
  // 무료 라우터가 추론 모델을 고르면 1024 토큰을 추론에 다 쓰고 본문 없이 끝납니다.
  // 그때는 서버가 예비 모델로 한 번 더 불러 답을 받습니다. (isModelUnavailable 의 err.truncated)
  // 추론이 끝날 때까지 오래 기다리는 것보다 잘린 즉시 예비 모델로 넘기는 편이 빠릅니다.
  retryOnTimeout: 1,
  client: OPENROUTER_ENABLED
    ? OpenRouter.createClient({ apiKey: OPENROUTER_API_KEY, model: OPENROUTER_MODEL, baseUrl: OPENROUTER_API_URL, timeoutMs: OPENROUTER_TIMEOUT_MS })
    : null
});

// 기존 이름 유지 (다른 코드·테스트가 이 이름을 씁니다)
function geminiAgent() { return autoStaffAgent('gemini'); }
function geminiEnabledHere() { return autoEnabledHere('gemini'); }
function exaoneEnabledHere() { return autoEnabledHere('exaone'); }
function nvidiaEnabledHere() { return autoEnabledHere('nvidia'); }
function groqEnabledHere() { return autoEnabledHere('groq'); }
function openrouterEnabledHere() { return autoEnabledHere('openrouter'); }
function ensureGeminiAgent() { return ensureAutoAgent('gemini'); }

ensureAllAutoAgents();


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
    hidden: isAgentHidden(agent.id),
    isAuto: !!autoAgentById(agent.id),
    status: isAgentHidden(agent.id)
      ? '숨김'
      : (online ? '연결됨' : (agent.lastSeen ? '오프라인' : '대기 중'))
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

/* ------------------------------ 방·회의 도우미 ------------------------------ */

function builtinRoom(id) {
  const key = String(id || '');
  return BUILTIN_ROOMS.find((r) => r.id === key) || null;
}

function roomRecord(id) {
  const key = String(id || '');
  return (Array.isArray(store.roomList) ? store.roomList : []).find((r) => r.id === key) || null;
}

function isKnownRoom(id) {
  return !!builtinRoom(id) || !!roomRecord(id);
}

// directive 는 1:1 지시실, chat 과 주제별 작업방은 여러 사람이 이야기하는 방입니다.
function roomKind(id) {
  const b = builtinRoom(id);
  if (b) return b.type;
  return roomRecord(id) ? 'topic' : null;
}

function hiddenAgentIds() {
  const list = store.settings && Array.isArray(store.settings.hiddenAgents) ? store.settings.hiddenAgents : [];
  return list.map((x) => String(x));
}

function isAgentHidden(id) {
  return hiddenAgentIds().indexOf(String(id)) >= 0;
}

function setAgentHidden(id, hidden) {
  const key = String(id);
  const list = hiddenAgentIds().filter((x) => x !== key);
  if (hidden) list.push(key);
  store.settings.hiddenAgents = list;
}

// 숨김 설정을 바꾸기 전에, '기본 순서대로 돌던' 대기 중인 방을 기억해 둡니다.
// (직접 고른 순서는 숨김을 바꿔도 건드리지 않으려는 것입니다)
function defaultLikePendingRooms() {
  const ids = store.agents.map((a) => a.id);
  const defaultNow = defaultMeetingOrder(store.agents, hiddenAgentIds());
  const rooms = new Set();
  for (const roomId of allRoomIds()) {
    const mt = store.meetings && store.meetings[roomId];
    if (!mt || mt.active) continue;
    const order = Array.isArray(mt.order) ? mt.order : [];
    if (!order.length || sameIdList(order, defaultNow) || sameIdList(order, ids) || isLegacyDefaultOrder(order, ids)) {
      rooms.add(roomId);
    }
  }
  return rooms;
}

// 숨김을 바꾼 뒤, 기억해 둔 방의 회의 순서를 지금 보이는 직원 기준 기본 순서로 다시 맞춥니다.
function realignPendingMeetingOrders(rooms) {
  const visible = visibleAgents();
  const visibleIds = visible.map((a) => a.id);
  const fallback = defaultMeetingOrder(visible);
  for (const roomId of allRoomIds()) {
    const mt = meetingFor(roomId);
    if (mt.active) continue;
    if (rooms && rooms.has(roomId)) {
      mt.order = fallback.slice();
    } else {
      mt.order = mt.order.filter((id) => visibleIds.indexOf(id) >= 0);
    }
    if (!mt.order.length) mt.order = fallback.slice();
  }
  if (store.meetings && store.meetings.chat) store.meeting = store.meetings.chat;
}

// 화면·멘션·회의 기본 순서에 쓰는 '지금 참여 중인' 직원
function visibleAgents() {
  return store.agents.filter((a) => !isAgentHidden(a.id));
}

function meetingEndsAt(meeting) {
  if (!meeting.startedAt) return null;
  const t = Date.parse(meeting.startedAt);
  if (Number.isNaN(t)) return null;
  return new Date(t + meeting.durationMinutes * 60000).toISOString();
}

// 방마다 독립된 회의 상태를 꺼냅니다. (없으면 만들어 둡니다)
function meetingFor(roomId) {
  const id = String(roomId || 'chat');
  if (!store.meetings || typeof store.meetings !== 'object') store.meetings = {};
  const hidden = hiddenAgentIds();
  let mt = store.meetings[id];
  if (!mt || typeof mt !== 'object') {
    mt = Object.assign(emptyMeeting(), { order: defaultMeetingOrder(store.agents, hidden) });
    store.meetings[id] = mt;
  }
  mt.maxTurns = clampInt(mt.maxTurns, 1, 30, 5);
  mt.turnCount = clampInt(mt.turnCount, 0, 9999, 0);
  mt.durationMinutes = clampInt(mt.durationMinutes, 1, 240, DEFAULT_DURATION_MIN);
  if (!Array.isArray(mt.order)) mt.order = [];
  // 숨긴 직원은 대기 중인 회의 순서에서 빼 둡니다. (차례가 와도 답하지 않아 회의가 멈춥니다)
  if (!mt.active) mt.order = mt.order.filter((aid) => hidden.indexOf(aid) < 0);
  // 지운 직원이 순서에 남아 있으면 정리하고, 그래도 비면 기본 순서로 채웁니다.
  mt.order = mt.order.filter((aid) => store.agents.some((a) => a.id === aid));
  if (mt.order.length === 0) mt.order = defaultMeetingOrder(store.agents, hidden);
  if (mt.active && !mt.nextAgentId) mt.nextAgentId = mt.order[mt.turnCount % mt.order.length] || null;
  if (!mt.active) mt.nextAgentId = null;
  // 기존 외부 봇·스크립트 호환: 최상위 store.meeting 은 chat 방 회의를 가리킵니다.
  if (id === 'chat') store.meeting = mt;
  return mt;
}

function meetingViewFor(roomId) {
  const id = String(roomId || 'chat');
  const mt = meetingFor(id);
  const next = mt.active ? store.agents.find((a) => a.id === mt.nextAgentId) : null;
  return {
    room: id,
    active: !!mt.active,
    maxTurns: mt.maxTurns,
    turnCount: mt.turnCount,
    agenda: mt.agenda || '',
    remainingTurns: Math.max(0, mt.maxTurns - mt.turnCount),
    order: mt.order.slice(),
    orderNames: mt.order.map(agentName),
    nextAgentId: mt.active ? mt.nextAgentId : null,
    nextAgentName: next ? next.name : null,
    startedAt: mt.startedAt,
    endsAt: meetingEndsAt(mt),
    endedAt: mt.endedAt,
    durationMinutes: mt.durationMinutes,
    durationChosen: !!mt.durationChosen,
    elapsedSec: mt.startedAt ? Math.max(0, Math.round((nowMs() - Date.parse(mt.startedAt)) / 1000)) : 0
  };
}

// 기존 이름 유지: 인자 없이 부르면 chat 방 회의를 돌려줍니다.
function meetingView() {
  return meetingViewFor('chat');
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
// 숨긴 직원은 @all 에서도 빠집니다. (다시 켜면 그때부터 다시 불립니다)
function mentionTargets(mentionInfo) {
  if (!mentionInfo) return [];
  const active = visibleAgents().map((a) => a.id);
  if (mentionInfo.all) return active;
  return mentionInfo.ids.filter((id) => active.indexOf(id) >= 0);
}

// 에이전트·화면이 읽을 멘션 규칙 안내입니다. (/api/state 와 /agent-guide 에 함께 살립니다)
function mentionGuide() {
  const first = visibleAgents()[0] || store.agents[0];
  return {
    all: Mentions.ALL_TOKEN,
    allAliases: Mentions.ALL_KEYS.map((k) => '@' + k),
    syntax: '@이름 또는 @id · 모두 부를 때는 @all',
    example: first ? '@' + first.name + ' 이거 확인해 주세요' : '@피클AI 이거 확인해 주세요',
    agents: store.agents.map((a) => ({
      id: a.id, name: a.name, token: '@' + a.name, altToken: '@' + a.id, hidden: isAgentHidden(a.id)
    })),
    rules: [
      '비서실 지시에서 @all 을 붙이면 같은 지시가 에이전트 모두에게 한 명씩 따로 전달됩니다. 각자 자기 몫에만 답장합니다.',
      '@이름 을 붙이면 그 에이전트에게만 전달됩니다. 여러 명을 부르면 각자에게 따로 전달됩니다.',
      '멘션이 없으면 지금처럼 target 으로 고른 에이전트에게 전달됩니다.',
      '받는 쪽은 지금처럼 GET /api/messages?room=directive&agent=<내 id>&unread=1 로 가져가면 됩니다. 메시지의 mentions 에 내 id 가 있으면 나를 부른 것입니다.',
      '회의방(chat)과 주제별 작업방에서는 발언 순서가 우선입니다. @이름 은 누구에게 하는 말인지 알려 주는 표시일 뿐, 차례를 건너뛰지 않습니다.'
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

/* ------------------------------ 회의록 ------------------------------ */
/* 회의를 시작할 때마다 한 칸씩 남기고, 끝날 때 발언을 모아 둡니다.
 * 회의록 탭이 이 기록을 카드로 보여 주기 때문에, 방을 지워도 지난 회의는 남습니다. */

function meetingLogStore() {
  if (!Array.isArray(store.meetingLog)) store.meetingLog = [];
  return store.meetingLog;
}

function roomNameOf(roomId) {
  const rec = roomRecord(roomId);
  return rec ? rec.name : String(roomId || '');
}

function openMeetingLog(roomId, mt) {
  const log = meetingLogStore();
  const entry = {
    id: 'mt_' + Date.now().toString(36) + randomHex(2),
    room: String(roomId),
    roomName: roomNameOf(roomId),
    agenda: mt.agenda || '',
    maxTurns: mt.maxTurns,
    durationMinutes: mt.durationMinutes,
    orderNames: mt.order.map(agentName),
    startedAt: mt.startedAt || nowIso(),
    endedAt: null,
    status: 'active',
    turnCount: 0,
    reason: null,
    minutes: []
  };
  log.push(entry);
  while (log.length > MAX_MEETING_LOG) log.shift();
  return entry;
}

function activeLogOf(roomId) {
  const log = meetingLogStore();
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const e = log[i];
    if (e && e.room === roomId && e.status === 'active') return e;
  }
  return null;
}

function collectMinutes(roomId, fromIso, toIso) {
  const from = Date.parse(fromIso || '');
  const to = Date.parse(toIso || '');
  const items = [];
  for (const m of store.messages) {
    if (m.room !== roomId) continue;
    const t = Date.parse(m.createdAt || '');
    if (Number.isFinite(from) && Number.isFinite(t) && t < from) continue;
    if (Number.isFinite(to) && Number.isFinite(t) && t > to) continue;
    items.push({
      id: m.id,
      senderName: m.senderName || agentName(m.sender) || '직원',
      sender: m.sender,
      isAgent: !!m.isAgent,
      system: !!m.system,
      text: String(m.text || '').slice(0, 1200),
      createdAt: m.createdAt || null
    });
  }
  return items.slice(-MAX_MINUTES_ITEMS);
}

function closeMeetingLog(roomId, mt, reason) {
  const entry = activeLogOf(roomId);
  if (!entry) return null;
  const endedAt = mt.endedAt || nowIso();
  entry.status = 'ended';
  entry.endedAt = endedAt;
  entry.turnCount = mt.turnCount || 0;
  entry.reason = String(reason || '').slice(0, 200) || null;
  entry.minutes = collectMinutes(roomId, entry.startedAt, endedAt);
  return entry;
}

function meetingLogView(entry) {
  return {
    id: entry.id,
    room: entry.room,
    roomName: entry.roomName || roomNameOf(entry.room),
    agenda: entry.agenda || '',
    maxTurns: entry.maxTurns || 0,
    durationMinutes: entry.durationMinutes || DEFAULT_DURATION_MIN,
    orderNames: Array.isArray(entry.orderNames) ? entry.orderNames : [],
    startedAt: entry.startedAt || null,
    endedAt: entry.endedAt || null,
    status: entry.status === 'active' ? 'active' : 'ended',
    turnCount: entry.turnCount || 0,
    reason: entry.reason || null,
    minutes: Array.isArray(entry.minutes) ? entry.minutes : []
  };
}

function meetingLogList(url) {
  const limit = clampInt(url && url.searchParams.get('limit'), 1, MAX_MEETING_LOG, 30);
  const room = String((url && url.searchParams.get('room')) || '');
  const all = meetingLogStore()
    .filter((e) => e && typeof e === 'object' && (!room || e.room === room))
    .map(meetingLogView);
  all.sort((a, b) => Date.parse(b.startedAt || 0) - Date.parse(a.startedAt || 0));
  return { ok: true, meetings: all.slice(0, limit), total: all.length, meetingsRev: meetingsSignature() };
}

function finishMeeting(roomId, reason) {
  const id = String(roomId || 'chat');
  const mt = meetingFor(id);
  resetMeetingFailStreak(id);
  if (!mt.active) return false;
  mt.active = false;
  mt.endedAt = nowIso();
  mt.nextAgentId = null;
  closeMeetingLog(id, mt, reason);
  addMessage({
    room: id, sender: 'system', senderName: '시스템',
    text: reason, isAgent: false, system: true, target: null
  });
  return true;
}

// 에이전트가 방에 한 번 발언한 뒤의 순서 처리 (사람이 보낸 /api/messages 와 AI 직원이 같이 씁니다)
function advanceMeetingTurn(roomId) {
  const id = String(roomId || 'chat');
  const mt = meetingFor(id);
  if (!mt.active) return { meetingEnded: false, nextAgentId: null };
  mt.turnCount += 1;
  if (mt.turnCount >= mt.maxTurns) {
    finishMeeting(id, '최대 ' + mt.maxTurns + '턴을 마쳐 회의가 자동 종료되었습니다.');
    return { meetingEnded: true, nextAgentId: null };
  }
  mt.nextAgentId = mt.order[mt.turnCount % mt.order.length];
  return { meetingEnded: false, nextAgentId: mt.nextAgentId };
}

/* ---------------- 회의 중 자동 직원 응답 실패 → 다음 차례로 넘기기 ---------------- */
/*
 * API 오류·타임아웃·빈 응답으로 한 사람이 말하지 못하면 회의가 그 자리에서 멈춥니다.
 * 그 자리에서 짧게 알리고 다음 차례로 넘기며, 다음 차례도 서버 직원이면 이어서 발언합니다.
 * 다만 모두가 연속으로 실패하면 끝없이 도는 셈이므로, 한 바퀴(order.length)번 연속 실패하면
 * 회의를 자동으로 멈춥니다. 누군가 성공하면 연속 실패 기록은 0으로 돌아갑니다.
 */
const meetingFailStreaks = new Map();   // 방 id -> 연속 실패 횟수

function meetingFailStreak(roomId) {
  return meetingFailStreaks.get(String(roomId || 'chat')) || 0;
}

function resetMeetingFailStreak(roomId) {
  meetingFailStreaks.delete(String(roomId || 'chat'));
}

function skipMeetingTurnAfterFailure(auto, agent, roomId, reason) {
  const id = String(roomId || 'chat');
  const mt = meetingFor(id);
  // 이미 회의가 끝났거나 차례가 넘어갔으면 손대지 않습니다. (늦은 실패는 무시)
  if (!mt.active || !agent || mt.nextAgentId !== agent.id) return false;

  const streak = meetingFailStreak(id) + 1;
  meetingFailStreaks.set(id, streak);
  const label = auto.label || agent.name || 'AI 직원';
  const lap = Math.max(2, mt.order.length);

  if (streak >= lap) {
    resetMeetingFailStreak(id);
    finishMeeting(id, '⚠️ ' + label + '이(가) 연속 ' + streak + '번 응답하지 못해 회의를 자동으로 멈췄습니다.');
    saveStore(store);
    console.warn('[AI 오피스] 연속 ' + streak + '번 응답 실패로 ' + id + ' 방 회의를 자동 중단했습니다.');
    return true;
  }

  const note = addMessage({
    room: id, sender: 'system', senderName: '시스템',
    text: '⚠️ ' + label + '이(가) ' + (reason || '잠시 응답하지 않아') + ' 다음 차례로 넘깁니다.',
    isAgent: false, system: true, target: null
  });
  const turn = advanceMeetingTurn(id);
  saveStore(store);

  // 다음 차례도 서버가 운영하는 직원이면 그 직원이 이어서 발언합니다.
  if (!turn.meetingEnded && turn.nextAgentId) {
    const nextAuto = autoAgentById(turn.nextAgentId);
    if (nextAuto && autoEnabledHere(nextAuto)) {
      enqueueAutoReply(nextAuto, { room: id, mode: 'meeting', triggerId: note.id, text: '' });
    }
  }
  return true;
}

function normalize() {
  let changed = false;
  for (const roomId of allRoomIds()) {
    const mt = meetingFor(roomId);
    if (mt.active) {
      const ends = meetingEndsAt(mt);
      if (ends && Date.parse(ends) <= nowMs()) {
        finishMeeting(roomId, '회의 시간(' + mt.durationMinutes + '분)이 되어 회의가 자동 종료되었습니다.');
        changed = true;
      }
    }
    // 삭제된 에이전트가 회의 순서에 남아 있으면 정리
    const before = mt.order.length;
    mt.order = mt.order.filter((id) => store.agents.some((a) => a.id === id));
    if (mt.order.length !== before) {
      if (mt.active && mt.nextAgentId && mt.order.indexOf(mt.nextAgentId) < 0) {
        mt.nextAgentId = mt.order[mt.turnCount % Math.max(1, mt.order.length)] || null;
      }
      changed = true;
    }
  }
  if (changed) saveStore(store);
}

function roomSummary(room) {
  const list = store.messages.filter((m) => m.room === room);
  const last = list.length ? list[list.length - 1] : null;
  return {
    count: list.length,
    lastId: last ? last.id : 0,
    lastAt: last ? last.createdAt : null,
    lastTime: last ? timeLabel(last.createdAt) : null
  };
}

// 방 하나의 메시지 서명 (개수-마지막id-id합계). 추가·삭제 모두 값이 바뀝니다.
function messageRevOf(stats) {
  return stats.count + '-' + stats.lastId + '-' + stats.sum;
}

function roomMessageRev(room) {
  return messageRevOf(messageSignatures().get(String(room)) || { count: 0, lastId: 0, sum: 0 });
}

/* ------------------------------ 업무 분담판 ------------------------------ */

// 방 하나의 진행 상태와 직원별 담당·현재 상태를 한눈에 보이게 만듭니다.
function boardView(roomId) {
  const id = String(roomId);
  const mt = meetingFor(id);
  const at = nowMs();
  const directiveRoom = roomKind(id) === 'directive';
  const members = [];
  let waiting = 0;
  let busy = 0;

  for (const agent of store.agents) {
    const hidden = isAgentHidden(agent.id);
    const asg = assignmentFor(id, agent.id) || {};
    const auto = autoAgentById(agent.id);
    const running = !!(auto && (auto.state.busy || auto.state.queue.some((item) => item.room === id)));
    let status = 'idle';
    let statusLabel = '대기';
    let pending = 0;

    if (hidden) {
      status = 'hidden';
      statusLabel = '숨김';
    } else if (mt.active && mt.nextAgentId === agent.id) {
      status = 'turn';
      statusLabel = '차례';
    } else if (running) {
      status = 'working';
      statusLabel = '답변 중';
      busy += 1;
    } else if (directiveRoom) {
      pending = pendingDirectives(agent.id).length;
      if (pending) {
        status = 'waiting';
        statusLabel = '지시 ' + pending + '건';
        waiting += pending;
      }
    }
    if (status === 'idle' && isOnline(agent, at)) statusLabel = '준비됨';

    members.push({
      id: agent.id,
      name: agent.name,
      emoji: agent.emoji || '🤖',
      color: agent.color,
      role: asg.role || agent.subtitle || agent.role,
      assignedRole: asg.role || '',
      note: asg.note || '',
      status,
      statusLabel,
      online: isOnline(agent, at),
      hidden,
      pending,
      isAuto: !!auto && auto.enabled
    });
  }

  let phase = 'idle';
  let phaseLabel = '대기';
  let summary = '';
  if (mt.active) {
    phase = 'meeting';
    phaseLabel = '회의 중';
    summary = '회의 중 · 다음 ' + (mt.nextAgentId ? agentName(mt.nextAgentId) : '대기')
      + ' (' + mt.turnCount + '/' + mt.maxTurns + '턴)';
  } else if (busy) {
    phase = 'working';
    phaseLabel = '협업 중';
    summary = '협업 중 · 답변 준비 ' + busy + '명';
  } else if (waiting) {
    phase = 'working';
    phaseLabel = '협업 중';
    summary = '협업 중 · 확인할 지시 ' + waiting + '건';
  } else {
    const ready = members.filter((m) => !m.hidden).length;
    summary = '대기 · ' + ready + '명 준비됨';
  }

  return {
    room: id,
    phase,
    phaseLabel,
    summary,
    active: !!(busy || waiting || mt.active),
    nextAgentId: mt.active ? mt.nextAgentId : null,
    nextAgentName: mt.active ? agentName(mt.nextAgentId) : null,
    turnCount: mt.turnCount,
    maxTurns: mt.maxTurns,
    members: members.filter((m) => !m.hidden)
  };
}

function assignmentList(roomId) {
  const rec = roomRecord(roomId);
  return store.agents.map((a) => {
    const item = rec && rec.assignments ? rec.assignments[a.id] : null;
    return {
      id: a.id,
      name: a.name,
      emoji: a.emoji || '🤖',
      role: (item && item.role) || '',
      note: (item && item.note) || '',
      hidden: isAgentHidden(a.id)
    };
  });
}

function roomView(rec, at) {
  const stats = roomSummary(rec.id);
  return {
    id: rec.id,
    name: rec.name,
    emoji: rec.emoji,
    type: rec.type || 'topic',
    builtin: !!rec.builtin,
    deletable: !rec.builtin,
    createdAt: rec.createdAt || null,
    count: stats.count,
    lastId: stats.lastId,
    lastAt: stats.lastAt,
    lastTime: stats.lastTime,
    href: '?room=' + encodeURIComponent(rec.id),
    meeting: meetingViewFor(rec.id),
    board: boardView(rec.id),
    assignments: assignmentList(rec.id)
  };
}

function autoKeyEnvName(autoOrId) {
  const id = typeof autoOrId === 'string' ? autoOrId : (autoOrId && autoOrId.id);
  const map = {
    gemini: 'GEMINI_API_KEY',
    exaone: 'EXAONE_API_KEY',
    nvidia: 'NVIDIA_API_KEY',
    groq: 'GROQ_API_KEY',
    openrouter: 'OPENROUTER_API_KEY'
  };
  return map[String(id)] || '';
}

function autoStatus(autoOrId) {
  const auto = typeof autoOrId === 'string' ? autoAgentById(autoOrId) : autoOrId;
  if (!auto) {
    return { enabled: false, model: null, configuredModel: null, agentId: null, keyConfigured: false, hidden: false };
  }
  return {
    enabled: autoEnabledHere(auto),
    model: auto.activeModel,
    configuredModel: auto.configuredModel,
    timeoutMs: auto.timeoutMs,
    agentId: auto.id,
    keyConfigured: auto.enabled,
    hidden: isAgentHidden(auto.id),
    // 마지막 성공/실패 (실패 이유를 화면·상태에서 바로 알 수 있게)
    lastSuccessAt: auto.lastSuccessAt || null,
    lastErrorAt: auto.lastErrorAt || null,
    lastError: auto.lastError || null,
    lastErrorStatus: auto.lastErrorStatus === null || auto.lastErrorStatus === undefined ? null : Number(auto.lastErrorStatus)
  };
}

function publicState() {
  normalize();
  const at = nowMs();
  const roomList = (Array.isArray(store.roomList) ? store.roomList : []).map((r) => roomView(r, at));
  const roomsMap = {};
  const messagesByRoom = {};
  const meetingsByRoom = {};
  const counts = {};
  for (const r of store.roomList) {
    const stats = roomSummary(r.id);
    roomsMap[r.id] = stats;
    messagesByRoom[r.id] = stats;
    meetingsByRoom[r.id] = meetingViewFor(r.id);
    counts[r.id] = stats.count;
  }
  return {
    ok: true,
    now: nowIso(),
    office: officeView(),
    agents: store.agents.map((a) => agentView(a, at)),
    // 예전 이름: chat 방 회의 (기존 외부 봇·check.sh 호환)
    meeting: meetingsByRoom.chat,
    meetings: meetingsByRoom,
    meetingsByRoom,
    messagesByRoom,
    mentions: mentionGuide(),
    counts,
    // 예전 이름: 방별 { count, lastId } 오브젝트 맵 (rooms.directive.lastId)
    rooms: roomsMap,
    roomList,
    maxRooms: MAX_ROOMS,
    // 화면 폴링용 서명: /api/pulse 응답과 같은 값이라, 화면이 불필요한 재조회를 건너뛸 수 있습니다.
    stateRev: stateSignature(),
    meetingsRev: meetingsSignature()
  };
}

/* -------------------------- 경량 폴링 (pulse) -------------------------- */
/*
 * 화면이 2초마다 /api/messages(약 250KB)를 통째로 받아 대역폭을 다 쓰던 것을 줄이기 위한
 * "바뀌었나?" 확인용 초경량 응답(200바이트 안팎)입니다. 실제 내용은 바뀔 때만 받습니다.
 *   msgRev      — 그 방의 메시지가 추가·삭제되면 바뀝니다. (개수·마지막 id·id 합계)
 *   stateRev    — 직원 명단·설정·방 목록·회의 진행이 바뀌면 바뀝니다.
 *   meetingsRev — 회의록 목록이 바뀌면 바뀝니다.
 */

function messageSignatures() {
  const per = new Map();
  for (const m of store.messages) {
    let s = per.get(m.room);
    if (!s) {
      s = { count: 0, lastId: 0, sum: 0 };
      per.set(m.room, s);
    }
    s.count += 1;
    if (m.id > s.lastId) s.lastId = m.id;
    s.sum += m.id;
  }
  return per;
}

function shortHash(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 10);
}

function stateSignature() {
  const parts = [];
  const at = nowMs();
  parts.push(JSON.stringify(officeSettings()));
  for (const a of store.agents) {
    // 마지막 확인 시각은 분 단위로만 반영해, 심박이 올 때마다 화면을 다시 받지 않게 합니다.
    // online 여부도 넣어, 심박이 끊겨 접속 표시가 바뀔 때는 화면이 새로 받습니다.
    const bucket = a.lastSeen ? Math.floor(Date.parse(a.lastSeen) / 60000) : 0;
    parts.push([a.id, a.name, a.role, a.emoji, a.heartbeatSec, bucket, isOnline(a, at) ? 1 : 0, isAgentHidden(a.id) ? 1 : 0].join('~'));
  }
  for (const r of store.roomList || []) {
    parts.push([r.id, r.name, r.emoji, r.type || '', JSON.stringify(r.assignments || {})].join('~'));
  }
  for (const id of Object.keys(store.meetings || {})) {
    const mt = store.meetings[id] || {};
    parts.push([id, mt.active ? 1 : 0, mt.turnCount || 0, mt.maxTurns || 0,
      mt.nextAgentId || '', mt.startedAt || '', mt.endedAt || '', mt.agenda || ''].join('~'));
  }
  return shortHash(parts.join('|'));
}

function meetingsSignature() {
  const log = Array.isArray(store.meetingLog) ? store.meetingLog : [];
  if (!log.length) return '0';
  return shortHash(log.slice(-12).map((e) => [
    e.id, e.roomId || e.room || '', e.status || '', e.endedAt || e.startedAt || '',
    (e.turns || e.speeches || []).length
  ].join('~')).join('|'));
}

function getPulse(req, res, url) {
  normalize();
  const room = String(url.searchParams.get('room') || 'chat');
  if (!isKnownRoom(room)) {
    return fail(res, 400, 'UNKNOWN_ROOM', 'room 은 directive, chat 또는 만든 작업방 id 이어야 합니다.', {
      rooms: (store.roomList || []).map((r) => r.id)
    });
  }
  const stats = messageSignatures().get(room) || { count: 0, lastId: 0, sum: 0 };
  const mt = meetingViewFor(room);
  const payload = JSON.stringify({
    ok: true,
    room,
    msgRev: messageRevOf(stats),
    count: stats.count,
    lastId: stats.lastId,
    stateRev: stateSignature(),
    meetingsRev: meetingsSignature(),
    meeting: {
      active: !!mt.active,
      turn: mt.turnCount,
      maxTurns: mt.maxTurns,
      next: mt.nextAgentId || null
    }
  });
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'Vary': 'Accept-Encoding'
  });
  if (req.method === 'HEAD') return res.end();
  res.end(payload);
}

/* ------------------------------- HTTP 도우미 ------------------------------- */

// 이 크기보다 큰 응답만 gzip 으로 압축합니다. (작은 응답은 압축 이득이 없습니다)
const GZIP_MIN_BYTES = 1024;

// Accept-Encoding 을 살펴 gzip 으로 보내도 되는지 판단합니다.
//  - gzip;q=0 처럼 명시적으로 거부하면 압축하지 않습니다.
//  - 'identity' 만 있는 요청(감시 스크립트 등)은 그대로 비압축으로 응답합니다.
function acceptsGzip(req) {
  const header = String((req.headers && req.headers['accept-encoding']) || '');
  if (!header) return false;
  let star = false;
  for (const part of header.split(',')) {
    const bits = part.trim().split(';');
    const name = String(bits[0] || '').trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (const param of bits.slice(1)) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param);
      if (m) q = Number(m[1]);
    }
    if (name === 'gzip' || name === 'x-gzip') {
      if (q > 0) return true;
      return false;
    }
    if (name === '*') star = q > 0;
  }
  return star;
}

// 모든 응답은 이 한 곳을 지나갑니다. (헤더·길이·압축을 한 번에 맞춥니다)
// 함수 이름 첫 인자(req)를 생략해도 res.req 로 원래 요청을 찾아 압축 여부를 정합니다.
function sendBody(req, res, status, rawBody, contentType, extraHeaders) {
  const request = (req && req.headers) ? req : (res && res.req) || {};
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const headers = Object.assign({ 'Cache-Control': 'no-store' }, extraHeaders || {});
  headers['Content-Type'] = contentType;
  headers['Vary'] = headers['Vary'] || 'Accept-Encoding';

  let out = body;
  if (body.length >= GZIP_MIN_BYTES && acceptsGzip(request)) {
    // 압축은 CPU 를 조금 쓰지만, 무료 플랜의 월 5GB 대역폭을 크게 아낍니다.
    out = zlib.gzipSync(body, { level: zlib.constants.Z_DEFAULT_COMPRESSION });
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = out.length;
  res.writeHead(status, headers);
  if (request.method === 'HEAD') return res.end();
  res.end(out);
}

function sendJson(res, status, data, req) {
  const body = JSON.stringify(data, null, 2);
  sendBody(req || {}, res, status, body, 'application/json; charset=utf-8');
}

function sendHtml(res, status, html, req) {
  sendBody(req || {}, res, status, html, 'text/html; charset=utf-8');
}

function sendText(res, status, text, req) {
  sendBody(req || {}, res, status, text, 'text/plain; charset=utf-8');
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

  // 화면 폴링용 초경량 변경 감지 (실제 내용은 바뀔 때만 따로 받습니다)
  if (pathname === '/api/pulse' && (method === 'GET' || method === 'HEAD')) {
    return getPulse(req, res, url);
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
    if (!isKnownRoom(room)) {
      return fail(res, 400, 'UNKNOWN_ROOM', 'room 은 directive, chat 또는 만든 작업방 id 이어야 합니다.');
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

  // 회의록: 진행·종료된 회의 기록(안건·바퀴·참석자·발언)을 모아 봅니다.
  if (pathname === '/api/meetings' && (method === 'GET' || method === 'HEAD')) {
    normalize();
    return sendJson(res, 200, meetingLogList(url));
  }

  /* ---- 주제별 작업방 (멀티 룸) ---- */

  if (pathname === '/api/rooms' && method === 'GET') {
    normalize();
    const at = nowMs();
    return sendJson(res, 200, {
      ok: true,
      rooms: (store.roomList || []).map((r) => roomView(r, at)),
      maxRooms: MAX_ROOMS
    });
  }

  if (pathname === '/api/rooms' && method === 'POST') {
    return postRoom(req, res);
  }

  const roomMatch = /^\/api\/rooms\/([^/]+)(\/assignments)?$/.exec(pathname);
  if (roomMatch) {
    const roomId = roomMatch[1];
    const isAssignments = !!roomMatch[2];
    if (isAssignments) {
      if (method !== 'PATCH' && method !== 'PUT') return fail(res, 405, 'METHOD_NOT_ALLOWED', 'PATCH 만 사용할 수 있습니다.');
      return patchAssignments(req, res, roomId);
    }
    if (method === 'GET') {
      const rec = roomRecord(roomId);
      if (!rec) return fail(res, 404, 'UNKNOWN_ROOM', '해당 id의 방이 없습니다.');
      return sendJson(res, 200, { ok: true, room: roomView(rec, nowMs()) });
    }
    if (method === 'PATCH' || method === 'PUT') {
      return patchRoom(req, res, roomId);
    }
    if (method === 'DELETE') {
      return deleteRoom(res, roomId);
    }
    return fail(res, 405, 'METHOD_NOT_ALLOWED', 'GET, PATCH, DELETE 만 사용할 수 있습니다.');
  }

  /* ---- 설정 (사용자 호칭 등) ---- */

  if (pathname === '/api/settings') {
    if (method === 'GET' || method === 'HEAD') {
      return sendJson(res, 200, { ok: true, settings: officeSettings(), office: officeView() });
    }
    if (method === 'PUT' || method === 'PATCH' || method === 'POST') {
      return putSettings(req, res);
    }
    return fail(res, 405, 'METHOD_NOT_ALLOWED', 'GET, PUT 만 사용할 수 있습니다.');
  }

  /* ---- AI 원팀 (팀장 자동 배분) ---- */

  if (pathname === '/api/team-run' && (method === 'GET' || method === 'HEAD')) {
    return getTeamRun(req, res, url);
  }

  if (pathname === '/api/team-run' && method === 'POST') {
    return postTeamRun(req, res);
  }

  /* ---- 대화 백업 / 복구 ---- */

  if (pathname === '/api/backup' && (method === 'GET' || method === 'HEAD')) {
    return getBackup(req, res);
  }

  if ((pathname === '/api/backup/restore' || pathname === '/api/restore') && method === 'POST') {
    return postRestore(req, res);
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
  if (!isKnownRoom(room)) {
    return fail(res, 400, 'UNKNOWN_ROOM', 'room 은 directive, chat 또는 만든 작업방 id 이어야 합니다. 예: /api/messages?room=directive', {
      rooms: (store.roomList || []).map((r) => r.id)
    });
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
    msgRev: roomMessageRev(room),
    hasMore: roomLast > lastId,
    messages: filtered.map(messageView),
    meeting: meetingViewFor(room),
    now: nowIso()
  });
}

async function postMessage(req, res) {
  normalize();
  const body = await readJsonBody(req);
  const room = String(body.room || 'directive');
  if (!isKnownRoom(room)) {
    return fail(res, 400, 'UNKNOWN_ROOM', 'room 은 directive, chat 또는 만든 작업방 id 이어야 합니다.', {
      rooms: (store.roomList || []).map((r) => r.id)
    });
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

    if (roomKind(room) === 'directive') {
      target = 'user';
    } else {
      target = null;
      const mt = meetingFor(room);
      if (mt.active && mt.nextAgentId !== agent.id) {
        const expected = store.agents.find((a) => a.id === mt.nextAgentId);
        return fail(res, 409, 'OUT_OF_TURN',
          '지금은 ' + (expected ? expected.name : '다른 에이전트') + ' 차례입니다. 회의 순서를 확인하세요.', {
            expectedAgentId: mt.nextAgentId,
            expectedAgentName: expected ? expected.name : null,
            meeting: meetingViewFor(room)
          });
      }
    }
  } else {
    senderId = 'user';
    senderName = '나';
    if (roomKind(room) === 'directive') {
      // @all 이나 @이름 이 있으면 그 에이전트들에게 전달합니다. (멘션이 없으면 기존처럼 target)
      targets = mentionTargets(mentionInfo);
      if (!targets.length) {
        const agent = findAgent(body.target) || (visibleAgents().length === 1 ? visibleAgents()[0] : null);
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
  if (isAgent && roomKind(room) !== 'directive') {
    const mt = meetingFor(room);
    if (mt.active) {
      // 사람이든 AI든 누군가 발언을 채웠으면 '연속 실패' 기록은 지웁니다.
      resetMeetingFailStreak(room);
      const turn = advanceMeetingTurn(room);
      meetingEnded = turn.meetingEnded;
      nextAgentId = turn.nextAgentId;
    }
  }

  saveStore(store);

  // 서버가 운영하는 AI 직원의 자동 응답 (사용자가 부른 경우 / 다른 에이전트 발언에 회의 차례인 경우)
  if (!isAgent) triggerAutoFromUser(room, created, text);
  else if (roomKind(room) !== 'directive') triggerAutoFromAgent(room, senderId, msg.id);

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
    meeting: meetingViewFor(room),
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
  const meetings = {};
  for (const roomId of allRoomIds()) meetings[roomId] = meetingViewFor(roomId);
  return sendJson(res, 200, {
    ok: true,
    agent: agentView(agent, nowMs()),
    now: nowIso(),
    serverTime: timeLabel(nowIso()),
    pendingDirectives: pendingDirectives(agent.id).length,
    meeting: meetings.chat || meetingView(),
    meetings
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
  // 숨기기/다시 보이기 (목록·멘션·@all 에서 빼고 싶을 때)
  if (body.hidden !== undefined) {
    const hide = body.hidden === true || body.hidden === 'true' || body.hidden === 1;
    if (hide !== isAgentHidden(agent.id)) {
      // 기본 순서대로 돌던 방은 숨김에 맞춰 새 기본 순서로 다시 맞춥니다.
      const defaultRooms = defaultLikePendingRooms();
      setAgentHidden(agent.id, hide);
      realignPendingMeetingOrders(defaultRooms);
    }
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
  for (const roomId of allRoomIds()) meetingFor(roomId).order.push(agent.id);
  saveStore(store);
  return sendJson(res, 200, { ok: true, agent: agentView(agent, nowMs()) });
}

function deleteAgent(req, res, url) {
  const agent = findAgent(url.searchParams.get('id'));
  if (!agent) return fail(res, 404, 'UNKNOWN_AGENT', '삭제할 에이전트를 찾을 수 없습니다.');
  if (store.agents.length <= 1) return fail(res, 400, 'LAST_AGENT', '에이전트는 최소 1명이 필요합니다.');

  store.agents = store.agents.filter((a) => a.id !== agent.id);
  store.settings.hiddenAgents = hiddenAgentIds().filter((id) => id !== agent.id);
  for (const roomId of allRoomIds()) {
    const mt = meetingFor(roomId);
    mt.order = mt.order.filter((id) => id !== agent.id);
    if (mt.order.length === 0) mt.order = defaultMeetingOrder(store.agents);
    if (mt.active && mt.nextAgentId === agent.id) {
      mt.nextAgentId = mt.order[mt.turnCount % mt.order.length] || null;
    }
    // 방마다 남은 담당 메모도 정리
    const rec = roomRecord(roomId);
    if (rec && rec.assignments && rec.assignments[agent.id]) delete rec.assignments[agent.id];
  }
  saveStore(store);
  return sendJson(res, 200, { ok: true, deleted: agent.id });
}

async function postMeeting(req, res) {
  normalize();
  const body = await readJsonBody(req);
  const action = String(body.action || 'start');
  const room = String(body.room || 'chat');
  if (!isKnownRoom(room)) {
    return fail(res, 400, 'UNKNOWN_ROOM', '회의를 열 방(room)이 없습니다.', {
      rooms: (store.roomList || []).map((r) => r.id)
    });
  }
  const mt = meetingFor(room);

  if (action === 'start') {
    if (mt.active) {
      return fail(res, 409, 'MEETING_ALREADY_ACTIVE', '이미 회의가 진행 중입니다.', { meeting: meetingViewFor(room) });
    }
    const maxTurns = clampInt(body.maxTurns, 1, 30, mt.maxTurns || 5);
    const durationMinutes = clampInt(body.durationMinutes, 1, 240, DEFAULT_DURATION_MIN);
    const durationChosen = body.durationMinutes !== undefined && body.durationMinutes !== null && body.durationMinutes !== '';
    let order = Array.isArray(body.order) ? body.order.map((x) => findAgent(x)).filter(Boolean).map((a) => a.id) : null;
    // order 를 비우면 기본 발언 순서(제미나이 → 그록 → 피클AI → 엔비디아 → 엑사원 → 오픈라우터)로 회의합니다.
    // 메타 뮤즈는 기본 순서에서 빠져 있고, 숨긴 직원은 회의 차례가 오지 않습니다.
    order = order && order.length >= 2 ? order : defaultMeetingOrder(visibleAgents());
    order = Array.from(new Set(order));
    // 숨긴 직원은 차례가 와도 답하지 않아 회의가 멈추므로, 직접 넣어도 빼고 시작합니다.
    order = order.filter((id) => !isAgentHidden(id));
    if (order.length < 2) {
      return fail(res, 400, 'NOT_ENOUGH_AGENTS', '회의에는 에이전트가 2명 이상 필요합니다.');
    }
    mt.active = true;
    mt.maxTurns = maxTurns;
    mt.turnCount = 0;
    mt.order = order;
    mt.nextAgentId = order[0];
    mt.startedAt = nowIso();
    mt.endedAt = null;
    mt.durationMinutes = durationMinutes;
    mt.durationChosen = durationChosen;
    mt.agenda = cleanAgenda(body.agenda);
    openMeetingLog(room, mt);
    resetMeetingFailStreak(room);
    const startMsg = addMessage({
      room, sender: 'system', senderName: '시스템',
      text: '회의를 시작합니다.' + (mt.agenda ? ' 안건: ' + mt.agenda + ' ·' : '')
        + ' 최대 ' + maxTurns + '회 발언 (' + Math.max(1, Math.round(maxTurns / Math.max(1, order.length))) + '바퀴) · 순서 '
        + order.map(agentName).join(' → ') + ' · ' + durationMinutes + '분 후 자동 종료',
      isAgent: false, system: true, target: null
    });
    saveStore(store);
    // 첫 차례가 서버가 운영하는 직원이면, 사용자가 @all 로 부르지 않아도 바로 첫 발언을 시작합니다.
    // (이게 없으면 첫 차례 직원이 불릴 때까지 회의가 가만히 서 있습니다)
    const firstAuto = autoAgentById(mt.nextAgentId);
    if (firstAuto && autoEnabledHere(firstAuto)) {
      enqueueAutoReply(firstAuto, { room, mode: 'meeting', triggerId: startMsg.id, text: '' });
    }
    return sendJson(res, 200, { ok: true, room, meeting: meetingViewFor(room) });
  }

  if (action === 'stop') {
    if (!mt.active) {
      return sendJson(res, 200, { ok: true, room, meeting: meetingViewFor(room) });
    }
    finishMeeting(room, '사용자가 회의를 종료했습니다.');
    saveStore(store);
    return sendJson(res, 200, { ok: true, room, meeting: meetingViewFor(room) });
  }

  if (action === 'reset') {
    if (mt.active) closeMeetingLog(room, mt, '회의를 처음 상태로 되돌렸습니다.');
    mt.active = false;
    mt.turnCount = 0;
    mt.nextAgentId = null;
    mt.startedAt = null;
    mt.endedAt = null;
    saveStore(store);
    return sendJson(res, 200, { ok: true, room, meeting: meetingViewFor(room) });
  }

  return fail(res, 400, 'UNKNOWN_ACTION', 'action 은 start, stop, reset 중 하나여야 합니다.');
}

/* ------------------------------ 주제별 작업방 ------------------------------ */

function newRoomId() {
  let id = 'r_' + randomHex(4);
  let guard = 0;
  while (isKnownRoom(id) && guard < 50) {
    id = 'r_' + randomHex(4);
    guard += 1;
  }
  return id;
}

async function postRoom(req, res) {
  normalize();
  const body = await readJsonBody(req);
  const topicCount = (store.roomList || []).filter((r) => !r.builtin).length;
  if (topicCount >= MAX_ROOMS) {
    return fail(res, 400, 'ROOM_LIMIT', '작업방은 최대 ' + MAX_ROOMS + '개까지 만들 수 있습니다.');
  }
  if (body.name !== undefined && !String(body.name).trim()) {
    return fail(res, 400, 'INVALID_NAME', '방 이름을 입력해 주세요.');
  }
  const id = newRoomId();
  const rec = {
    id,
    name: cleanRoomName(body.name, '새 작업방'),
    emoji: cleanEmoji(body.emoji, '🗂'),
    type: 'topic',
    builtin: false,
    createdAt: nowIso(),
    assignments: {}
  };
  store.roomList.push(rec);
  store.meetings[id] = normalizeMeeting({ order: defaultMeetingOrder(visibleAgents()) }, store.agents);
  saveStore(store);
  console.log('[AI 오피스] 새 작업방: ' + rec.name + ' (' + id + ')');
  return sendJson(res, 200, { ok: true, room: roomView(rec, nowMs()), maxRooms: MAX_ROOMS });
}

async function patchRoom(req, res, roomId) {
  const rec = roomRecord(String(roomId));
  if (!rec) return fail(res, 404, 'UNKNOWN_ROOM', '해당 id의 방이 없습니다.');
  if (rec.builtin) return fail(res, 403, 'ROOM_LOCKED', '기본 방(비서실 지시·에이전트 채팅방)은 이름을 바꿀 수 없습니다.');
  const body = await readJsonBody(req);
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return fail(res, 400, 'INVALID_NAME', '방 이름을 입력해 주세요.');
    rec.name = cleanRoomName(name, rec.name);
  }
  if (body.emoji !== undefined) rec.emoji = cleanEmoji(body.emoji, rec.emoji);
  saveStore(store);
  return sendJson(res, 200, { ok: true, room: roomView(rec, nowMs()) });
}

function deleteRoom(res, roomId) {
  const key = String(roomId);
  const b = builtinRoom(key);
  if (b) return fail(res, 400, 'ROOM_LOCKED', '기본 방(' + b.name + ')은 지울 수 없습니다.');
  const rec = roomRecord(key);
  if (!rec) return fail(res, 404, 'UNKNOWN_ROOM', '해당 id의 방이 없습니다.');
  const before = store.messages.length;
  store.messages = store.messages.filter((m) => m.room !== key);
  delete store.meetings[key];
  store.roomList = store.roomList.filter((r) => r.id !== key);
  saveStore(store);
  console.log('[AI 오피스] 작업방을 지웠습니다: ' + rec.name + ' (' + key + ')');
  return sendJson(res, 200, {
    ok: true,
    deleted: key,
    name: rec.name,
    removedMessages: before - store.messages.length,
    rooms: (store.roomList || []).map((r) => r.id)
  });
}

async function patchAssignments(req, res, roomId) {
  const rec = roomRecord(String(roomId));
  if (!rec) return fail(res, 404, 'UNKNOWN_ROOM', '해당 id의 방이 없습니다.');
  const body = await readJsonBody(req);
  if (!rec.assignments || typeof rec.assignments !== 'object') rec.assignments = {};

  const applyOne = (agentKey, role, note) => {
    const agent = findAgent(agentKey);
    if (!agent) return { ok: false };
    const prev = rec.assignments[agent.id] || {};
    const nextRole = role === undefined
      ? String(prev.role || '')
      : String(role).trim().slice(0, MAX_ASSIGN_ROLE);
    const nextNote = note === undefined
      ? String(prev.note || '')
      : String(note).trim().slice(0, MAX_ASSIGN_NOTE);
    if (!nextRole && !nextNote) delete rec.assignments[agent.id];
    else rec.assignments[agent.id] = { role: nextRole, note: nextNote };
    return { ok: true, id: agent.id };
  };

  let items = null;
  if (Array.isArray(body.assignments)) items = body.assignments;
  else if (body.assignments && typeof body.assignments === 'object') {
    items = Object.keys(body.assignments).map((k) => Object.assign({ id: k }, body.assignments[k] || {}));
  }

  if (items) {
    for (const item of items) {
      if (!item) continue;
      const result = applyOne(item.id || item.agentId || item.agent, item.role, item.note);
      if (!result.ok) {
        return fail(res, 400, 'UNKNOWN_AGENT', '없는 직원 id 입니다: ' + String(item.id || item.agentId || item.agent || ''), {
          agents: store.agents.map((a) => ({ id: a.id, name: a.name }))
        });
      }
    }
  } else {
    const result = applyOne(body.id || body.agentId || body.agent, body.role, body.note);
    if (!result.ok) {
      return fail(res, 400, 'UNKNOWN_AGENT', 'id 에 직원 id 를 넣어 주세요.', {
        agents: store.agents.map((a) => ({ id: a.id, name: a.name }))
      });
    }
  }

  saveStore(store);
  return sendJson(res, 200, {
    ok: true,
    room: roomView(rec, nowMs()),
    assignments: assignmentList(rec.id)
  });
}

/* --------------------------------- 설정 --------------------------------- */

function officeSettings() {
  return {
    title: store.settings.title || 'AI 오피스',
    pollSeconds: store.settings.pollSeconds,
    userNickname: userNickname(),
    hiddenAgents: hiddenAgentIds()
  };
}

function officeView() {
  return {
    title: store.settings.title || 'AI 오피스',
    pollSeconds: store.settings.pollSeconds,
    timeZone: OFFICE_TZ,
    demo: DEMO,
    keyRequired: !!OFFICE_KEY,
    userNickname: userNickname(),
    settings: officeSettings(),
    gemini: autoStatus('gemini'),
    exaone: autoStatus('exaone'),
    nvidia: autoStatus('nvidia'),
    groq: autoStatus('groq'),
    openrouter: autoStatus('openrouter'),
    autoAgents: autoAgents.map((auto) => ({
      id: auto.id,
      name: auto.label,
      enabled: autoEnabledHere(auto),
      model: auto.activeModel,
      keyConfigured: auto.enabled,
      hidden: isAgentHidden(auto.id)
    }))
  };
}

async function putSettings(req, res) {
  const body = await readJsonBody(req);
  if (body.userNickname !== undefined) {
    const raw = String(body.userNickname).trim();
    if (Array.from(raw).length > MAX_NICKNAME) {
      return fail(res, 400, 'INVALID_NICKNAME', '호칭은 ' + MAX_NICKNAME + '자까지 입력할 수 있습니다.');
    }
    store.settings.userNickname = cleanNickname(raw);
  }
  if (body.title !== undefined) {
    const title = String(body.title).trim().slice(0, 40);
    if (title) store.settings.title = title;
  }
  if (body.pollSeconds !== undefined) {
    store.settings.pollSeconds = clampInt(body.pollSeconds, 5, 600, store.settings.pollSeconds);
  }
  if (Array.isArray(body.hiddenAgents)) {
    const next = Array.from(new Set(body.hiddenAgents
      .map((id) => String(id))
      .filter((id) => store.agents.some((a) => a.id === id))));
    // 기본 순서대로 돌던 방은 숨김에 맞춰 새 기본 순서로 다시 맞춥니다.
    const defaultRooms = defaultLikePendingRooms();
    store.settings.hiddenAgents = next;
    realignPendingMeetingOrders(defaultRooms);
  }
  saveStore(store);
  return sendJson(res, 200, { ok: true, settings: officeSettings(), office: officeView() });
}

/* ------------------------------ 백업 / 복구 ------------------------------ */

function backupFileName() {
  let stamp;
  try {
    stamp = new Intl.DateTimeFormat('en-CA', {
      timeZone: OFFICE_TZ, year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date()).replace(/-/g, '');
  } catch (_) {
    stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  }
  return 'ai-office-backup-' + stamp + '.json';
}

function backupPayload() {
  normalize();
  return {
    ok: true,
    app: 'ai-office',
    kind: 'ai-office-backup',
    version: 2,
    exportedAt: nowIso(),
    office: officeSettings(),
    store: {
      version: store.version,
      createdAt: store.createdAt,
      settings: store.settings,
      agents: store.agents,
      roomList: store.roomList,
      meetings: store.meetings,
      meetingLog: store.meetingLog || [],
      messages: store.messages,
      seq: store.seq
    }
  };
}

function getBackup(req, res) {
  const payload = backupPayload();
  const body = JSON.stringify(payload, null, 2);
  sendBody(req, res, 200, body, 'application/json; charset=utf-8', {
    'Content-Disposition': contentDisposition('attachment', backupFileName())
  });
}

async function postRestore(req, res) {
  const body = await readJsonBody(req, MAX_BACKUP_BODY);
  const raw = body.store || body.data || body.backup || body;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail(res, 400, 'INVALID_BACKUP', '백업 파일(JSON)을 보내 주세요.');
  }
  if (!Array.isArray(raw.messages) || !Array.isArray(raw.agents)) {
    return fail(res, 400, 'INVALID_BACKUP', '백업 파일에 messages 와 agents 가 있어야 합니다.');
  }
  const candidate = {
    version: 2,
    createdAt: raw.createdAt || nowIso(),
    settings: raw.settings || body.office || {},
    agents: raw.agents,
    messages: raw.messages,
    roomList: raw.roomList || raw.rooms,
    meetings: raw.meetings,
    meetingLog: raw.meetingLog,
    meeting: raw.meeting,
    seq: raw.seq
  };
  let next;
  try {
    next = migrate(JSON.parse(JSON.stringify(candidate)));
  } catch (err) {
    return fail(res, 400, 'INVALID_BACKUP', '백업 파일을 읽지 못했습니다: ' + (err && err.message ? err.message : err));
  }
  store = next;
  ensureAllAutoAgents();
  normalize();
  saveStore(store);
  console.log('[AI 오피스] 백업을 복구했습니다. 메시지 ' + store.messages.length + '건 · 방 ' + store.roomList.length + '개');
  return sendJson(res, 200, {
    ok: true,
    restored: true,
    messages: store.messages.length,
    rooms: store.roomList.length,
    agents: store.agents.length,
    state: publicState()
  });
}

/* --------------------------- AI 원팀 (/api/team-run) --------------------------- */
/*
 * 댕댕 팀장이 일 하나를 받아 성격에 맞는 직원 2~3명(또는 전원)에게
 * 같은 지시를 각자의 역할 프롬프트로 나눠 주고, 답을 모아 돌려줍니다.
 *
 *   POST /api/team-run  { task, agents?, mode?: 'auto' | 'all', depth?: 'auto' | 'quick' | 'meeting', async? }
 *   GET  /api/team-run            편성표(역할·연결 상태·배분 규칙)
 *   GET  /api/team-run?job=<id>   비동기 실행의 진행/결과
 *
 * depth (기본 'auto') — 지시를 보고 서버가 회의 깊이를 정합니다.
 *   quick   : 1라운드만 (각자 역할로 답)
 *   meeting : 1라운드 초안 → 2라운드 교차 반론·보완 회의
 *   auto    : 추천·비교·계획·검수·정리·만들·원인·왜·어떻게 같은 신호나
 *             25자 이상 복합 지시면 meeting, 짧은 확인·문구 요청이면 quick.
 * 라운드가 끝나면 팀장(피클AI = 댕댕) 검수 최종안(final)을 만들어 붙입니다.
 *
 * async:true 로 부르면 바로 jobId 를 주고, 결과는 GET 으로 받습니다.
 * (미니앱 백엔드는 한 요청에 10초밖에 못 기다리기 때문에 이 통로를 씁니다.)
 * 진행 응답의 stage 는 'round1' | 'round2' | 'finalizing' | 'done' 입니다.
 * 오피스 대화(지시실·회의방)에는 아무것도 쓰지 않습니다.
 */

const TEAM_TASK_MAX = 2000;
const TEAM_PICK_MAX = 3;
const TEAM_REPLY_MAX = 1500;
const TEAM_JOB_TTL_MS = 10 * 60 * 1000;
const TEAM_JOB_MAX = 20;
const TEAM_WORKER_IDS = ['gemini', 'exaone', 'groq', 'nvidia', 'openrouter'];
const TEAM_DEPTHS = ['auto', 'quick', 'meeting'];
const TEAM_DEPTH_DEFAULT = 'auto';
const TEAM_MEETING_MIN_LENGTH = 25;
// 추천·비교·계획·검수처럼 여러 각도를 합쳐야 하는 신호 (있으면 2라운드 교차 회의)
const TEAM_MEETING_WORDS = [
  '추천', '비교', '계획', '검수', '정리', '만들', '원인', '왜', '어떻게',
  '분석', '검토', '판단', '전략', '대안', '설계', '일정', '예산', '견적', '정산', '반론', '고쳐', '수정', '준비'
];
// 최종안을 만들 모델 순서 (빠른 모델부터, 모두 실패하면 서버가 구조만 정리)
const TEAM_FINAL_ORDER = ['groq', 'gemini', 'openrouter'];

// 직원별 몫(역할 프롬프트). 역할 이름은 미니앱 역할표와 같은 말을 씁니다.
const TEAM_MEMBER = {
  gemini: {
    emoji: '✨',
    role: '아이디어 · 카피',
    focus: '새 각도, 이름·문구·콘텐츠 초안',
    temperature: 0.85,
    brief: [
      '[네 몫] 아이디어와 카피.',
      '- 첫 줄에 네 결론 한 줄.',
      '- 이어서 서로 다른 방향의 초안 2~3개를 "안 1 / 안 2 / 안 3" 처럼, 실제로 붙여 쓸 수 있는 문장으로.',
      '- 뻔한 일반론 대신 이 사람의 상황(가게·가족·일정)에 붙는 구체적인 안.',
      '- 8줄 안으로 짧게.'
    ].join('\n')
  },
  exaone: {
    emoji: '🇰🇷',
    role: '한국어 감각 · 실행 문장',
    focus: '손님·거래처에 그대로 보낼 말, 말투 다듬기',
    temperature: 0.7,
    // 엑사원은 추론 토큰이 본문을 비우므로 넉넉하게 줍니다. (그록·엔비디아 기본 1024)
    maxOutputTokens: 3072,
    brief: [
      '[네 몫] 한국어 감각과 실행 문장.',
      '- 첫 줄에 네 결론 한 줄.',
      '- 이어서 그대로 복사해 쓸 수 있는 문장 2~3개(문자·공지·메뉴 설명·답장 등).',
      '- 번역투와 과한 말투를 걷어내고, 이 사람이 평소 쓰는 말투에 맞춘다.',
      '- 8줄 안으로 짧게.'
    ].join('\n')
  },
  groq: {
    emoji: '⚡',
    role: '구조 · 속도',
    focus: '요점 3줄, 실행 순서, 체크리스트',
    temperature: 0.5,
    brief: [
      '[네 몫] 구조와 속도.',
      '- 첫 줄에 네 결론 한 줄.',
      '- 이어서 "1) 2) 3)" 실행 순서나 체크리스트 3~5개, 각 한 줄.',
      '- 오늘 할 일과 나중에 할 일을 구분한다.',
      '- 8줄 안으로 짧게.'
    ].join('\n')
  },
  nvidia: {
    emoji: '🧠',
    role: '수치 · 논리 검증',
    focus: '계산, 빠진 변수, 리스크와 반론',
    temperature: 0.4,
    brief: [
      '[네 몫] 수치와 논리 검증.',
      '- 첫 줄에 네 결론 한 줄(맞다 / 틀리다 / 조건부).',
      '- 이어서 숫자 계산, 빠진 변수, 위험한 가정, 반론 2~3개.',
      '- 확인이 필요한 값은 "확인 필요: ..." 한 줄로 적는다.',
      '- 8줄 안으로 짧게.'
    ].join('\n')
  },
  openrouter: {
    emoji: '🌐',
    role: '확장 시선 · 대안',
    focus: '다른 모델의 각도, 대안 아이디어, 넷이 놓친 시선',
    temperature: 0.75,
    // 무료 라우터가 추론 모델을 고를 때가 있어 추론 토큰이 본문을 비웁니다.
    // 1024·2048 로는 추론에 다 써서 답이 비었습니다. 넉넉히 주고, 그래도 잘리면 예비 모델로 넘깁니다.
    maxOutputTokens: 4096,
    brief: [
      '[네 몫] 확장 시선과 대안.',
      '- 첫 줄에 네 결론 한 줄.',
      '- 이어서 다른 직원이 잘 못 짚을 각도 2~3개(대안·반대 상황·새 활용)를 한 줄씩.',
      '- 이미 나온 이야기를 반복하지 말고, 없던 선택지를 하나는 반드시 넣는다.',
      '- 8줄 안으로 짧게.'
    ].join('\n')
  }
};

// 일의 성격별 배분 규칙(키워드 점수). 미니앱의 프리셋 칩과 짝을 이룹니다.
const TEAM_LANES = [
  {
    id: 'idea',
    label: '아이디어 · 카피',
    agents: ['gemini', 'exaone'],
    keywords: ['아이디어', '카피', '문구', '이름', '제목', '슬로건', '홍보', '광고', '콘텐츠', '인스타', '블로그', '메뉴', '이벤트', '디자인', '감성', '기획', '소개', '배너', '캠페인', '썸네일', '스토리', '브랜드', '카드뉴스', '문장', '말투', '간판', '전단', '리뷰', '사진', '영상']
  },
  {
    id: 'build',
    label: '구조 · 실행',
    agents: ['groq', 'nvidia'],
    keywords: ['정리', '요약', '목록', '순서', '체크리스트', '계획', '일정', '단계', '구조', '코드', '개발', '버그', '오류', '구현', '앱', 'api', 'html', 'css', '스크립트', '배포', '문서', '보고서', '만들', '고쳐', '수정', '자동화', '서버', '테스트', '준비']
  },
  {
    id: 'number',
    label: '수치 · 계산',
    agents: ['nvidia', 'groq'],
    keywords: ['수치', '계산', '정산', '매출', '원가', '마진', '수수료', '예산', '견적', '비용', '퍼센트', '통계', '데이터', '표', '엑셀', '시트', '손익', '가격', '세금', '이자', '할인', '단가', '얼마']
  },
  {
    id: 'critique',
    label: '반론 · 검수',
    agents: ['nvidia', 'exaone'],
    keywords: ['반론', '허점', '리스크', '문제점', '검토', '비교', '검수', '판단', '위험', '대안', '전략', '결정', '괜찮', '맞나', '틀린', '확인', '점검']
  },
  {
    id: 'all',
    label: '전체 투입',
    agents: ['gemini', 'exaone', 'groq', 'nvidia', 'openrouter'],
    keywords: ['전체', '모두', '전원', '종합', '총정리', '다각도', '4명', '네 명', '5명', '다섯 명', '회의']
  }
];

const teamJobs = new Map();

function teamAuto(id) {
  const auto = autoAgentById(id);
  return auto && TEAM_WORKER_IDS.indexOf(auto.id) >= 0 ? auto : null;
}

function teamMemberView(autoOrId) {
  const auto = typeof autoOrId === 'string' ? teamAuto(autoOrId) : autoOrId;
  const id = auto ? auto.id : String(autoOrId || '');
  const meta = TEAM_MEMBER[id] || {};
  const agent = auto ? autoStaffAgent(auto) : null;
  const base = (auto && auto.module && auto.module.AGENT) || {};
  return {
    id,
    name: (agent && agent.name) || base.name || id,
    emoji: (agent && agent.emoji) || base.emoji || meta.emoji || '🤖',
    role: meta.role || (agent && agent.role) || '',
    focus: meta.focus || '',
    model: auto ? String(auto.activeModel || auto.configuredModel || '') : '',
    connected: !!(auto && auto.enabled && auto.client && agent)
  };
}

function teamRosterView() {
  return TEAM_WORKER_IDS.map((id) => teamMemberView(id));
}

// 일의 성격 점수 (키워드가 나올 때마다 1점)
function teamLaneScores(task) {
  const text = String(task || '').toLowerCase();
  return TEAM_LANES.map((lane) => {
    let score = 0;
    const hits = [];
    for (const kw of lane.keywords) {
      if (text.indexOf(String(kw).toLowerCase()) >= 0) {
        score += 1;
        hits.push(kw);
      }
    }
    return { id: lane.id, label: lane.label, agents: lane.agents.slice(), score, hits };
  });
}

// 자동 배분: 성격이 뚜렷하면 그 두 사람, 두 성격이 섞였거나 길면 세 사람, 종합·검수면 다섯 사람.
function pickTeam(task, mode) {
  if (mode === 'all') {
    return { ids: TEAM_WORKER_IDS.slice(), reason: '전체 투입 — 다섯 명이 같은 지시를 각자 역할로 풉니다.' };
  }
  const lanes = teamLaneScores(task);
  const allLane = lanes.find((l) => l.id === 'all');
  if (allLane && allLane.score > 0) {
    return {
      ids: TEAM_WORKER_IDS.slice(),
      reason: '종합·검수 신호(' + allLane.hits.slice(0, 3).join('·') + ')가 보여 다섯 명 모두 투입합니다.'
    };
  }
  const ranked = lanes.filter((l) => l.id !== 'all').sort((a, b) => b.score - a.score);
  const first = ranked[0];
  const second = ranked[1];
  if (!first || first.score === 0) {
    return { ids: ['gemini', 'groq'], reason: '성격이 뚜렷하지 않아 기본 2인 편성(아이디어 + 구조)으로 갑니다.' };
  }
  const ids = first.agents.slice();
  const longTask = String(task || '').trim().length >= 80;
  let addedFrom = null;
  if (second && second.score > 0 && (longTask || second.score * 2 >= first.score)) {
    // 두 번째 성격의 직원이 이미 들어 있으면, 그다음 성격에서 한 명 더 찾습니다.
    for (const lane of ranked.slice(1)) {
      if (!lane || lane.score <= 0) continue;
      const extra = lane.agents.find((id) => ids.indexOf(id) < 0);
      if (extra) {
        ids.push(extra);
        addedFrom = lane;
        break;
      }
    }
  }
  const picked = ids.filter((id, i, arr) => arr.indexOf(id) === i).slice(0, TEAM_PICK_MAX);
  const laneLabel = first.label + (addedFrom ? ' + ' + addedFrom.label : '');
  const hitNote = first.hits.concat(addedFrom ? addedFrom.hits : []).slice(0, 3).join('·');
  return {
    ids: picked,
    reason: '"' + laneLabel + '" 성격으로 판단했습니다' + (hitNote ? ' (' + hitNote + ')' : '') + '.'
  };
}

// 회의 길이 결정 — 사용자가 횟수·시간을 정하지 않아도 지시 내용으로 판단합니다.
function teamDepthPlan(task, depthParam) {
  const wanted = TEAM_DEPTHS.indexOf(String(depthParam || '').toLowerCase()) >= 0
    ? String(depthParam || '').toLowerCase()
    : TEAM_DEPTH_DEFAULT;
  if (wanted === 'quick') {
    return { depth: 'quick', rounds: 1, reason: '빠른 답으로 지정되어 1라운드만 돕니다.' };
  }
  if (wanted === 'meeting') {
    return { depth: 'meeting', rounds: 2, reason: '교차 회의로 지정되어 1라운드 초안 뒤 2라운드 교차 토론까지 돕니다.' };
  }
  const text = String(task || '').toLowerCase();
  const hits = [];
  for (const word of TEAM_MEETING_WORDS) {
    if (text.indexOf(word) >= 0 && hits.indexOf(word) < 0) hits.push(word);
  }
  const len = String(task || '').trim().length;
  if (hits.length) {
    return {
      depth: 'meeting',
      rounds: 2,
      reason: '지시에 "' + hits.slice(0, 3).join('·') + '" 신호가 있어 2라운드 교차 회의로 판단했습니다.'
    };
  }
  if (len >= TEAM_MEETING_MIN_LENGTH) {
    return {
      depth: 'meeting',
      rounds: 2,
      reason: '지시가 ' + len + '자로 길고 여러 가지를 함께 물어 2라운드 교차 회의로 판단했습니다.'
    };
  }
  return { depth: 'quick', rounds: 1, reason: '짧은 확인·문구 요청이라 1라운드로 충분하다고 판단했습니다.' };
}

// 한 줄로 눌러 담기 (프롬프트에 남의 답을 요약해 넣을 때)
function teamBriefLine(text, max) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  const limit = Number(max) > 0 ? Number(max) : 240;
  return line.length > limit ? line.slice(0, limit - 1) + '…' : line;
}

function teamSystemPrompt(auto) {
  const meta = TEAM_MEMBER[auto.id] || {};
  const parts = [auto.module.SYSTEM_PROMPT];
  const nick = userNickname();
  if (nick && nick !== DEFAULT_NICKNAME) parts.push('사용자를 부를 때는 "' + nick + '"이라고 부른다.');
  parts.push('[원팀 편성] 너는 오늘 "' + (meta.role || auto.label) + '" 담당이다.\n' + (meta.brief || ''));
  parts.push('[규칙] 인사·자기소개·다른 직원에게 말 거는 것 없이 네 몫의 답만 쓴다. 다른 직원 몫까지 대신하지 않는다. 회의를 새로 열지 않는다. 확실하지 않은 값은 지어내지 말고 "확인 필요"로 적는다.');
  return parts.join('\n\n');
}

// 직원 한 명에게 보낼 요청 (역할 프롬프트 + 이번 턴 지시)
function teamRequest(auto, text, instruction, opts) {
  const o = opts || {};
  const turn = {
    room: 'team',
    sender: 'user',
    senderName: userNickname(),
    isAgent: false,
    text: String(text || '')
  };
  const temperature = Number.isFinite(Number(o.temperature)) ? Number(o.temperature) : 0.6;
  const maxOutputTokens = Number(o.maxOutputTokens) > 0 ? Number(o.maxOutputTokens) : 1024;
  const systemPrompt = o.systemPrompt || teamSystemPrompt(auto);
  if (auto.format === 'gemini') {
    return {
      contents: auto.module.appendInstruction(auto.module.buildContents([turn], { limit: 1 }), instruction),
      systemPrompt,
      temperature,
      maxOutputTokens
    };
  }
  return {
    chatMessages: [turn],
    instruction,
    systemPrompt,
    temperature,
    maxOutputTokens
  };
}

function teamRequestFor(auto, task) {
  const meta = TEAM_MEMBER[auto.id] || {};
  const instruction = '위 지시를 네 담당 역할로만 지금 답해 줘. 한국어, 6~10줄, 결론 먼저.';
  return teamRequest(auto, task, instruction, {
    temperature: meta.temperature,
    maxOutputTokens: Number(meta.maxOutputTokens) > 0 ? Number(meta.maxOutputTokens) : 1024
  });
}

/* ---- 2라운드: 서로의 초안을 읽고 반론·보완·합의만 짧게 ---- */

function teamRound2Text(auto, task, round1) {
  const mine = (round1 || []).find((c) => c && c.id === auto.id);
  const others = (round1 || []).filter((c) => c && c.id !== auto.id && c.ok && c.text);
  const lines = [];
  lines.push('[2라운드 · 교차 회의] 같은 지시로 직원들이 1라운드 초안을 냈다. 이제 서로의 초안을 견주어 짧게만 말한다.');
  lines.push('지시: ' + teamBriefLine(task, 400));
  if (mine && mine.text) lines.push('내 1라운드 요점: ' + teamBriefLine(mine.text, 300));
  if (others.length) {
    lines.push('다른 직원 1라운드 요점:');
    for (const c of others) {
      lines.push('- ' + (c.name || c.id) + (c.role ? '(' + c.role + ')' : '') + ': ' + teamBriefLine(c.text, 220));
    }
  } else {
    lines.push('다른 직원 요점: (아직 없음 — 내 초안을 스스로 반박해 보완한다)');
  }
  lines.push('[지금 할 일] 3~5줄로만 답한다.');
  lines.push('1) 동의하는 점 / 2) 모순되거나 빠진 점(숫자·일정·변수) / 3) 내가 보완할 것 / 4) 최종적으로 밀고 싶은 한 줄.');
  lines.push('인사·자기소개·다른 직원에게 말 거는 것 없이 한국어로 짧게. 없는 값을 지어내지 않는다.');
  return lines.join('\n');
}

function teamRound2RequestFor(auto, task, round1) {
  const meta = TEAM_MEMBER[auto.id] || {};
  const systemPrompt = teamSystemPrompt(auto) + '\n\n[2라운드] 지금은 교차 회의 차례다. 네 초안을 그대로 반복하지 말고, 다른 직원의 요점과 견주어 반론·보완·합의만 3~5줄로 쓴다.';
  const temperature = Math.min(Number.isFinite(Number(meta.temperature)) ? Number(meta.temperature) : 0.5, 0.6);
  return teamRequest(auto, teamRound2Text(auto, task, round1), '위 교차 회의 지시에 지금 답해 줘. 3~5줄.', {
    temperature,
    maxOutputTokens: 700,
    systemPrompt
  });
}

/* ---- 최종안: 팀장(피클AI = 댕댕)이 회의를 검수해 하나로 정리 ---- */

const TEAM_FINAL_SYSTEM = [
  "너는 AI 오피스의 팀장 '피클AI'(애칭 댕댕)이다. [팀장 검수 최종안]",
  '- 직원들의 1·2라운드 발언을 읽고, 사용자가 바로 쓸 수 있는 최종안 하나로 정리한다.',
  '- 결정 사항과 실행 순서만 남긴다. 인사말·자기소개·회의를 새로 여는 말은 쓰지 않는다.',
  '- 서로 모순되는 지적과 빠진 변수는 consensus 에 짚어 준다.',
  '- 확인되지 않은 값은 지어내지 않고 "확인 필요"로 적는다.',
  '- 답은 설명이나 코드블록 표시(```) 없이 JSON 하나만 출력한다.'
].join('\n');

const TEAM_FINAL_SHAPE = '{"summary":"한 줄 핵심 결론","consensus":["결정 사항·주의점(모순·빠진 변수 포함) 2~5개"],"steps":[{"when":"today","text":"오늘 바로 할 일"},{"when":"later","text":"나중에 할 일"}],"needsToolWork":["날씨 조회·이미지 생성·전화/예약·파일 수정처럼 외부 도구가 필요한 항목"]}';

function teamFinalText(task, rounds) {
  const lines = [];
  lines.push('[팀장 검수] 아래 회의 결과를 읽고 최종안 하나로 정리한다.');
  lines.push('지시: ' + teamBriefLine(task, 500));
  for (const round of rounds || []) {
    const cards = (round.agents || []).filter((c) => c && c.ok && c.text);
    if (!cards.length) continue;
    lines.push('');
    lines.push('== ' + round.label + ' ==');
    for (const c of cards) {
      lines.push('· ' + (c.name || c.id) + (c.role ? '(' + c.role + ')' : '') + ': ' + teamBriefLine(c.text, 600));
    }
  }
  lines.push('');
  lines.push('[출력] 아래 모양의 JSON 하나만. 코드블록 없이.');
  lines.push(TEAM_FINAL_SHAPE);
  lines.push('외부 도구가 필요한 일이 없으면 needsToolWork 는 []. steps 는 3~6개, 오늘 할 일을 먼저.');
  return lines.join('\n');
}

function teamFinalRequestFor(auto, task, rounds) {
  const nick = userNickname();
  const systemPrompt = TEAM_FINAL_SYSTEM + (nick && nick !== DEFAULT_NICKNAME ? '\n사용자를 부를 때는 "' + nick + '"이라고 부른다.' : '');
  return teamRequest(auto, teamFinalText(task, rounds), '위 회의 결과로 팀장 최종안 JSON 만 출력해 줘.', {
    temperature: 0.3,
    maxOutputTokens: 1000,
    systemPrompt
  });
}

function teamParseJson(text) {
  let raw = String(text || '').trim();
  if (!raw) return null;
  raw = raw.replace(/^```(?:json)?/i, '').replace(/```$/,'').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (_) {
    return null;
  }
}

function teamStepWhen(value, text) {
  const w = String(value || '').toLowerCase();
  if (w === 'later' || w === 'after' || w === 'tomorrow' || /나중|다음|차후|이후|내일/.test(w)) return 'later';
  if (w === 'today' || w === 'now') return 'today';
  return /나중|다음에|차후|이후|내일/.test(String(text || '')) ? 'later' : 'today';
}

function teamNormalizeFinal(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const summary = String(data.summary || data.conclusion || data.oneLine || '').trim().slice(0, 300);
  const consensus = (Array.isArray(data.consensus) ? data.consensus : (data.consensus ? [data.consensus] : []))
    .map((x) => String(x === null || x === undefined ? '' : x).trim())
    .filter(Boolean)
    .slice(0, 6);
  const steps = (Array.isArray(data.steps) ? data.steps : [])
    .map((s) => {
      if (typeof s === 'string') return { when: teamStepWhen('', s), text: s.trim() };
      if (!s || typeof s !== 'object') return null;
      const text = String(s.text || s.todo || s.step || '').trim();
      if (!text) return null;
      return { when: teamStepWhen(s.when, text), text };
    })
    .filter(Boolean)
    .slice(0, 8);
  const needsToolWork = (Array.isArray(data.needsToolWork) ? data.needsToolWork : (data.needsToolWork ? [data.needsToolWork] : []))
    .map((x) => String(x === null || x === undefined ? '' : x).trim())
    .filter(Boolean)
    .slice(0, 6);
  if (!summary && !consensus.length && !steps.length) return null;
  return { summary, consensus, steps, needsToolWork };
}

// 모델이 최종안을 못 만들었을 때: 답변에서 첫 줄·목록만 뽑아 구조만 정리합니다.
function teamFinalFallback(task, rounds) {
  const allRounds = rounds || [];
  const last = allRounds.length ? allRounds[allRounds.length - 1] : { agents: [] };
  const lastCards = (last.agents || []).filter((c) => c && c.ok && c.text);
  const allCards = allRounds.reduce((acc, r) => acc.concat((r.agents || []).filter((c) => c && c.ok && c.text)), []);
  const cards = lastCards.length ? lastCards : allCards;
  const firstLine = (t) => String(t || '').split(/\n/).map((l) => l.trim()).filter(Boolean)[0] || '';
  const summary = (cards[0] && firstLine(cards[0].text))
    || ('"' + teamBriefLine(task, 60) + '" — 직원 답변을 모아 정리했습니다.');
  const consensus = cards.map((c) => (c.name || c.id) + ': ' + teamBriefLine(firstLine(c.text), 140)).slice(0, 4);
  const steps = [];
  for (const c of cards) {
    for (const line of String(c.text || '').split(/\n/)) {
      const m = line.match(/^\s*(?:[-•*]|\d[).])\s*(.+)$/);
      if (!m) continue;
      const text = m[1].trim();
      if (!text || text.length > 120) continue;
      if (steps.some((s) => s.text === text)) continue;
      steps.push({ when: teamStepWhen('', text), text });
      if (steps.length >= 6) break;
    }
    if (steps.length >= 6) break;
  }
  if (!steps.length) {
    steps.push({ when: 'today', text: '직원 답변에서 바로 할 일 한 가지를 골라 실행한다.' });
  }
  const joined = allCards.map((c) => c.text).join('\n');
  const needsToolWork = [];
  const rules = [
    [/날씨|기온|비가|우산|미세먼지/, '날씨 조회'],
    [/이미지|그림|포스터|배너|카드뉴스/, '이미지 생성'],
    [/전화|예약|문의|견적 요청/, '전화·예약'],
    [/파일|엑셀|시트|문서/, '파일 수정']
  ];
  for (const rule of rules) {
    if (rule[0].test(joined) && needsToolWork.indexOf(rule[1]) < 0) needsToolWork.push(rule[1]);
  }
  return {
    summary: teamBriefLine(summary, 300),
    consensus,
    steps,
    needsToolWork,
    by: 'server',
    byName: '댕댕 팀장(서버 정리)',
    model: '',
    note: '모델이 최종안을 만들지 못해 서버가 답변에서 구조만 정리했습니다.'
  };
}

// 최종안: 빠른 모델(그록) → 제미나이 → 서버 구조화 순서
async function teamFinalize(task, rounds) {
  for (const id of TEAM_FINAL_ORDER) {
    const auto = teamAuto(id);
    if (!auto || !auto.enabled || !auto.client) continue;
    try {
      const result = await generateWithFallback(auto, teamFinalRequestFor(auto, task, rounds));
      const parsed = teamNormalizeFinal(teamParseJson(result && result.text));
      if (parsed) {
        return Object.assign(parsed, {
          by: auto.id,
          byName: teamMemberView(auto).name,
          model: (result && result.model) || ''
        });
      }
      console.warn('[AI 오피스] 원팀 최종안 JSON 을 읽지 못해 다음 모델로 넘어갑니다: ' + teamBriefLine(result && result.text, 120));
    } catch (err) {
      console.warn('[AI 오피스] 원팀 최종안 ' + id + ' 실패: ' + (err && err.message ? err.message : err));
    }
  }
  return teamFinalFallback(task, rounds);
}

function teamPendingView(auto) {
  return Object.assign(teamMemberView(auto), { ok: null, status: 'running', text: '', ms: null, error: null });
}

function teamFailureView(auto, message, ms) {
  const raw = String(message || '답을 받지 못했습니다.');
  const text = /abort|timed?\s?out|시간 초과|timeout/i.test(raw)
    ? '시간 초과로 답을 받지 못했습니다. (모델이 붐빌 때 생깁니다 — 잠시 뒤 다시 시도해 주세요.)'
    : raw;
  return Object.assign(teamMemberView(auto), {
    ok: false,
    status: 'error',
    text: '',
    ms: Number.isFinite(Number(ms)) ? Number(ms) : null,
    error: text.slice(0, 300)
  });
}

// 직원 한 명 호출 — 실패해도 던지지 않고 결과 카드로 돌려줍니다.
// round: 2 를 주면 1라운드 카드를 읽고 교차 회의 답을 씁니다.
async function runTeamMember(auto, task, opts) {
  const o = opts || {};
  const started = nowMs();
  try {
    const request = Number(o.round) === 2
      ? teamRound2RequestFor(auto, task, o.round1 || [])
      : teamRequestFor(auto, task);
    const result = await generateWithFallback(auto, request);
    const text = String(result && result.text ? result.text : '').trim().slice(0, TEAM_REPLY_MAX);
    const ms = nowMs() - started;
    if (!text) return teamFailureView(auto, '답이 비어 있습니다. 잠시 뒤 다시 시도해 주세요.', ms);
    return Object.assign(teamMemberView(auto), {
      ok: true,
      status: 'done',
      text,
      ms,
      model: (result && result.model) || auto.activeModel || auto.configuredModel || '',
      error: null
    });
  } catch (err) {
    const ms = nowMs() - started;
    const message = err && err.message ? err.message : String(err || '알 수 없는 오류');
    console.warn('[AI 오피스] 원팀 ' + auto.label + ' 실패: ' + message);
    return teamFailureView(auto, message, ms);
  }
}

function teamJobExpired(job) {
  return !job || (job.finishedAtMs && nowMs() - job.finishedAtMs > TEAM_JOB_TTL_MS);
}

function purgeTeamJobs() {
  for (const [id, job] of teamJobs) {
    if (teamJobExpired(job)) teamJobs.delete(id);
  }
  while (teamJobs.size > TEAM_JOB_MAX) {
    const oldest = teamJobs.keys().next();
    if (oldest.done) break;
    teamJobs.delete(oldest.value);
  }
}

function teamJobView(job) {
  const agents = job.members.map((auto, i) => job.entries[i] || teamPendingView(auto));
  return {
    ok: true,
    jobId: job.id,
    status: job.status,
    stage: job.stage || 'round1',
    task: job.task,
    mode: job.mode,
    depth: job.depth,
    depthRequest: job.depthRequest,
    roundsExecuted: job.roundsExecuted,
    roundsPlanned: job.roundsPlanned,
    roundReason: job.roundReason,
    rounds: job.rounds || [],
    final: job.final || null,
    picked: job.members.map((a) => a.id),
    reason: job.reason,
    skipped: job.skipped,
    agents,
    totalMs: job.totalMs || null,
    elapsedMs: nowMs() - job.startedMs,
    at: job.at
  };
}

// 1라운드(병렬) → 필요하면 2라운드 교차 회의 → 팀장 최종안.
// job/teamPlan 어느 쪽이든 같은 이름의 칸을 써서 비동기·동기 응답이 같은 모양이 됩니다.
async function runTeamRounds(run, task, picked) {
  run.stage = 'round1';
  const entries = new Array(picked.length).fill(null);
  run.entries = entries;
  await Promise.allSettled(picked.map((auto, i) => runTeamMember(auto, task).then((entry) => {
    entries[i] = entry;
    return entry;
  })));
  const round1 = picked.map((auto, i) => entries[i] || teamFailureView(auto, '끝까지 답하지 못했습니다.', null));
  run.entries = round1;
  run.agents = round1;
  run.rounds = [{ round: 1, label: '1라운드 · 각자 초안', agents: round1 }];

  const survivors = picked.filter((auto, i) => round1[i] && round1[i].ok);
  if (run.roundsPlanned >= 2 && survivors.length >= 2) {
    run.stage = 'round2';
    const second = new Array(survivors.length).fill(null);
    await Promise.allSettled(survivors.map((auto, i) => runTeamMember(auto, task, { round: 2, round1 }).then((entry) => {
      second[i] = entry;
      return entry;
    })));
    const round2 = survivors.map((auto, i) => second[i] || teamFailureView(auto, '끝까지 답하지 못했습니다.', null));
    run.rounds.push({ round: 2, label: '2라운드 · 교차 반론·보완', agents: round2 });
    run.roundsExecuted = 2;
  } else if (run.roundsPlanned >= 2) {
    run.roundsExecuted = 1;
    run.roundReason = String(run.roundReason || '') + ' (1라운드에서 답한 직원이 한 명뿐이라 교차 회의는 건너뛰었습니다.)';
  } else {
    run.roundsExecuted = 1;
  }

  run.stage = 'finalizing';
  run.final = await teamFinalize(task, run.rounds);
  run.stage = 'done';
  return run;
}

async function runTeamJob(job) {
  const started = nowMs();
  try {
    await runTeamRounds(job, job.task, job.members);
  } catch (err) {
    console.error('[AI 오피스] 원팀 실행 오류:', err && err.message ? err.message : err);
    if (!job.final) job.final = teamFinalFallback(job.task, job.rounds || []);
  }
  job.totalMs = nowMs() - started;
  job.status = 'done';
  job.stage = 'done';
  job.finishedAtMs = nowMs();
  const okCount = (job.entries || []).filter((e) => e && e.ok).length;
  console.log('[AI 오피스] 원팀 실행 ' + job.id + ' — ' + job.members.map((a) => a.id).join('+') + ' · ' + job.depth + '/' + job.roundsExecuted + '라운드 · 성공 ' + okCount + '/' + job.entries.length + ' · 최종안 ' + ((job.final && job.final.by) || '-') + ' · ' + job.totalMs + 'ms');
}

function startTeamJob(task, mode, picked, reason, skipped, depthPlan) {
  purgeTeamJobs();
  const plan = depthPlan || { depth: TEAM_DEPTH_DEFAULT, rounds: 1, reason: '' };
  const job = {
    id: crypto.randomBytes(6).toString('hex'),
    task,
    mode,
    reason,
    skipped: skipped || [],
    members: picked,
    entries: new Array(picked.length).fill(null),
    status: 'running',
    stage: 'round1',
    depth: plan.depth,
    depthRequest: plan.requested,
    roundsPlanned: plan.rounds,
    roundsExecuted: plan.rounds,
    roundReason: plan.reason,
    rounds: [],
    final: null,
    startedMs: nowMs(),
    finishedAtMs: null,
    totalMs: null,
    at: nowIso()
  };
  teamJobs.set(job.id, job);
  runTeamJob(job).catch((err) => {
    job.status = 'done';
    job.stage = 'done';
    job.finishedAtMs = nowMs();
    console.error('[AI 오피스] 원팀 실행 오류:', err && err.message ? err.message : err);
  });
  return job;
}

function teamOfflineNote() {
  return TEAM_WORKER_IDS
    .filter((id) => { const a = teamAuto(id); return a && !(a.enabled && a.client); })
    .map((id) => teamMemberView(id).name + '(' + autoKeyEnvName(id) + ' 필요)');
}

async function postTeamRun(req, res) {
  const body = await readJsonBody(req, 32 * 1024);
  const rawTask = body.task !== undefined ? body.task : body.text;
  const task = String(rawTask === undefined || rawTask === null ? '' : rawTask).trim();
  if (!task) return fail(res, 400, 'NO_TASK', 'task 에 시킬 일을 적어 주세요.');
  if (task.length > TEAM_TASK_MAX) {
    return fail(res, 400, 'TASK_TOO_LONG', 'task 는 ' + TEAM_TASK_MAX + '자까지입니다.');
  }

  const mode = body.mode === 'all' ? 'all' : 'auto';
  const wantsAsync = body.async === true || body.async === '1' || body.async === 'true';
  const depthPlan = teamDepthPlan(task, body.depth);
  depthPlan.requested = TEAM_DEPTHS.indexOf(String(body.depth || '').toLowerCase()) >= 0
    ? String(body.depth || '').toLowerCase()
    : TEAM_DEPTH_DEFAULT;

  let requestedIds = null;
  if (Array.isArray(body.agents)) {
    const wanted = body.agents.map((a) => String(a || '').trim().toLowerCase()).filter(Boolean);
    const unknown = wanted.filter((id) => TEAM_WORKER_IDS.indexOf(id) < 0 && id !== 'muse' && id !== 'pickle');
    if (unknown.length) {
      return fail(res, 400, 'UNKNOWN_AGENT', '모르는 직원입니다: ' + unknown.join(', '), { agents: TEAM_WORKER_IDS });
    }
    if (wanted.indexOf('pickle') >= 0) {
      return fail(res, 400, 'LEADER_NOT_WORKER', '피클AI(댕댕)는 배분하는 팀장이라 투입 대상이 아닙니다.', { agents: TEAM_WORKER_IDS });
    }
    requestedIds = wanted.filter((id) => TEAM_WORKER_IDS.indexOf(id) >= 0)
      .filter((id, i, arr) => arr.indexOf(id) === i);
    if (!requestedIds.length) requestedIds = null;
  }

  const plan = requestedIds
    ? { ids: requestedIds.slice(0, TEAM_WORKER_IDS.length), reason: '지정한 직원으로 편성했습니다.' }
    : pickTeam(task, mode);
  const skipped = [];
  if (Array.isArray(body.agents) && body.agents.map((a) => String(a).toLowerCase()).indexOf('muse') >= 0) {
    skipped.push({ id: 'muse', name: '메타 뮤즈', reason: '외부에 있는 봇이라 서버가 직접 부를 수 없습니다. 오피스에서 @뮤즈로 부르면 됩니다.' });
  }

  const picked = [];
  for (const id of plan.ids) {
    const auto = teamAuto(id);
    if (!auto) continue;
    if (!auto.enabled || !auto.client) {
      skipped.push({ id, name: teamMemberView(auto).name, reason: autoKeyEnvName(id) + ' 가 없어 연결되지 않았습니다.' });
      continue;
    }
    if (!autoStaffAgent(auto)) {
      skipped.push({ id, name: teamMemberView(auto).name, reason: '오피스 직원 목록에 없습니다. (숨김 처리 여부를 확인하세요)' });
      continue;
    }
    picked.push(auto);
  }

  if (!picked.length) {
    return fail(res, 503, 'TEAM_OFFLINE', '부를 수 있는 직원이 없습니다. Render 환경변수에 API 키를 넣어 주세요: ' + (teamOfflineNote().join(', ') || '없음'), {
      roster: teamRosterView()
    });
  }

  if (wantsAsync) {
    const job = startTeamJob(task, mode, picked, plan.reason, skipped, depthPlan);
    return sendJson(res, 202, Object.assign(teamJobView(job), {
      poll: '/api/team-run?job=' + job.id,
      waited: false
    }));
  }

  const started = nowMs();
  const run = {
    task,
    mode,
    depth: depthPlan.depth,
    depthRequest: depthPlan.requested,
    roundsPlanned: depthPlan.rounds,
    roundsExecuted: depthPlan.rounds,
    roundReason: depthPlan.reason,
    rounds: [],
    final: null,
    stage: 'round1'
  };
  await runTeamRounds(run, task, picked);
  const totalMs = nowMs() - started;
  return sendJson(res, 200, {
    ok: true,
    status: 'done',
    stage: 'done',
    task,
    mode,
    depth: run.depth,
    depthRequest: run.depthRequest,
    roundsExecuted: run.roundsExecuted,
    roundsPlanned: run.roundsPlanned,
    roundReason: run.roundReason,
    rounds: run.rounds,
    final: run.final,
    picked: picked.map((a) => a.id),
    reason: plan.reason,
    skipped,
    agents: run.agents || [],
    totalMs,
    at: nowIso()
  });
}

function getTeamRun(req, res, url) {
  const jobId = String(url.searchParams.get('job') || '').trim();
  if (jobId) {
    const job = teamJobs.get(jobId);
    if (teamJobExpired(job)) {
      if (job) teamJobs.delete(jobId);
      return fail(res, 404, 'JOB_NOT_FOUND', '끝난 지 오래된 실행이거나 없는 실행입니다. 다시 지시해 주세요.');
    }
    return sendJson(res, 200, teamJobView(job));
  }
  return sendJson(res, 200, {
    ok: true,
    team: 'AI 원팀',
    leader: { id: 'pickle', name: '댕댕', emoji: '🐾', role: '팀장 · 최종 정리' },
    roster: teamRosterView(),
    optional: [{
      id: 'muse',
      name: '메타 뮤즈',
      emoji: '🦋',
      role: '선택 · 대기',
      focus: '오피스에 들어와 있을 때만 @뮤즈로 부름',
      connected: (function () { const a = store.agents.find((x) => x.id === 'muse'); return !!(a && isOnline(a, nowMs())); })()
    }],
    lanes: TEAM_LANES.map((l) => ({ id: l.id, label: l.label, agents: l.agents.slice() })),
    defaultMode: 'auto',
    defaultDepth: TEAM_DEPTH_DEFAULT,
    depths: TEAM_DEPTHS.map((id) => ({
      id,
      label: id === 'quick' ? '빠른 답 (1라운드)' : (id === 'meeting' ? '교차 회의 (2라운드)' : '자동 회의 · 최종 정리')
    })),
    stages: ['round1', 'round2', 'finalizing', 'done'],
    maxPick: TEAM_WORKER_IDS.length,
    offline: teamOfflineNote(),
    now: nowIso()
  });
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
    sendBody(req, res, 200, data, MIME[ext] || 'application/octet-stream', {
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
    });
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
    autoRunAgents: autoAgents.filter((a) => autoEnabledHere(a)).map((a) => a.id),
    mentions: mentionGuide(),
    polling: { heartbeatSeconds: DEFAULT_HEARTBEAT, recommendMessagePollSeconds: 5, pulseSeconds: 3 },
    limits: { maxTextLength: MAX_TEXT, maxAgents: MAX_AGENTS, maxUploadBytes: MAX_UPLOAD_BYTES, maxAttachments: MAX_ATTACHMENTS },
    endpoints: [
      { method: 'GET', path: '/api/state', description: '에이전트 목록, 마지막 확인 시각, 회의 상태를 조회합니다.' },
      { method: 'GET', path: '/api/pulse?room=directive|chat', description: '바뀐 게 있는지만 확인하는 초경량 응답(200바이트 안팎)입니다. msgRev(그 방 메시지)·stateRev(직원·설정·방·회의)·meetingsRev(회의록) 서명이 바뀌었을 때만 /api/messages·/api/state·/api/meetings 를 다시 받으면 됩니다. 큰 응답은 Accept-Encoding: gzip 이면 압축해서 보냅니다.' },
      { method: 'GET', path: '/api/messages?room=directive|chat&since=<id>&agent=<agentId>&limit=<n>&unread=1', description: '새 메시지를 조회합니다. agent 를 넣으면 그 에이전트에게 온 지시와 그 에이전트의 발언만 돌아오고, 지시는 확인됨으로 표시됩니다. unread=1 은 미확인 지시만 돌려줍니다. 각 메시지의 mentions 배열과 mentionAll 은 그 메시지가 누구를 불렀는지(@멘션) 알려 줍니다. attachments 배열에는 사진·파일 주소가 들어 있습니다.' },
      { method: 'POST', path: '/api/messages', description: '메시지를 보냅니다. 본문: { room, sender, target, text, isAgent, attachments } — 비서실 지시에 @all 이나 @이름(@멘션)을 넣으면 그 에이전트들에게 각각 따로 전달되고, 보낸 뒤 mentions 에 부른 이름이 담겨 돌아옵니다. attachments 는 [{ name, url, mimeType, size }] 이고, 파일만 보낼 때는 text 를 비워도 됩니다.' },
      { method: 'POST', path: '/api/upload', description: '사진·파일을 올립니다. 본문: { filename, mimeType, dataBase64 } (최대 ' + MAX_UPLOAD_LABEL + '). 돌아온 file.url 을 attachments 에 넣어 메시지로 보내면 상대가 읽습니다.' },
      { method: 'GET', path: '/uploads/<storedName>', description: '올린 파일을 받습니다. 이미지는 그대로, 그 밖의 파일은 다운로드로 내려갑니다.' },
      { method: 'POST', path: '/api/heartbeat', description: '에이전트 확인 시각을 갱신합니다. 본문: { agentId }' },
      { method: 'POST', path: '/api/meeting', description: '회의를 시작/종료합니다. 본문: { action: "start"|"stop", room, maxTurns, durationMinutes, order, agenda } — room 을 비우면 chat 방이고, maxTurns 는 1~30(화면에서는 5·10·15·20·25·30), durationMinutes 를 비우면 30분, agenda 는 회의 안건입니다.' },
      { method: 'GET', path: '/api/meetings', description: '회의록: 진행·종료된 회의 기록을 최신순으로 돌려줍니다. 쿼리 limit(기본 30), room(선택).' },
      { method: 'GET', path: '/api/rooms', description: '방 목록(기본 방 2개 + 주제별 작업방)을 조회합니다. 각 방의 메시지 수, 회의 상태, 업무 분담판이 함께 들어 있습니다.' },
      { method: 'POST', path: '/api/rooms', description: '주제별 작업방을 만듭니다. 본문: { name, emoji }' },
      { method: 'PATCH', path: '/api/rooms/:id', description: '작업방 이름/이모지를 바꿉니다. 본문: { name, emoji } (기본 방은 ROOM_LOCKED)' },
      { method: 'DELETE', path: '/api/rooms/:id', description: '작업방과 그 방의 메시지를 지웁니다. (기본 방 directive·chat 은 지울 수 없습니다)' },
      { method: 'PATCH', path: '/api/rooms/:id/assignments', description: '방의 업무 분담판 역할/메모를 수정합니다. 본문: { assignments: [{ id, role, note }] } 또는 { id, role, note }' },
      { method: 'GET', path: '/api/team-run', description: 'AI 원팀 편성표(직원별 역할·연결 상태·자동 배분 규칙)를 돌려줍니다. ?job=<id> 를 붙이면 그 실행의 진행/결과를 돌려줍니다.' },
      { method: 'POST', path: '/api/team-run', description: '팀장이 일 하나를 직원 2~3명(또는 전원)에게 나눠 주고, 필요하면 2라운드 교차 회의를 거친 뒤 팀장 최종안(final)까지 만듭니다. 본문: { task, agents?, mode: "auto"|"all", depth: "auto"|"quick"|"meeting", async? } — depth 기본 auto 는 지시 길이·신호로 1·2라운드를 정합니다. async:true 면 바로 jobId 를 주고 GET /api/team-run?job=... 로 stage(round1·round2·finalizing·done)·rounds·final 을 받습니다.' },
      { method: 'GET', path: '/api/backup', description: '전체 방·메시지·회의·분담판을 JSON 파일로 내려받습니다.' },
      { method: 'POST', path: '/api/backup/restore', description: '백업 JSON 을 보내 그 상태로 복구합니다. 본문은 GET /api/backup 이 준 파일 그대로입니다.' },
      { method: 'GET', path: '/api/settings', description: '오피스 설정(사용자 호칭·숨긴 직원 등)을 조회합니다.' },
      { method: 'PUT', path: '/api/settings', description: '설정을 바꿉니다. 본문: { userNickname, title, pollSeconds, hiddenAgents }' }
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
    (autoAgents.some((a) => autoEnabledHere(a))
      ? '- 참고: ' + autoAgents.filter((a) => autoEnabledHere(a)).map((a) => a.label + '(`' + a.id + '`)').join(', ')
        + ' 는 이 서버가 직접 운영합니다. 따로 heartbeat 를 보내지 않아도 제 차례에 답합니다.'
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
    '본문: `{ "action": "start", "maxTurns": 5, "durationMinutes": 30, "order": ["muse", "pickle"] }` 또는 `{ "action": "stop" }`.',
    '`order` 를 빼면 기본 발언 순서 **제미나이 → 그록(Groq) → 피클AI → 엔비디아 → 엑사원 → 오픈라우터** 중 지금 있는 직원 순서로 회의합니다. (메타 뮤즈는 기본 순서에서 빠져 있고, 숨긴 직원은 건너뜁니다)',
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
    ['GET', '/api/pulse?room=&lt;room&gt;', '바뀐 것만 확인하는 초경량 응답 (msgRev · stateRev · meetingsRev 서명)'],
    ['GET', '/api/messages?room=directive|chat&amp;since=&lt;id&gt;&amp;agent=&lt;id&gt;', '새 메시지 조회 (since 이후, unread=1 가능, mentions·attachments 포함)'],
    ['POST', '/api/messages', '메시지 전송 { room, sender, target, text, isAgent, attachments } · @all / @이름 으로 대상 지정'],
    ['POST', '/api/upload', '사진·파일 업로드 { filename, mimeType, dataBase64 } → file.url'],
    ['GET', '/uploads/&lt;storedName&gt;', '올린 파일 받기 (이미지는 바로, 그 밖의 파일은 다운로드)'],
    ['POST', '/api/heartbeat', '확인 시각 갱신 { agentId }'],
    ['POST', '/api/meeting', '회의 제어 { action: "start"|"stop", maxTurns, durationMinutes, order, agenda }'],
    ['GET', '/api/meetings', '회의록 목록 (최신순, limit·room 선택, 발언 모음 포함)']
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
    // 2) 회의 발언 (모든 방에서 열린 회의를 돌봅니다)
    for (const roomId of allRoomIds()) {
      const mt = meetingFor(roomId);
      if (!mt.active || !mt.nextAgentId) continue;
      const agent = findAgent(mt.nextAgentId);
      if (!agent) continue;
      agent.lastSeen = nowIso();
      const line = '[' + agent.name + '] 의견 정리해 볼게요. 다음 분은 이어서 보완해 주세요. (' + (mt.turnCount + 1) + '/' + mt.maxTurns + '턴)';
      addMessage({ room: roomId, sender: agent.id, senderName: agent.name, target: null, text: line, isAgent: true });
      mt.turnCount += 1;
      if (mt.turnCount >= mt.maxTurns) {
        finishMeeting(roomId, '최대 ' + mt.maxTurns + '턴을 마쳐 회의가 자동 종료되었습니다.');
      } else {
        mt.nextAgentId = mt.order[mt.turnCount % mt.order.length];
      }
      saveStore(store);
      return;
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
    ...autoAgents.map((auto) => '  ' + auto.label + ': ' + (autoEnabledHere(auto)
      ? '켜짐 (' + auto.activeModel + ')'
      : '꺼짐 (' + (autoKeyEnvName(auto) || 'API 키') + ' 없음)')),
    '  사용자 호칭: ' + userNickname(),
    (OFFICE_KEY ? '  접속 키:  설정됨 (주소 끝에 ?key=... 필요)' : '  접속 키:  없음 (같은 PC에서만 쓰거나, 공개 시 OFFICE_KEY 설정 권장)'),
    (DEMO ? '  데모 모드: 켜짐 (자동 응답 시뮬레이션)' : ''),
    '',
    '  종료: Ctrl + C',
    ''
  ].filter((l) => l !== '');
  console.log(lines.join('\n'));
}

server.listen(PORT, HOST, () => {
  printBanner();
  startAutoHeartbeats();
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
