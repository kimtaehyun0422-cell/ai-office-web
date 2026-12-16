#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — Google Gemini(제미나이) 직원 테스트
 * 실행: node test/gemini-test.js
 *
 * 1) lib/gemini.js 단위 검사 (모킹된 fetch 로 요청 형식·헤더·맥락 길이·오류 처리)
 * 2) 실제 서버를 임시 데이터 폴더 + 모의 Gemini 서버로 켜서 자동 응답 검사
 *    - x-goog-api-key 헤더 (Authorization: Bearer 를 쓰지 않는지)
 *    - GEMINI_API_KEY 가 있을 때 / 없을 때 분기
 *    - @제미나이 · @gemini · @all · target=gemini 트리거
 *    - 회의 차례일 때만 발언하고 턴이 넘어가는지, 무한 핑퐁이 없는지
 *    - Gemini 오류가 나도 서버가 살아 있는지
 *
 * 임시 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Gemini = require('../lib/gemini.js');

const SERVER = path.join(__dirname, '..', 'server.js');
const MODEL = 'gemini-2.5-flash';
const TEST_KEY = 'AQ.test-key-not-real';
// 시간 초과 검사를 빨리 돌리려고 테스트 서버만 3초로 낮춥니다. (실제 기본값 35초)
const TEST_TIMEOUT_MS = 3000;
const TEST_SLOW_MS = 3600;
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
    const res = await fetch(base + pathname, Object.assign({ signal: AbortSignal.timeout(5000) }, options));
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* not json */ }
    return { status: res.status, text, json };
  };
}

const post = (api, body) => api('/api/messages', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

async function waitFor(fn, timeout = 6000, step = 100) {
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
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null) throw new Error('서버가 일찍 종료되었습니다.\n' + logs.join(''));
    try {
      const res = await fetch(base + '/health', { signal: AbortSignal.timeout(1000) });
      if (res.status) return;
    } catch (_) { /* retry */ }
    await sleep(150);
  }
  throw new Error('서버가 6초 안에 응답하지 않았습니다.\n' + logs.join(''));
}

async function stopServer(child) {
  if (child.exitCode !== null) return child.exitCode;
  child.kill('SIGTERM');
  return new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} resolve(null); }, 4000);
    child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
}

function startServer(port, extraEnv, dataDir) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-gemini-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, { PORT: String(port), OFFICE_DATA: dir }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, dataDir: dir, logs, base: 'http://127.0.0.1:' + port };
}

/* ------------------------- 모의 Gemini API 서버 ------------------------- */

