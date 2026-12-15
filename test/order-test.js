#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — 회의 기본 발언 순서 테스트
 * 실행: node test/order-test.js
 *
 * 검사하는 것
 *  1) 옛 버전이 '기본값'으로 저장해 둔 회의 순서를 새 기본 순서
 *     (제미나이 → 그록 → 피클AI → 엔비디아 → 엑사원)로 옮기는지
 *     - 예전 6인 기본값, 예전 5인 기본값 모두
 *     - 직접 고른 순서와 메시지·호칭은 그대로인지
 *  2) 직원 숨기기(hidden)를 하면 회의 순서에서 빠지고, 다시 보이면 돌아오는지
 *     - 설정에서 숨김을 풀어도 직원이 지워지지 않는지
 *  3) 숨긴 직원은 회의를 시작해도 차례가 오지 않는지 (회의가 멈추지 않게)
 *
 * 임시 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'server.js');
const NEW_ORDER = ['gemini', 'groq', 'pickle', 'nvidia', 'exaone'];
let passed = 0;
let failed = 0;

function ok(condition, label, detail) {
  if (condition) {
    passed += 1;
    console.log('  ✓ ' + label);
  } else {
    failed += 1;
    console.error('  ✗ ' + label + (detail ? ' — ' + detail : ''));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeApi(base) {
  return async function api(pathname, options) {
    const res = await fetch(base + pathname, Object.assign({ signal: AbortSignal.timeout(6000) }, options));
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* not json */ }
    return { status: res.status, text, json };
  };
}

const send = (api, method, pathname, body) => api(pathname, {
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {})
});

async function waitForServer(base, child, logs) {
  for (let i = 0; i < 80; i += 1) {
    if (child.exitCode !== null) throw new Error('서버가 일찍 종료되었습니다.\n' + logs.join(''));
    try {
      const res = await fetch(base + '/health', { signal: AbortSignal.timeout(1000) });
      if (res.status) return;
    } catch (_) { /* retry */ }
    await sleep(150);
  }
  throw new Error('서버가 8초 안에 응답하지 않았습니다.\n' + logs.join(''));
}

async function stopServer(child) {
  if (child.exitCode !== null) return child.exitCode;
  child.kill('SIGTERM');
  return new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} resolve(null); }, 4000);
    child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
}

function seedStore(dataDir, store) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'store.json'), JSON.stringify(store, null, 2), 'utf8');
}

function startServer(port, dataDir) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-order-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      OFFICE_DATA: dir,
      GEMINI_API_KEY: '',
      EXAONE_API_KEY: '',
      NVIDIA_API_KEY: '',
      GROQ_API_KEY: ''
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, dataDir: dir, logs, base: 'http://127.0.0.1:' + port };
}

/* ------------------------- 테스트용 저장소 만들기 ------------------------- */

function agent(id, name) {
  return { id, name, role: name, subtitle: name, emoji: '🤖', color: '#4b6bfb', heartbeatSec: 25, lastSeen: null };
}

function legacyStore() {
  const createdAt = '2026-12-10T11:00:00.000Z';
  return {
    version: 2,
    createdAt,
    settings: { title: 'AI 오피스', pollSeconds: 25, userNickname: '김태현님', hiddenAgents: [] },
    agents: [
      agent('muse', '메타 뮤즈'),
      agent('pickle', '피클AI'),
      agent('gemini', '제미나이'),
      agent('exaone', '엑사원'),
      agent('nvidia', '엔비디아'),
      agent('groq', '그록')
    ],
    messages: [
      {
        id: 1, room: 'directive', sender: 'user', senderName: '김태현님', target: 'pickle',
        text: '옛 대화 1', attachments: [], mentions: [], mentionAll: false, isAgent: false,
        system: false, createdAt: '2026-12-14T12:00:00.000Z', read: true, readAt: null
      },
      {
        id: 2, room: 'chat', sender: 'pickle', senderName: '피클AI', target: null,
        text: '옛 대화 2', attachments: [], mentions: [], mentionAll: false, isAgent: true,
        system: false, createdAt: '2026-12-14T12:01:00.000Z', read: true, readAt: null
      }
    ],
    roomList: [
      { id: 'directive', name: '비서실 지시', emoji: '🗂', type: 'directive', builtin: true, createdAt, assignments: {} },
      { id: 'chat', name: '에이전트 채팅방', emoji: '💬', type: 'chat', builtin: true, createdAt, assignments: {} },
      { id: 'custom', name: '직접 고른 방', emoji: '📌', type: 'topic', builtin: false, createdAt, assignments: {} }
    ],
    meetings: {
      // 옛 6인 기본값
      directive: {
        active: false, maxTurns: 5, turnCount: 0,
        order: ['gemini', 'pickle', 'muse', 'nvidia', 'exaone', 'groq'],
        nextAgentId: null, agenda: '', startedAt: null, endedAt: null,
        durationMinutes: 30, durationChosen: false
      },
      // 옛 5인 기본값 (뮤즈 이전 순서)
      chat: {
        active: false, maxTurns: 6, turnCount: 6,
        order: ['pickle', 'gemini', 'nvidia', 'exaone', 'groq'],
        nextAgentId: null, agenda: '', startedAt: null, endedAt: '2026-12-15T13:00:00.000Z',
        durationMinutes: 30, durationChosen: true
      },
      // 사용자가 직접 고른 순서 → 건드리면 안 됨
      custom: {
        active: false, maxTurns: 4, turnCount: 0,
        order: ['exaone', 'pickle'],
        nextAgentId: null, agenda: '', startedAt: null, endedAt: null,
        durationMinutes: 30, durationChosen: false
      }
    },
    meetingLog: [],
    seq: 2
  };
}

