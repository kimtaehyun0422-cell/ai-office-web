#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — 회의 멈춤 방지 안전장치 테스트
 * 실행: node test/meeting-guard-test.js
 *
 * 검사하는 것
 *  1) 회의 시작 시 첫 차례가 서버가 운영하는 직원이면, 사용자가 @all 로 부르지 않아도
 *     바로 첫 발언을 시작하는지
 *     - 첫 차례가 사람이 맡는 직원(muse · pickle)이면 조용히 기다리는지
 *  2) 회의 중 API 오류·타임아웃·빈 응답이 나면
 *     - 방에 짧은 안내를 남기고 다음 차례로 넘어가는지
 *     - 다음 차례도 서버 직원이면 이어서 발언하는지
 *  3) 한 바퀴(order.length)번 연속 실패하면 회의를 자동으로 멈추는지 (무한 루프 방지)
 *     - API 호출 수가 한 바퀴를 넘지 않는지
 *  4) 누군가 성공적으로 발언하면 연속 실패 기록이 0으로 돌아가는지
 *     - 서버 직원이 성공한 경우 · 사람이 맡는 직원이 직접 발언한 경우
 *  5) 회의 밖(비서실 지시)의 실패는 기존처럼 조용히 로그만 남기는지
 *
 * 임시 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 * 모의 OpenAI 호환 서버를 띄워 실제 API 키 없이 검사합니다.
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'server.js');
const EXAONE_KEY = 'exaone-guard-key';
const NVIDIA_KEY = 'nvapi-guard-key';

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
    const res = await fetch(base + pathname, Object.assign({ signal: AbortSignal.timeout(8000) }, options));
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* not json */ }
    return { status: res.status, text, json };
  };
}

const post = (api, pathname, body) => api(pathname, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {})
});

async function waitFor(fn, timeout = 10000, step = 100) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (_) { /* retry */ }
    await sleep(step);
  }
  return null;
}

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

function startServer(port, extraEnv) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-guard-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      OFFICE_DATA: dataDir,
      GEMINI_API_KEY: '',
      GROQ_API_KEY: ''
    }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, dataDir, logs, base: 'http://127.0.0.1:' + port };
}

/* ---------------------- 모의 OpenAI 호환 API 서버 ---------------------- */