async function startMockGemini(port) {
  const state = {
    requests: [],
    reply: '모의 응답입니다.',
    fail: false,
    failStatus: 500,
    failOnce: false,
    // 시간 초과 재현용: slowOnce 는 첫 요청만, slowAll 은 전부 느리게 답합니다.
    slowOnce: false,
    slowAll: false,
    slowMs: 0,
    slowModel: '',
    blockModel: '',
    blockStatus: 404
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const slow = state.slowAll
        || state.slowOnce
        || (state.slowModel && req.url.includes('/models/' + state.slowModel + ':'));
      if (state.slowOnce) state.slowOnce = false;
      if (slow && state.slowMs) await sleep(state.slowMs);
      // 시간 초과로 클라이언트(fetch)가 끊긴 뒤에는 응답을 쓸 곳이 없습니다.
      if (res.writableEnded || res.destroyed) return;
      if (state.blockModel && req.url.includes('/models/' + state.blockModel + ':')) {
        res.writeHead(state.blockStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            code: state.blockStatus,
            message: 'models/' + state.blockModel + ' is not found for API version v1beta, or is not supported for generateContent.',
            status: 'NOT_FOUND'
          }
        }));
        return;
      }
      if (state.failOnce) {
        state.failOnce = false;
        res.writeHead(state.failStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: state.failStatus, message: '모의 오류 ' + state.failStatus, status: 'ERROR' } }));
        return;
      }
      if (state.fail) {
        res.writeHead(state.failStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: state.failStatus, message: '모의 오류', status: 'INTERNAL' } }));
        return;
      }
      const reply = typeof state.reply === 'function' ? state.reply(body) : state.reply;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: reply }] }, finishReason: 'STOP' }]
      }));
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    state,
    base: 'http://127.0.0.1:' + port,
    reset() {
      state.requests.length = 0;
      state.fail = false;
      state.failOnce = false;
      state.reply = '모의 응답입니다.';
      state.blockModel = '';
      state.slowOnce = false;
      state.slowAll = false;
      state.slowMs = 0;
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

/* ------------------------------ 1) 단위 검사 ------------------------------ */

async function unitSuite() {
  console.log('\n[1] lib/gemini.js 단위 검사 (fetch 모킹)');

  ok(Gemini.API_BASE === 'https://generativelanguage.googleapis.com/v1beta', '기본 주소가 Google 공식 v1beta');
  ok(Gemini.DEFAULT_MODEL === 'gemini-2.5-flash', '기본 모델이 gemini-2.5-flash');
  ok(Gemini.DEFAULT_TIMEOUT_MS === 35000, '기본 타임아웃이 35초 (2026-12-16 20초→35초)', String(Gemini.DEFAULT_TIMEOUT_MS));
  ok(Gemini.endpoint(Gemini.API_BASE, 'gemini-2.5-flash')
    === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    '엔드포인트가 generateContent 로 만들어짐');
  ok(Gemini.AGENT.id === 'gemini' && Gemini.AGENT.name === '제미나이' && Gemini.AGENT.role === 'Gemini',
    '자동 추가될 에이전트 정보(id/name/role)');
  ok(Gemini.AGENT.subtitle === '분석 · 아이디어' && Gemini.AGENT.emoji === '✨' && Gemini.AGENT.color === '#4285f4',
    '에이전트 subtitle/emoji/color');

  // fetch 모킹
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ candidates: [{ content: { parts: [{ text: ' 안녕하세요, 제미나이입니다. ' }] } }] });
      }
    };
  };

  const client = Gemini.createClient({ apiKey: TEST_KEY, model: MODEL, fetchImpl: mockFetch });
  const marker = { room: 'directive', sender: 'user', isAgent: false, text: '점심 후보 세 개만 골라 줘', senderName: '나' };
  const res = await client.generate({ messages: [marker], temperature: 0.5, maxOutputTokens: 300 });

  ok(res.text === '안녕하세요, 제미나이입니다.', 'extractText 로 글자만 꺼냄 (앞뒤 공백 제거)');
  const call = calls[calls.length - 1];
  ok(call.url === 'https://generativelanguage.googleapis.com/v1beta/models/' + MODEL + ':generateContent',
    'generate 가 generateContent 주소로 POST');
  ok(call.init.method === 'POST', 'POST 로 보냄');
  ok(call.init.headers['x-goog-api-key'] === TEST_KEY, 'x-goog-api-key 헤더로 키를 보냄');
  const headerKeys = Object.keys(call.init.headers).map((k) => k.toLowerCase());
  ok(!headerKeys.includes('authorization'), 'Authorization 헤더를 쓰지 않음 (AQ. 키는 400/401)');
  ok(!String(call.url).includes(TEST_KEY), '키를 주소(query)에 넣지 않음');

  const body = JSON.parse(call.init.body);
  ok(body.systemInstruction && body.systemInstruction.parts[0].text.includes('제미나이'), '시스템 프롬프트에 직원 역할이 담김');
  ok(Array.isArray(body.contents) && body.contents.length >= 1, 'contents 배열로 대화를 보냄');
  ok(body.contents[body.contents.length - 1].role === 'user', '마지막 턴이 user (답할 차례)');
  ok(body.contents.map((c) => c.parts[0].text).join('\n').includes('점심 후보 세 개만 골라 줘'), '지시 내용이 프롬프트에 들어감');
  ok(body.generationConfig.maxOutputTokens === 300, 'maxOutputTokens 가 전달됨');

  // 요청마다 모델 바꾸기 (모델이 단종됐을 때 예비 모델로 재시도할 때 씀)
  const swapped = await client.generate({ messages: [marker], model: 'gemini-3.5-flash-lite' });
  const swapCall = calls[calls.length - 1];
  ok(swapCall.url.endsWith('/models/gemini-3.5-flash-lite:generateContent'), '요청마다 모델을 바꿀 수 있음', swapCall.url);
  ok(swapped.model === 'gemini-3.5-flash-lite', '응답에 실제로 부른 모델이 담김');

  // 시간 초과는 err.timeout 표시를 달아 올립니다. (서버가 보고 예비 모델로 재시도)
  const hangClient = Gemini.createClient({
    apiKey: TEST_KEY,
    model: MODEL,
    timeoutMs: 80,
    fetchImpl: () => new Promise((resolve, reject) => {
      // AbortSignal.timeout 타이머는 unref 라서, 테스트에서는 직접 늦게 끊긴 오류를 보냅니다.
      setTimeout(() => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        reject(err);
      }, 150);
    })
  });
  let timeoutErr = null;
  try {
    await hangClient.generate({ messages: [marker] });
  } catch (err) {
    timeoutErr = err;
  }
  ok(timeoutErr && timeoutErr.timeout === true, '80ms 안에 응답이 없으면 err.timeout 으로 표시해 던짐', timeoutErr && timeoutErr.message);
  ok(timeoutErr && /시간 초과/.test(timeoutErr.message) && /80ms/.test(timeoutErr.message),
    '시간 초과 오류 문구에 기다린 시간이 들어감', timeoutErr && timeoutErr.message);
  ok(Gemini.isTimeoutError(timeoutErr) === true, 'isTimeoutError 가 시간 초과를 가려냄');
  ok(Gemini.isTimeoutError(new Error('모의 오류')) === false, '일반 오류는 시간 초과로 보지 않음');

  // 맥락 12개 제한
  const many = [];
  for (let i = 0; i < 30; i += 1) {
    many.push({ id: i + 1, room: 'chat', sender: i % 2 ? 'user' : 'muse', isAgent: i % 2 === 0, senderName: i % 2 ? '나' : '메타 뮤즈', text: '메시지 ' + i });
  }
  const contents = Gemini.buildContents(many, { limit: 12 });
  const joined = contents.map((c) => c.parts[0].text).join('\n');
  ok(!joined.includes('메시지 17'), '오래된 메시지는 맥락에서 빠짐');
  ok(joined.includes('메시지 18') && joined.includes('메시지 29'), '최근 12개(18~29)만 맥락에 들어감');
  const lines = joined.split('\n').filter((l) => l.startsWith('나:') || l.startsWith('메타 뮤즈:'));
  ok(lines.length === 12, '맥락은 최근 12개 메시지', 'lines=' + lines.length);
  let alternating = true;
  for (let i = 1; i < contents.length; i += 1) {
    if (contents[i].role === contents[i - 1].role) alternating = false;
  }
  ok(alternating, 'user / model 역할이 번갈아 나옴');
  ok(contents[0].role === 'user', '대화가 user 턴으로 시작함');

  // 첨부·시스템 메시지
  const withFiles = Gemini.buildContents([
    { isAgent: false, system: true, text: '회의를 시작합니다.', sender: 'system' },
    { isAgent: false, text: '이 사진 봐 주세요', attachments: [{ name: '메뉴.png', url: '/uploads/a.png' }] }
  ], { limit: 12 });
  ok(withFiles.map((c) => c.parts[0].text).join('\n').includes('[첨부: 메뉴.png]'), '첨부 파일 이름이 맥락에 표시됨');
  ok(withFiles.map((c) => c.parts[0].text).join('\n').includes('시스템: 회의를 시작합니다.'), '시스템 안내도 맥락에 들어감');

  // 빈 응답 / 안전 차단
  ok(Gemini.extractText({ candidates: [{ content: { parts: [{ text: '' }] } }] }) === '', '빈 응답은 빈 문자열');
  ok(Gemini.blockReason({ promptFeedback: { blockReason: 'SAFETY' } }) === 'SAFETY', '차단 이유를 읽어냄');

  // 오류 처리: 비 200 이면 throw
  let threw = null;
  const failClient = Gemini.createClient({
    apiKey: TEST_KEY,
    fetchImpl: async () => ({
      ok: false, status: 401,
      async text() { return JSON.stringify({ error: { message: 'API key not valid' } }); }
    })
  });
  try {
    await failClient.generate({ messages: [marker] });
  } catch (err) {
    threw = err;
  }
  ok(threw && threw.status === 401 && /API key not valid/.test(threw.message), '401 이면 Error(status) 로 던짐 (로그용)');

  // 키가 없으면 부르지 않음
  let noKeyErr = null;
  try {
    await Gemini.createClient({ apiKey: '', fetchImpl: mockFetch }).generate({ messages: [marker] });
  } catch (err) {
    noKeyErr = err;
  }
  ok(noKeyErr && /GEMINI_API_KEY/.test(noKeyErr.message), '키가 없으면 호출하지 않고 오류');
}