/* ---------------------- 1) 옛 기본 순서 마이그레이션 ---------------------- */

async function migrateSuite() {
  console.log('\n[1] 옛 기본 순서 → 새 기본 순서 (포트 3371)');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-order-legacy-'));
  seedStore(dataDir, legacyStore());
  const ctx = startServer(3371, dataDir);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const st = (await api('/api/state')).json || {};
    const meetings = st.meetingsByRoom || {};
    const visibleDefault = NEW_ORDER.concat(['muse']); // 뮤즈가 보이는 상태에선 기본 순서 맨 뒤

    ok(JSON.stringify((meetings.directive || {}).order) === JSON.stringify(visibleDefault),
      '옛 6인 기본값(뮤즈 포함)이 새 기본 순서로 옮겨짐 (뮤즈는 맨 뒤)', JSON.stringify((meetings.directive || {}).order));
    ok(JSON.stringify((meetings.chat || {}).order) === JSON.stringify(visibleDefault),
      '옛 5인 기본값도 새 기본 순서로 옮겨짐 (뮤즈는 맨 뒤)', JSON.stringify((meetings.chat || {}).order));
    ok(JSON.stringify(st.meeting && st.meeting.order) === JSON.stringify(visibleDefault),
      '/api/state 의 대표 meeting 도 새 기본 순서', JSON.stringify(st.meeting && st.meeting.order));
    ok(JSON.stringify((meetings.custom || {}).order) === JSON.stringify(['exaone', 'pickle']),
      '직접 고른 순서는 그대로', JSON.stringify((meetings.custom || {}).order));

    ok(st.agents.length === 6, '직원 6명은 그대로 (뮤즈도 목록에 남음)', String(st.agents.length));
    ok(st.office && st.office.userNickname === '김태현님', '호칭이 그대로', st.office && st.office.userNickname);
    const total = Object.values(st.counts || {}).reduce((n, v) => n + Number(v || 0), 0);
    ok(total === 2, '기존 메시지가 그대로', String(total));
    ok((meetings.chat || {}).maxTurns === 6 && (meetings.chat || {}).durationMinutes === 30,
      '회의 턴·시간 설정도 그대로', JSON.stringify(meetings.chat));

    // 순서를 비우고 새로 시작해도 새 기본 순서
    const r = await send(api, 'POST', '/api/meeting', { action: 'start', room: 'directive', maxTurns: 2 });
    ok(r.status === 200 && r.json.meeting.nextAgentId === 'gemini',
      'order 없이 회의를 시작하면 제미나이부터', r.json && r.json.meeting && r.json.meeting.nextAgentId);
    ok(JSON.stringify(r.json.meeting.order) === JSON.stringify(visibleDefault),
      '회의 순서도 새 기본 순서 (뮤즈는 맨 뒤)', JSON.stringify(r.json && r.json.meeting && r.json.meeting.order));
    await send(api, 'POST', '/api/meeting', { action: 'stop', room: 'directive' });
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* ------------------------------ 2) 숨기기 ------------------------------ */