async function startMockOpenAI(port, name) {
  const state = {
    name,
    requests: [],
    reply: '모의 응답입니다.',
    fail: false,
    failStatus: 500
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      let parsed = null;
      try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
      if (state.fail) {
        res.writeHead(state.failStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: '모의 오류', type: 'server_error' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-guard',
        object: 'chat.completion',
        model: parsed && parsed.model,
        choices: [{
          index: 0,
          message: { role: 'assistant', content: '\n\n' + state.reply + '\n', reasoning_content: '추론 과정입니다.' },
          finish_reason: 'stop'
        }],
        usage: { prompt_tokens: 10, completion_tokens: 20, reasoning_tokens: 8 }
      }));
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    state,
    base: 'http://127.0.0.1:' + port,
    mark() { return state.requests.length; },
    since(mark) { return state.requests.slice(mark); },
    reset() {
      state.requests.length = 0;
      state.fail = false;
      state.reply = '모의 응답입니다.';
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

/* ------------------------------ 도우미 ------------------------------ */

async function roomMessages(api, room) {
  const r = await api('/api/messages?room=' + room + '&limit=200');
  return (r.json && r.json.messages) || [];
}

async function meetingOf(api, room) {
  const r = await api('/api/state');
  const list = (r.json && r.json.meetingsByRoom) || {};
  const mt = list[room];
  if (mt) return mt;
  return (r.json && r.json.meeting) || {};
}

const countSender = (list, id) => list.filter((m) => m.sender === id && m.isAgent).length;
const notices = (list) => list.filter((m) => m.system && /다음 차례로 넘깁니다/.test(m.text || ''));
const stopNotes = (list) => list.filter((m) => m.system && /연속 .*번 응답하지 못해/.test(m.text || ''));

/* ------------------------------ 1) 본 검사 ------------------------------ */

async function guardSuite() {
  console.log('\n[1] 회의 시작 첫 발언 · 실패 시 자동 넘김 (포트 3381)');
  const mockExaone = await startMockOpenAI(3481, 'exaone');
  const mockNvidia = await startMockOpenAI(3482, 'nvidia');
  const ctx = startServer(3381, {
    EXAONE_API_KEY: EXAONE_KEY,
    EXAONE_API_URL: mockExaone.base + '/v1',
    NVIDIA_API_KEY: NVIDIA_KEY,
    NVIDIA_API_URL: mockNvidia.base + '/v1'
  });
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const st = (await api('/api/state')).json || {};
    ok((st.agents || []).some((a) => a.id === 'exaone') && (st.agents || []).some((a) => a.id === 'nvidia'),
      '서버 직원 두 명(엑사원·엔비디아)이 등록됨');

    /* ---- A. 회의 시작 → 첫 차례 직원이 알아서 발언 ---- */
    mockExaone.reset();
    mockNvidia.reset();
    let r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 1, order: ['exaone', 'nvidia'] });
    ok(r.status === 200 && r.json.meeting.nextAgentId === 'exaone', '회의 시작 (첫 차례 엑사원)');
    const firstSpeech = await waitFor(async () => {
      const list = await roomMessages(api, 'chat');
      return list.find((m) => m.sender === 'exaone' && m.isAgent);
    }, 10000, 100);
    ok(!!firstSpeech, '사용자가 부르지 않아도 첫 차례 직원이 바로 발언함', ctx.logs.join('').slice(-400));
    ok(firstSpeech && firstSpeech.text === '모의 응답입니다.', '첫 발언 내용이 올바름', firstSpeech && firstSpeech.text);
    let mt = await meetingOf(api, 'chat');
    ok(mt.active === false && mt.turnCount === 1, '발언으로 최대 턴(1)을 채워 회의가 자동 종료됨',
      JSON.stringify({ active: mt.active, turnCount: mt.turnCount }));
    ok(mockExaone.mark() === 1, '첫 발언에 API를 한 번만 부름', String(mockExaone.mark()));

    /* ---- B. 첫 차례가 사람이 맡는 직원이면 자동 발언 없음 ---- */
    mockExaone.reset();
    mockNvidia.reset();
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 2, order: ['muse', 'exaone'] });
    ok(r.status === 200 && r.json.meeting.nextAgentId === 'muse', '회의 시작 (첫 차례 muse)');
    await sleep(900);
    const chatList = await roomMessages(api, 'chat');
    const beforeCount = chatList.length;
    ok(mockExaone.mark() === 0, '첫 차례가 사람 직원이면 서버 직원을 부르지 않음', String(mockExaone.mark()));
    ok((await meetingOf(api, 'chat')).nextAgentId === 'muse', '회의는 muse 차례로 그대로 대기');
    await post(api, '/api/meeting', { action: 'stop', room: 'chat' });

    /* ---- C. 응답 실패 → 안내 + 다음 차례(서버 직원)가 이어서 발언 ---- */
    mockExaone.reset();
    mockNvidia.reset();
    mockExaone.state.fail = true;
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 4, order: ['exaone', 'nvidia'] });
    ok(r.status === 200, '회의 시작 (엑사원이 실패하는 상황)');
    const ended = await waitFor(async () => {
      const s = await meetingOf(api, 'chat');
      return s.active === false ? s : null;
    }, 15000, 150);
    ok(!!ended, '실패가 있어도 회의가 끝까지 진행됨', ctx.logs.join('').slice(-600));
    const afterFail = (await roomMessages(api, 'chat')).slice(beforeCount);
    const failNotices = notices(afterFail);
    ok(failNotices.length === 2, '실패할 때마다 짧은 안내를 남김 (2번)', failNotices.map((m) => m.text).join(' | '));
    ok(failNotices.length > 0 && /엑사원/.test(failNotices[0].text) && /잠시 응답하지 않아/.test(failNotices[0].text),
      '안내 문구가 “⚠️ 엑사원이(가) 잠시 응답하지 않아 다음 차례로 넘깁니다.” 꼴',
      failNotices[0] && failNotices[0].text);
    ok(countSender(afterFail, 'nvidia') === 2, '다음 차례인 엔비디아가 두 번 이어서 발언함', String(countSender(afterFail, 'nvidia')));
    ok(countSender(afterFail, 'exaone') === 0, '실패한 엑사원 이름으로는 메시지를 올리지 않음');
    ok(afterFail.some((m) => m.system && /최대 4턴을 마쳐 회의가 자동 종료되었습니다/.test(m.text)) && ended.turnCount === 4,
      '최대 턴(4)까지 채워 정상 종료됨', String(ended && ended.turnCount));
    const endedReason = stopNotes(afterFail);
    ok(endedReason.length === 0, '연속 실패로 중단된 것이 아님');
    mockExaone.reset();
    mockNvidia.reset();

    /* ---- D. 빈 응답도 같은 처리 ---- */
    mockExaone.state.reply = '';
    const markEmpty = (await roomMessages(api, 'chat')).length;
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 2, order: ['exaone', 'nvidia'] });
    ok(r.status === 200, '회의 시작 (엑사원이 빈 답을 보내는 상황)');
    const emptyEnded = await waitFor(async () => {
      const s = await meetingOf(api, 'chat');
      return s.active === false ? s : null;
    }, 15000, 150);
    ok(!!emptyEnded, '빈 응답이 있어도 회의가 끝까지 진행됨', ctx.logs.join('').slice(-500));
    const afterEmpty = (await roomMessages(api, 'chat')).slice(markEmpty);
    const emptyNotices = notices(afterEmpty);
    ok(emptyNotices.length === 1 && /답을 비워 보내/.test(emptyNotices[0].text),
      '빈 응답이면 “답을 비워 보내 다음 차례로 넘깁니다” 안내', emptyNotices[0] && emptyNotices[0].text);
    ok(countSender(afterEmpty, 'exaone') === 0 && countSender(afterEmpty, 'nvidia') === 1,
      '빈 응답은 올리지 않고 다음 직원이 발언함',
      'exaone=' + countSender(afterEmpty, 'exaone') + ' nvidia=' + countSender(afterEmpty, 'nvidia'));
    ok(ctx.logs.join('').includes('응답이 비어 있어 건너뜁니다'), '빈 응답은 서버 로그에도 남김');
    mockExaone.reset();
    mockNvidia.reset();

    /* ---- E. 한 바퀴 연속 실패 → 자동 중단 (무한 루프 없음) ---- */
    mockExaone.state.fail = true;
    mockNvidia.state.fail = true;
    const markLoop = (await roomMessages(api, 'chat')).length;
    const reqExaone = mockExaone.mark();
    const reqNvidia = mockNvidia.mark();
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 20, order: ['exaone', 'nvidia'] });
    ok(r.status === 200, '회의 시작 (두 직원 모두 실패하는 상황, 최대 20턴)');
    const loopEnded = await waitFor(async () => {
      const s = await meetingOf(api, 'chat');
      return s.active === false ? s : null;
    }, 20000, 150);
    ok(!!loopEnded, '연속 실패로 회의가 멈춤 (끝나지 않고 도는 일 없음)', ctx.logs.join('').slice(-600));
    const afterLoop = (await roomMessages(api, 'chat')).slice(markLoop);
    const stopList = stopNotes(afterLoop);
    ok(stopList.length === 1 && /연속 2번 응답하지 못해 회의를 자동으로 멈췄습니다/.test(stopList[0].text),
      '한 바퀴(2명) 연속 실패하면 안내와 함께 회의를 자동 중단', stopList[0] && stopList[0].text);
    ok(notices(afterLoop).length === 1, '중단 직전 안내는 한 번만 남음', String(notices(afterLoop).length));
    ok(countSender(afterLoop, 'exaone') + countSender(afterLoop, 'nvidia') === 0, '실패한 직원 이름으로는 메시지가 없음');
    ok(mockExaone.mark() - reqExaone === 1 && mockNvidia.mark() - reqNvidia === 1,
      'API 호출이 한 바퀴(각 1회)에서 멈춤 — 무한 재시도 없음',
      'exaone=' + (mockExaone.mark() - reqExaone) + ' nvidia=' + (mockNvidia.mark() - reqNvidia));
    ok(loopEnded.turnCount === 1 && loopEnded.nextAgentId === null, '중단 뒤에는 남은 차례가 없음',
      JSON.stringify({ turnCount: loopEnded.turnCount, next: loopEnded.nextAgentId }));
    await sleep(600);
    ok(stopNotes((await roomMessages(api, 'chat')).slice(markLoop)).length === 1, '중단 뒤로 더 도는 일이 없음');
    mockExaone.reset();
    mockNvidia.reset();

    /* ---- F. 성공하면 연속 실패 기록이 0으로 ---- */
    mockExaone.state.fail = true;
    const markReset = (await roomMessages(api, 'chat')).length;
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 6, order: ['exaone', 'nvidia'] });
    ok(r.status === 200, '회의 시작 (엑사원만 실패, 최대 6턴)');
    const resetEnded = await waitFor(async () => {
      const s = await meetingOf(api, 'chat');
      return s.active === false ? s : null;
    }, 20000, 150);
    ok(!!resetEnded, '실패가 사이사이 있어도 회의가 최대 턴까지 진행됨', ctx.logs.join('').slice(-500));
    const afterReset = (await roomMessages(api, 'chat')).slice(markReset);
    ok(stopNotes(afterReset).length === 0, '성공이 끼어 있으므로 연속 실패로 멈추지 않음');
    ok(notices(afterReset).length === 3, '엑사원 차례마다 안내 (3번)', String(notices(afterReset).length));
    ok(countSender(afterReset, 'nvidia') === 3 && resetEnded.turnCount === 6,
      '엔비디아 3번 발언 + 엑사원 실패 3번으로 최대 턴(6)을 채움',
      'nvidia=' + countSender(afterReset, 'nvidia') + ' turnCount=' + resetEnded.turnCount);
    mockExaone.reset();
    mockNvidia.reset();

    /* ---- G. 사람 직원이 직접 발언하면 연속 실패 기록 초기화 ---- */
    mockExaone.state.fail = true;
    const markManual = (await roomMessages(api, 'chat')).length;
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 3, order: ['exaone', 'pickle'] });
    ok(r.status === 200, '회의 시작 (엑사원 실패 + 피클AI가 사람 대신 발언, 최대 3턴)');
    const firstFailNotice = await waitFor(async () => notices((await roomMessages(api, 'chat')).slice(markManual)).length >= 1, 10000, 100);
    ok(!!firstFailNotice, '엑사원 실패 → 안내 뒤 피클AI 차례로 넘어감');
    let mtNow = await meetingOf(api, 'chat');
    ok(mtNow.active === true && mtNow.nextAgentId === 'pickle', '다음 차례는 사람이 맡는 피클AI (자동 호출 없음)',
      JSON.stringify({ active: mtNow.active, next: mtNow.nextAgentId }));
    r = await post(api, '/api/messages', { room: 'chat', sender: 'pickle', text: '제가 이어서 정리할게요.', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'exaone', '피클AI 발언 뒤 다시 엑사원 차례');
    const manualEnded = await waitFor(async () => {
      const s = await meetingOf(api, 'chat');
      return s.active === false ? s : null;
    }, 10000, 150);
    ok(!!manualEnded, '피클AI가 발언해 실패 기록이 초기화되어 회의가 중단되지 않음', ctx.logs.join('').slice(-400));
    const afterManual = (await roomMessages(api, 'chat')).slice(markManual);
    ok(stopNotes(afterManual).length === 0, '연속 실패로 중단된 적 없음');
    ok(notices(afterManual).length === 2 && manualEnded.turnCount === 3,
      '엑사원 실패 2번 + 피클AI 발언 1번으로 최대 턴(3)을 채움',
      'notices=' + notices(afterManual).length + ' turnCount=' + manualEnded.turnCount);
    mockExaone.reset();
    mockNvidia.reset();

    /* ---- H. 회의 밖(비서실 지시)의 실패는 기존처럼 조용히 ---- */
    mockExaone.state.fail = true;
    const directiveBefore = await roomMessages(api, 'directive');
    const markDirective = directiveBefore.length;
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'exaone', text: '@exaone 오류 테스트' });
    ok(r.status === 200, '오류 상황에서도 지시 전송은 200');
    await sleep(1500);
    const afterDirective = (await roomMessages(api, 'directive')).slice(markDirective);
    ok(countSender(afterDirective, 'exaone') === 0, '실패하면 지시실에는 답을 올리지 않음');
    ok(afterDirective.every((m) => !m.system), '지시실에는 회의용 안내를 남기지 않음');
    ok(ctx.logs.join('').includes('엑사원 응답 실패'), '실패는 서버 로그에만 남김');
    ok((await api('/health')).status === 200, '실패 뒤에도 서버가 살아 있음');
    mockExaone.reset();

    /* ---- I. 회의를 시작한 방(작업방)에서도 똑같이 동작 ---- */
    r = await post(api, '/api/rooms', { name: '안전장치 시험방', emoji: '🧪' });
    const topicId = r.json.room.id;
    mockNvidia.state.fail = true;
    const markTopic = (await roomMessages(api, topicId)).length;
    r = await post(api, '/api/meeting', { action: 'start', room: topicId, maxTurns: 3, order: ['nvidia', 'exaone'] });
    ok(r.status === 200, '작업방에서 회의 시작');
    const topicEnded = await waitFor(async () => {
      const s = await meetingOf(api, topicId);
      return s.active === false ? s : null;
    }, 15000, 150);
    ok(!!topicEnded, '작업방에서도 실패 시 다음 차례로 넘어가 회의가 진행됨', ctx.logs.join('').slice(-400));
    const afterTopic = (await roomMessages(api, topicId)).slice(markTopic);
    const topicExaone = countSender(afterTopic, 'exaone');
    ok(notices(afterTopic).length === 2 && topicExaone >= 1 && topicEnded.turnCount === 3,
      '작업방에서도 안내 2번 + 엑사원 발언으로 최대 턴(3)을 채움',
      'notices=' + notices(afterTopic).length + ' exaone=' + topicExaone + ' turnCount=' + topicEnded.turnCount);
    mockNvidia.reset();

    /* ---- J. 서버 종료 로그에 치명 오류 없음 ---- */
    const code = await stopServer(ctx.child);
    ok(code === 0, 'SIGTERM 으로 깔끔하게 종료됨');
    ok(!/UnhandledPromiseRejection|TypeError/.test(ctx.logs.join('')), '테스트 동안 처리되지 않은 예외가 없음',
      ctx.logs.join('').slice(-300));
  } finally {
    try { await stopServer(ctx.child); } catch (_) { /* ignore */ }
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
    await mockExaone.close();
    await mockNvidia.close();
  }
}

/* ------------------------------ 2) 키가 없을 때 ------------------------------ */

async function noKeySuite() {
  console.log('\n[2] 키가 없을 때 회의 시작 (포트 3382)');
  const ctx = startServer(3382, { EXAONE_API_KEY: '', NVIDIA_API_KEY: '' });
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 2, order: ['pickle', 'muse'] });
    ok(r.status === 200 && r.json.meeting.nextAgentId === 'pickle', '키가 없어도 회의는 그대로 시작');
    await sleep(800);
    const mt = await meetingOf(api, 'chat');
    ok(mt.active === true && mt.turnCount === 0 && mt.nextAgentId === 'pickle',
      '서버 직원이 없으면 시작하자마자 대신 말하지 않음', JSON.stringify({ active: mt.active, turnCount: mt.turnCount }));
    ok(!ctx.logs.join('').includes('응답 실패'), '부르지도 않은 직원을 부르지 않음');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 회의 멈춤 방지 안전장치 테스트');
  try {
    await guardSuite();
    await noKeySuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