/* --------------------------- 2) 서버 통합 검사 --------------------------- */

async function geminiMessageCount(api, room) {
  const r = await api('/api/messages?room=' + room + '&limit=200');
  const list = (r.json && r.json.messages) || [];
  return list.filter((m) => m.sender === 'gemini').length;
}

async function integrationSuite() {
  console.log('\n[2] 서버 통합 (모의 Gemini · 포트 3321)');
  const mock = await startMockGemini(3421);
  const ctx = startServer(3321, {
    GEMINI_API_KEY: TEST_KEY,
    GEMINI_API_URL: mock.base + '/v1beta',
    GEMINI_MODEL: MODEL,
    GEMINI_TIMEOUT_MS: String(TEST_TIMEOUT_MS)
  });
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    /* ---- 에이전트 자동 추가 ---- */
    let r = await api('/api/state');
    const state = r.json || {};
    const gemini = (state.agents || []).find((a) => a.id === 'gemini');
    ok(r.status === 200 && state.agents.length === 3, '키가 있으면 서버 시작 시 에이전트가 3명이 됨', 'agents=' + (state.agents || []).length);
    ok(!!gemini, 'agents 목록에 gemini 가 자동 추가됨');
    ok(gemini && gemini.name === '제미나이' && gemini.role === 'Gemini' && gemini.subtitle === '분석 · 아이디어',
      '이름/역할/부제가 제미나이로 채워짐');
    ok(gemini && gemini.emoji === '✨' && gemini.color === '#4285f4', '이모지·색이 지정값');
    ok(gemini && gemini.online === true && gemini.status === '연결됨', '화면에서 연결됨(online) 으로 보임');
    ok(state.office && state.office.gemini && state.office.gemini.enabled === true
      && state.office.gemini.model === MODEL, '/api/state 에 gemini 활성 상태가 노출됨');
    ok(state.office && state.office.gemini && state.office.gemini.timeoutMs === TEST_TIMEOUT_MS,
      '/api/state 에 실제로 쓰는 타임아웃이 노출됨 (환경변수 값)', JSON.stringify(state.office && state.office.gemini));
    ok(JSON.stringify(state.meeting && state.meeting.order) === JSON.stringify(['gemini', 'pickle', 'muse']),
      '회의 기본 순서는 제미나이 → 피클AI → 메타 뮤즈 → 엔비디아 → 엑사원 (없는 직원은 빠짐)',
      JSON.stringify(state.meeting && state.meeting.order));

    /* ---- 1) target=gemini 지시 ---- */
    r = await post(api, { room: 'directive', sender: 'user', target: 'gemini', text: '오늘 할 일을 세 가지만 정리해 줘', isAgent: false });
    ok(r.status === 200 && r.json.targets[0] === 'gemini', '제미나이에게 1:1 지시 전송 → 200', r.text.slice(0, 200));
    const firstDirectiveId = r.json.message.id;

    const firstReply = await waitFor(async () => {
      const list = await api('/api/messages?room=directive&limit=50');
      return ((list.json && list.json.messages) || []).find((m) => m.sender === 'gemini' && m.isAgent);
    }, 6000, 100);
    ok(!!firstReply, '제미나이가 자동으로 답장함', ctx.logs.join('').slice(-500));
    ok(firstReply && firstReply.text === '모의 응답입니다.', '모의 응답 내용이 그대로 방에 올라감');
    ok(firstReply && firstReply.target === 'user', '지시실 답장의 대상은 사용자');
    ok(firstReply && firstReply.senderName === '제미나이', '발신자 이름이 제미나이');

    r = await api('/api/messages?room=directive&limit=50');
    const firstDirective = ((r.json && r.json.messages) || []).find((m) => m.id === firstDirectiveId);
    ok(firstDirective && firstDirective.read === true, '답장한 지시는 확인됨으로 표시됨');

    // 요청 형식 검증
    const req1 = mock.state.requests[mock.state.requests.length - 1];
    ok(!!req1, '모의 Gemini 서버가 요청을 받음');
    ok(req1 && req1.method === 'POST' && req1.url === '/v1beta/models/' + MODEL + ':generateContent',
      '네이티브 REST 주소로 호출함', req1 && req1.url);
    ok(req1 && req1.headers['x-goog-api-key'] === TEST_KEY, 'x-goog-api-key 헤더로 실제 키를 보냄');
    ok(req1 && !req1.headers.authorization, 'Authorization 헤더는 보내지 않음');
    const sentBody = req1 ? JSON.parse(req1.body) : {};
    const sentText = ((sentBody.contents || []).map((c) => c.parts.map((p) => p.text).join('\n')).join('\n'));
    ok(/오늘 할 일을 세 가지만 정리해 줘/.test(sentText), '맥락에 지시 내용이 들어감');
    ok(/나: 오늘 할 일/.test(sentText), '대화 맥락에 화자가 표시됨');
    ok(sentBody.systemInstruction && sentBody.systemInstruction.parts[0].text.includes('한국어'),
      '한국어 비서 톤 시스템 프롬프트가 실림');

    /* ---- 2) @제미나이 멘션 (target 은 다른 에이전트) ---- */
    let before = await geminiMessageCount(api, 'directive');
    r = await post(api, { room: 'directive', sender: 'user', target: 'muse', text: '@제미나이 이거 같이 봐줘', isAgent: false });
    ok(r.status === 200 && r.json.targets[0] === 'gemini', '@제미나이 멘션은 제미나이에게 전달됨');
    const mentionReply = await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 6000, 100);
    ok(!!mentionReply, '@제미나이 멘션에 자동 답장함');

    /* ---- 3) @gemini 멘션 ---- */
    before = await geminiMessageCount(api, 'directive');
    r = await post(api, { room: 'directive', sender: 'user', target: 'pickle', text: '@gemini 정리 좀 부탁해', isAgent: false });
    ok(r.status === 200 && r.json.targets[0] === 'gemini', '@gemini(id) 멘션도 제미나이에게 감');
    ok(!!(await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 6000, 100)), '@gemini 멘션에 자동 답장함');

    /* ---- 4) @all ---- */
    before = await geminiMessageCount(api, 'directive');
    r = await post(api, { room: 'directive', sender: 'user', target: 'muse', text: '@all 각자 한 줄씩 의견 주세요', isAgent: false });
    ok(r.status === 200 && r.json.targets.includes('gemini'), '@all 지시에 제미나이 몫도 생김');
    ok(!!(await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 6000, 100)), '@all 지시에도 자동 답장함');

    /* ---- 5) 다른 에이전트 지시에는 끼어들지 않음 ---- */
    const requestsBefore = mock.state.requests.length;
    before = await geminiMessageCount(api, 'directive');
    r = await post(api, { room: 'directive', sender: 'user', target: 'muse', text: '뮤즈에게만 하는 지시입니다', isAgent: false });
    ok(r.status === 200 && r.json.targets[0] === 'muse', '멘션 없는 지시는 원래 대상에게만 감');
    await sleep(900);
    ok(mock.state.requests.length === requestsBefore, '제미나이를 부르지 않은 지시에는 Gemini 를 호출하지 않음');
    ok((await geminiMessageCount(api, 'directive')) === before, '부르지 않은 지시에 답장하지 않음');

    /* ---- 6) 회의: 차례일 때만 발언하고 턴이 넘어감 ---- */
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 4, order: ['muse', 'gemini'] })
    });
    ok(r.status === 200 && r.json.meeting.active === true && r.json.meeting.nextAgentId === 'muse', '회의 시작 (첫 차례 muse)');

    r = await post(api, { room: 'chat', sender: 'muse', text: '점심 후보를 정리해 볼게요.', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'gemini', 'muse 발언 후 차례가 제미나이로 넘어감');

    const chatGemini = await waitFor(async () => {
      const list = await api('/api/messages?room=chat&limit=50');
      return ((list.json && list.json.messages) || []).find((m) => m.sender === 'gemini');
    }, 6000, 100);
    ok(!!chatGemini, '회의방에서 제 차례에 자동으로 발언함', ctx.logs.join('').slice(-500));
    r = await api('/api/state');
    ok(r.json.meeting.turnCount === 2 && r.json.meeting.nextAgentId === 'muse',
      '제미나이 발언 후 턴이 자연스럽게 넘어감 (다음 muse)',
      'turnCount=' + r.json.meeting.turnCount + ' next=' + r.json.meeting.nextAgentId);

    const meetingReq = mock.state.requests[mock.state.requests.length - 1];
    const meetingBody = meetingReq ? JSON.parse(meetingReq.body) : {};
    const meetingText = ((meetingBody.contents || []).map((c) => c.parts.map((p) => p.text).join('\n')).join('\n'));
    ok(/네 차례/.test(meetingText), '회의 발언 요청에 "네 차례" 지시가 들어감');
    ok(/메타 뮤즈: 점심 후보를 정리해 볼게요/.test(meetingText), '회의방 흐름(앞사람 발언)이 맥락에 들어감');

    // muse 발언 → 다시 제미나이 차례 → 발언 → 최대 턴으로 종료
    r = await post(api, { room: 'chat', sender: 'muse', text: '이번엔 제가 정리해서 올릴게요.', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'gemini', 'muse 발언 후 다시 제미나이 차례');
    const ended = await waitFor(async () => {
      const s = await api('/api/state');
      return s.json.meeting.active === false ? s.json : null;
    }, 8000, 100);
    ok(!!ended, '마지막 턴을 제미나이가 채우면 회의가 자동 종료됨', ctx.logs.join('').slice(-300));
    const chatCount = await geminiMessageCount(api, 'chat');
    ok(chatCount === 2, '회의에서 제미나이는 자기 차례에만 두 번 발언함', 'chat gemini messages=' + chatCount);

    /* ---- 7) 회의가 끝난 뒤 다른 에이전트 발언에 반응하지 않음 (무한 핑퐁 방지) ---- */
    const requestsAfterMeeting = mock.state.requests.length;
    r = await post(api, { room: 'chat', sender: 'muse', text: '회의 끝나고 남는 말입니다.', isAgent: true });
    ok(r.status === 200, '회의가 끝난 뒤 에이전트 발언은 그대로 올라감');
    await sleep(900);
    ok(mock.state.requests.length === requestsAfterMeeting, '회의 밖에서 다른 에이전트 발언에는 Gemini 를 부르지 않음');
    ok((await geminiMessageCount(api, 'chat')) === chatCount, '다른 에이전트와 무한 핑퐁하지 않음');

    /* ---- 8) 회의 밖 회의방에서 @제미나이 ---- */
    before = await geminiMessageCount(api, 'chat');
    r = await post(api, { room: 'chat', sender: 'user', text: '@all 회의방에서 한마디씩', isAgent: false });
    ok(r.status === 200 && r.json.messages.length === 1, '회의가 없을 때 회의방 @all 은 한 건으로 남음');
    ok(!!(await waitFor(async () => (await geminiMessageCount(api, 'chat')) > before, 6000, 100)),
      '회의가 없어도 회의방에서 부르면 답함');

    /* ---- 9) 기본 모델이 없으면 예비 모델로 답함 (모델 단종 대비) ---- */
    mock.state.blockModel = MODEL;
    before = await geminiMessageCount(api, 'directive');
    const reqMark = mock.state.requests.length;
    r = await post(api, { room: 'directive', sender: 'user', target: 'gemini', text: '모델 교체 테스트', isAgent: false });
    ok(r.status === 200, '모델 없음 상황에서도 지시 전송은 200');
    ok(!!(await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 8000, 100)),
      '기본 모델이 없어도 예비 모델로 답장함', ctx.logs.join('').slice(-400));
    const triedUrls = mock.state.requests.slice(reqMark).map((x) => x.url);
    ok(triedUrls.some((u) => u.includes('/models/' + MODEL + ':')), '먼저 설정된 모델을 시도함');
    ok(triedUrls.some((u) => u.includes('/models/gemini-3.5-flash-lite:')), '모델이 없으면 예비 모델로 다시 시도함', triedUrls.join(' / '));
    r = await api('/api/state');
    ok(r.json.office.gemini.model === 'gemini-3.5-flash-lite' && r.json.office.gemini.configuredModel === MODEL,
      '답한 모델이 상태에 반영됨 (설정값은 따로 보존)', JSON.stringify(r.json.office.gemini));

    mock.state.blockModel = '';
    before = await geminiMessageCount(api, 'directive');
    const reqMark2 = mock.state.requests.length;
    r = await post(api, { room: 'directive', sender: 'user', target: 'gemini', text: '한 번 더', isAgent: false });
    ok(!!(await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 6000, 100)), '예비 모델로도 답장함');
    const afterUrls = mock.state.requests.slice(reqMark2).map((x) => x.url);
    ok(afterUrls.every((u) => u.includes('/models/gemini-3.5-flash-lite:')),
      '한 번 성공한 모델을 기억해 다음부터 바로 씀', afterUrls.join(' / '));

    /* ---- 9-1) 첫 모델이 느려 시간 초과로 끊겨도 예비 모델로 답함 (2026-12-16 완화) ---- */
    mock.state.slowOnce = true;
    mock.state.slowMs = TEST_SLOW_MS;
    before = await geminiMessageCount(api, 'directive');
    const slowMark = mock.state.requests.length;
    r = await post(api, { room: 'directive', sender: 'user', target: 'gemini', text: '느린 모델 테스트', isAgent: false });
    const slowReply = await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 15000, 150);
    ok(!!slowReply, '첫 모델이 시간 초과로 끊겨도 예비 모델로 답장함', ctx.logs.join('').slice(-400));
    const slowTried = mock.state.requests.slice(slowMark).map((x) => x.url);
    ok(slowTried.length === 2, '시간 초과 뒤 예비 모델을 한 번 더 시도함', slowTried.join(' / '));
    ok(slowTried.length === 2 && slowTried[0] !== slowTried[1], '두 번째 시도는 다른 모델로 감', slowTried.join(' / '));
    ok(/시간 초과/.test(ctx.logs.join('')) && ctx.logs.join('').includes('다음 모델을 시도합니다'),
      '시간 초과를 로그에 남기고 예비 모델로 넘어감');
    r = await api('/api/state');
    ok(r.json.office.gemini.model === 'gemini-flash-latest',
      '시간 초과 뒤 답한 예비 모델이 상태에 반영됨', JSON.stringify(r.json.office.gemini));

    /* ---- 9-2) 예비 모델까지 시간 초과면 한 번에서 멈춤 (전체 대기 시간 보호) ---- */
    mock.state.slowAll = true;
    mock.state.slowMs = TEST_SLOW_MS;
    before = await geminiMessageCount(api, 'directive');
    const allSlowMark = mock.state.requests.length;
    r = await post(api, { room: 'directive', sender: 'user', target: 'gemini', text: '둘 다 느린 모델 테스트', isAgent: false });
    const noReply = await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 9000, 150);
    ok(noReply === null, '예비 모델까지 시간 초과면 답을 올리지 않고 그 턴을 포기함');
    ok(mock.state.requests.length - allSlowMark === 2,
      '시간 초과 재시도는 한 번까지만 (대기 시간이 무한정 늘지 않음)', String(mock.state.requests.length - allSlowMark));
    mock.state.slowAll = false;

    /* ---- 9-3) 429(분당 한도)도 예비 모델로 답함 ---- */
    mock.state.failOnce = true;
    mock.state.failStatus = 429;
    before = await geminiMessageCount(api, 'directive');
    const rateMark = mock.state.requests.length;
    r = await post(api, { room: 'directive', sender: 'user', target: 'gemini', text: '분당 한도 테스트', isAgent: false });
    const rateReply = await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 10000, 150);
    ok(!!rateReply, '429(분당 한도)도 예비 모델로 한 번 더 시도해 답장함', ctx.logs.join('').slice(-400));
    ok(mock.state.requests.length - rateMark === 2, '429 는 예비 모델 한 번 더', String(mock.state.requests.length - rateMark));
    mock.state.failStatus = 500;

    /* ---- 10) Gemini 오류에도 서버는 살아 있음 ---- */
    mock.state.fail = true;
    before = await geminiMessageCount(api, 'directive');
    r = await post(api, { room: 'directive', sender: 'user', target: 'gemini', text: '오류 상황 테스트', isAgent: false });
    ok(r.status === 200, 'Gemini 가 오류를 내도 지시 전송 자체는 200');
    await sleep(1200);
    r = await api('/health');
    ok(r.status === 200 && r.json.ok === true, 'Gemini 오류 후에도 서버가 살아 있음 (/health 200)');
    ok((await geminiMessageCount(api, 'directive')) === before, '오류일 때는 아무 메시지도 올리지 않음');
    ok(ctx.logs.join('').includes('제미나이 응답 실패'), '오류는 서버 로그에만 남김');

    mock.state.fail = false;
    before = await geminiMessageCount(api, 'directive');
    r = await post(api, { room: 'directive', sender: 'user', target: 'gemini', text: '다시 해 볼까요', isAgent: false });
    ok(!!(await waitFor(async () => (await geminiMessageCount(api, 'directive')) > before, 6000, 100)),
      '오류 뒤에도 다시 답장이 됨 (큐가 막히지 않음)');

    /* ---- 10) 재시작해도 에이전트가 유지되고 중복 추가되지 않음 ---- */
    const code = await stopServer(ctx.child);
    ok(code === 0, 'SIGTERM 으로 서버가 깔끔하게 종료됨', 'exit code: ' + code);

    const ctx2 = startServer(3321, {
      GEMINI_API_KEY: TEST_KEY,
      GEMINI_API_URL: mock.base + '/v1beta',
      GEMINI_MODEL: MODEL,
      GEMINI_TIMEOUT_MS: String(TEST_TIMEOUT_MS)
    }, ctx.dataDir);
    try {
      await waitForServer(ctx2.base, ctx2.child, ctx2.logs);
      r = await makeApi(ctx2.base)('/api/state');
      const ids = (r.json.agents || []).map((a) => a.id);
      ok(r.json.agents.length === 3 && ids.filter((id) => id === 'gemini').length === 1,
        '재시작해도 gemini 가 중복 없이 한 명만 있음', ids.join(','));
    } finally {
      const code2 = await stopServer(ctx2.child);
      ok(code2 === 0, '재시작한 서버도 깔끔하게 종료됨', 'exit code: ' + code2);
    }
  } finally {
    try { await stopServer(ctx.child); } catch (_) { /* ignore */ }
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
    await mock.close();
  }
}