async function hiddenSuite() {
  console.log('\n[2] 직원 숨기기 · 다시 보이기 (포트 3372)');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-order-hidden-'));
  seedStore(dataDir, legacyStore());
  let ctx = startServer(3372, dataDir);
  let api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    let r = await send(api, 'PUT', '/api/agents', { id: 'muse', hidden: true });
    ok(r.status === 200 && r.json.agent.hidden === true, 'PUT /api/agents 로 뮤즈 숨김');

    let st = (await api('/api/state')).json || {};
    const muse = (st.agents || []).find((a) => a.id === 'muse');
    ok(!!muse, '뮤즈는 지워지지 않고 목록에 남음');
    ok(muse && muse.hidden === true && muse.status === '숨김', '뮤즈가 숨김 상태로 보임', muse && muse.status);
    ok(JSON.stringify((st.meetingsByRoom.chat || {}).order) === JSON.stringify(NEW_ORDER),
      '숨기면 회의 순서에서 뮤즈가 빠짐 (이미 새 기본 순서)', JSON.stringify((st.meetingsByRoom.chat || {}).order));
    ok(JSON.stringify((st.meetingsByRoom.custom || {}).order) === JSON.stringify(['exaone', 'pickle']),
      '직접 고른 방 순서는 그대로', JSON.stringify((st.meetingsByRoom.custom || {}).order));

    // 숨긴 직원은 직접 넣어도 회의 순서에서 빠짐
    r = await send(api, 'POST', '/api/meeting', { action: 'start', room: 'directive', maxTurns: 4, order: ['muse', 'pickle', 'exaone'] });
    ok(r.status === 200, '숨긴 직원을 넣어 회의를 시작해도 200');
    st = (await api('/api/state')).json || {};
    ok(JSON.stringify((st.meetingsByRoom.directive || {}).order) === JSON.stringify(['pickle', 'exaone']),
      '숨긴 뮤즈는 회의 순서에서 빠짐', JSON.stringify((st.meetingsByRoom.directive || {}).order));
    await send(api, 'POST', '/api/meeting', { action: 'stop', room: 'directive' });

    // 재시작해도 숨김과 순서가 유지되는지
    await stopServer(ctx.child);
    ctx = startServer(3372, dataDir);
    api = makeApi(ctx.base);
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    st = (await api('/api/state')).json || {};
    ok(((st.agents || []).find((a) => a.id === 'muse') || {}).hidden === true, '재시작해도 뮤즈는 숨김');
    ok(JSON.stringify((st.meetingsByRoom.chat || {}).order) === JSON.stringify(NEW_ORDER),
      '재시작해도 회의 순서 그대로', JSON.stringify((st.meetingsByRoom.chat || {}).order));

    // 설정에서 다시 보이기
    r = await send(api, 'PUT', '/api/settings', { hiddenAgents: [] });
    ok(r.status === 200 && Array.isArray(r.json.settings.hiddenAgents) && r.json.settings.hiddenAgents.length === 0,
      'PUT /api/settings 로 숨김 해제', JSON.stringify(r.json && r.json.settings && r.json.settings.hiddenAgents));
    st = (await api('/api/state')).json || {};
    const museBack = (st.agents || []).find((a) => a.id === 'muse');
    ok(museBack && museBack.hidden === false, '다시 보이기 하면 뮤즈가 보임');
    ok(JSON.stringify((st.meetingsByRoom.chat || {}).order) === JSON.stringify(NEW_ORDER.concat(['muse'])),
      '기본 순서대로 돌던 방은 뮤즈를 맨 뒤에 두고 다시 맞춰짐',
      JSON.stringify((st.meetingsByRoom.chat || {}).order));
    ok(JSON.stringify((st.meetingsByRoom.custom || {}).order) === JSON.stringify(['exaone', 'pickle']),
      '직접 고른 방 순서는 숨김을 풀어도 그대로', JSON.stringify((st.meetingsByRoom.custom || {}).order));
  } finally {
    try { await stopServer(ctx.child); } catch (_) { /* ignore */ }
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* ------------------- 3) 숨김 상태로 시작하는 새 서버 ------------------- */

async function freshHiddenSuite() {
  console.log('\n[3] 숨김만 있는 새 저장소 (포트 3373)');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-order-fresh-'));
  const store = legacyStore();
  store.settings.hiddenAgents = ['muse'];
  store.messages = [];
  store.seq = 0;
  seedStore(dataDir, store);
  const ctx = startServer(3373, dataDir);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const st = (await api('/api/state')).json || {};
    ok(JSON.stringify((st.meetingsByRoom.chat || {}).order) === JSON.stringify(NEW_ORDER),
      '숨김이 저장된 저장소도 새 기본 순서로 시작', JSON.stringify((st.meetingsByRoom.chat || {}).order));
    ok(((st.meetingsByRoom.chat || {}).order || []).indexOf('muse') < 0, '숨긴 뮤즈는 기본 순서에 없음');
    const r = await send(api, 'POST', '/api/meeting', { action: 'start', room: 'chat', maxTurns: 2 });
    ok(r.status === 200 && r.json.meeting.nextAgentId === 'gemini',
      '회의 첫 차례는 제미나이', r.json && r.json.meeting && r.json.meeting.nextAgentId);
    await send(api, 'POST', '/api/meeting', { action: 'stop', room: 'chat' });
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 회의 기본 발언 순서 테스트');
  try {
    await migrateSuite();
    await hiddenSuite();
    await freshHiddenSuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