/* ---------------------- 3) 키가 없을 때 기존 동작 유지 ---------------------- */

async function noKeySuite() {
  console.log('\n[3] GEMINI_API_KEY 가 없을 때 (포트 3322)');
  const ctx = startServer(3322, { GEMINI_API_KEY: '' });
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    let r = await api('/api/state');
    ok(r.status === 200 && r.json.agents.length === 2, '키가 없으면 기본 에이전트 2명 그대로');
    ok(!(r.json.agents || []).some((a) => a.id === 'gemini'), 'gemini 에이전트가 생기지 않음');
    ok(r.json.office.gemini.enabled === false, '/api/state 의 gemini 활성 상태가 false');

    r = await post(api, { room: 'directive', sender: 'user', target: 'muse', text: '@제미나이 이것도 봐 줘', isAgent: false });
    ok(r.status === 200 && r.json.targets[0] === 'muse', '등록되지 않은 @제미나이는 무시되고 기존 target 으로 감');

    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 2, order: ['muse', 'pickle'] })
    });
    ok(r.status === 200 && r.json.meeting.active === true, '키가 없어도 회의는 기존대로 동작');

    await sleep(500);
    r = await api('/health');
    ok(r.status === 200, '키가 없어도 서버가 정상');
    ok(!ctx.logs.join('').includes('제미나이 응답 실패'), '키가 없으면 Gemini 호출 시도도 없음');
  } finally {
    const code = await stopServer(ctx.child);
    ok(code === 0, '키 없는 서버도 깔끔하게 종료됨', 'exit code: ' + code);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 Gemini(제미나이) 테스트');
  try {
    await unitSuite();
    await integrationSuite();
    await noKeySuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
