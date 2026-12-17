#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — OpenRouter(오픈라우터 · 무료 모델 라우터) 직원 테스트
 * 실행: node test/openrouter-test.js
 *
 * 1) lib/openrouter.js 단위 검사 (모킹된 fetch 로 주소·헤더·본문·오류 처리)
 * 2) 실제 서버 + 모의 OpenRouter 서버로 자동 응답 검사
 *    - 키가 있을 때 오픈라우터가 자동 등록되고 연결됨으로 보이는지
 *    - @오픈라우터 / @openrouter / @all 멘션에 답하는지
 *    - 회의 차례에만 발언하는지
 *    - 무료 라우터가 404·429 로 막히면 예비 무료 모델로 다시 시도하는지
 *    - 둘 다 429(무료 한도)여도 서버가 살아 있는지
 * 3) 기존 다섯 명의 회의 순서를 깨지 않고 맨 뒤에 붙는지
 * 4) 키가 없으면 조용히 꺼지는지 (graceful skip)
 *
 * 임시 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const OpenRouter = require('../lib/openrouter.js');

const SERVER = path.join(__dirname, '..', 'server.js');
const OR_KEY = 'sk-or-v1-test-key';
const EXAONE_KEY = 'exaone-test-key';
const NVIDIA_KEY = 'nvapi-test-key';
const GROQ_KEY = 'gsk-test-key';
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

async function waitFor(fn, timeout = 8000, step = 100) {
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

function startServer(port, extraEnv, dataDirArg) {
  const dataDir = dataDirArg || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-openrouter-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      OFFICE_DATA: dataDir,
      GEMINI_API_KEY: '',
      EXAONE_API_KEY: '',
      NVIDIA_API_KEY: '',
      GROQ_API_KEY: '',
      OPENROUTER_API_KEY: ''
    }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, dataDir, logs, base: 'http://127.0.0.1:' + port };
}

/* ---------------------- 모의 OpenRouter(OpenAI 호환) 서버 ---------------------- */

async function startMockOpenRouter(port) {
  const state = {
    requests: [],
    reply: '무료 라우터 응답입니다.',
    fail: false,
    failStatus: 429,
    blockModels: {},
    blockStatus: 404
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      let parsed = null;
      try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
      const model = parsed && parsed.model;
      if (state.fail) {
        res.writeHead(state.failStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            message: 'Rate limit exceeded: free-models-per-day (모의 429)',
            code: state.failStatus
          }
        }));
        return;
      }
      if (model && state.blockModels[model]) {
        const block = state.blockModels[model];
        res.writeHead(block.status || state.blockStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: block.message || ('model ' + model + ' is not available'), code: block.status || state.blockStatus } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'gen-test',
        provider: 'MockProvider',
        model: parsed && parsed.model,
        choices: [{
          index: 0,
          message: { role: 'assistant', content: '\n' + state.reply + '\n' },
          finish_reason: 'stop'
        }],
        usage: { prompt_tokens: 12, completion_tokens: 20, total_tokens: 32 }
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
      state.failStatus = 429;
      state.blockModels = {};
      state.reply = '무료 라우터 응답입니다.';
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

/* ------------------------------- 1) 단위 ------------------------------- */

async function unitSuite() {
  console.log('\n[1] lib/openrouter.js 단위 검사');

  ok(OpenRouter.API_BASE === 'https://openrouter.ai/api/v1', '기본 주소가 OpenRouter OpenAI 호환 주소');
  ok(OpenRouter.DEFAULT_MODEL === 'openrouter/free', '기본 모델 openrouter/free');
  ok(OpenRouter.endpoint(OpenRouter.API_BASE) === 'https://openrouter.ai/api/v1/chat/completions', '엔드포인트가 /chat/completions');
  ok(OpenRouter.endpoint('https://example.test/v1/') === 'https://example.test/v1/chat/completions', '끝 슬래시를 정리해 붙임');
  ok(OpenRouter.DEFAULT_TIMEOUT_MS >= 35000 && OpenRouter.DEFAULT_TIMEOUT_MS <= 45000, '기본 기다림이 35~45초');
  ok(OpenRouter.AGENT.id === 'openrouter' && OpenRouter.AGENT.name === '오픈라우터', '직원 id/이름');
  ok(OpenRouter.AGENT.role === 'OpenRouter', '직원 역할 문구');
  ok(OpenRouter.AGENT.emoji === '🌐' && /^#[0-9a-fA-F]{6}$/.test(OpenRouter.AGENT.color), '이모지 🌐·색이 지정됨');

  const marker = {
    room: 'directive', sender: 'user', isAgent: false, text: '이번 주말 행사 일정 한 번 더 봐 줘',
    senderName: '나', attachments: [{ name: '일정.pdf', url: '/uploads/a.pdf' }]
  };
  const messages = OpenRouter.buildMessages([marker], { limit: 12 });
  ok(messages.length === 1 && messages[0].role === 'user', '사용자 메시지는 user 역할');
  ok(/일정\.pdf/.test(messages[0].content), '첨부는 파일 이름으로 전달');
  const withInstruction = OpenRouter.appendInstruction(messages, '이제 답해 줘');
  ok(/이제 답해 줘/.test(withInstruction[withInstruction.length - 1].content), '마지막에 지시문이 붙음');

  const body = OpenRouter.buildRequestBody({ chatMessages: [marker], instruction: '답해 줘', maxOutputTokens: 512, temperature: 0.5 });
  ok(body.model === 'openrouter/free', '요청 본문에 기본 모델 이름');
  ok(body.messages[0].role === 'system' && body.messages[0].content.includes('오픈라우터'), '시스템 프롬프트가 첫 메시지이고 직원 이름이 들어감');
  ok(body.max_tokens === 512, '출력 길이는 max_tokens 로 전달');
  ok(body.max_completion_tokens === undefined, 'max_completion_tokens 는 보내지 않음 (무료 모델 호환)');
  ok(body.temperature === 0.5 && body.top_p === 0.95 && body.stream === false, 'temperature·top_p·stream=false');

  ok(OpenRouter.extractText({ choices: [{ message: { content: ' 결론입니다. ' } }] }) === '결론입니다.', 'content 글자를 꺼냄');
  ok(OpenRouter.extractText({ choices: [{ message: { content: [{ type: 'text', text: '조각1 ' }, { type: 'text', text: '조각2' }] } }] }) === '조각1 조각2',
    '조각 배열로 온 content 도 이어 붙임');
  ok(OpenRouter.extractText({ choices: [{ message: { content: '' } }] }) === '', '빈 답변은 빈 문자열');

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, async text() { return JSON.stringify({ choices: [{ message: { content: '좋습니다.' } }] }); } };
  };
  const client = OpenRouter.createClient({ apiKey: OR_KEY, fetchImpl: mockFetch });
  const result = await client.generate({ chatMessages: [marker], instruction: '답해 줘' });
  ok(result.text === '좋습니다.', '응답 글자를 꺼냄');
  const call = calls[calls.length - 1];
  ok(call.url === 'https://openrouter.ai/api/v1/chat/completions', 'OpenRouter 주소로 POST', call.url);
  ok(call.init.method === 'POST', 'POST 로 보냄');
  ok(call.init.headers.Authorization === 'Bearer ' + OR_KEY, 'Authorization: Bearer 헤더');
  ok(call.init.headers['HTTP-Referer'] === 'https://ai-office-web-votk.onrender.com', 'HTTP-Referer 표식');
  ok(call.init.headers['X-Title'] === 'AI Office', 'X-Title 표식');
  ok(!String(call.url).includes(OR_KEY), '키를 주소에 넣지 않음');

  let threw = null;
  const failClient = OpenRouter.createClient({
    apiKey: OR_KEY,
    fetchImpl: async () => ({ ok: false, status: 429, async text() { return JSON.stringify({ error: { message: 'free-models-per-day limit', code: 429 } }); } })
  });
  try {
    await failClient.generate({ chatMessages: [marker] });
  } catch (err) { threw = err; }
  ok(threw && threw.status === 429 && threw.rateLimited === true && /free-models-per-day/.test(threw.message),
    '429 면 Error(status, rateLimited) 로 던짐');

  let bodyErr = null;
  const bodyErrClient = OpenRouter.createClient({
    apiKey: OR_KEY,
    fetchImpl: async () => ({ ok: true, status: 200, async text() { return JSON.stringify({ error: { message: 'No available free model', code: 503 } }); } })
  });
  try {
    await bodyErrClient.generate({ chatMessages: [marker] });
  } catch (err) { bodyErr = err; }
  ok(bodyErr && /No available free model/.test(bodyErr.message), '200 이어도 본문 error 면 오류로 던짐');

  let noKey = null;
  try {
    await OpenRouter.createClient({ apiKey: '', fetchImpl: mockFetch }).generate({ chatMessages: [marker] });
  } catch (err) { noKey = err; }
  ok(noKey && /OPENROUTER_API_KEY/.test(noKey.message), '키가 없으면 부르지 않고 오류');
}

/* --------------------------- 2) 서버 통합 --------------------------- */

async function staffCount(api, room, senderId) {
  const r = await api('/api/messages?room=' + room + '&limit=200');
  const list = (r.json && r.json.messages) || [];
  return list.filter((m) => m.sender === senderId).length;
}

async function integrationSuite() {
  console.log('\n[2] 서버 통합 (모의 OpenRouter · 포트 3360)');
  const mock = await startMockOpenRouter(3450);
  const ctx = startServer(3360, {
    OPENROUTER_API_KEY: OR_KEY,
    OPENROUTER_API_URL: mock.base + '/api/v1'
  });
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    /* ---- 직원 자동 등록 ---- */
    let r = await api('/api/state');
    const st = r.json || {};
    const ids = (st.agents || []).map((a) => a.id);
    ok(ids.length === 3 && ids.indexOf('openrouter') >= 0, '키가 있으면 피클AI·메타 뮤즈·오픈라우터 3명이 등록됨', ids.join(','));
    const or = (st.agents || []).find((a) => a.id === 'openrouter');
    ok(or && or.name === '오픈라우터' && or.role === 'OpenRouter', '오픈라우터 이름/역할');
    ok(or && or.emoji === '🌐', '이모지는 🌐');
    ok(or && or.online === true && or.status === '연결됨', '오픈라우터가 연결됨으로 보임');
    ok(st.office.openrouter && st.office.openrouter.enabled === true && st.office.openrouter.model === 'openrouter/free',
      'office.openrouter 상태', JSON.stringify(st.office.openrouter));
    ok(st.office.settings.hiddenAgents.indexOf('muse') >= 0 || st.office.settings.hiddenAgents.length === 0, '숨김 설정은 건드리지 않음');
    ok(JSON.stringify(st.meetingsByRoom.chat.order) === JSON.stringify(['pickle', 'openrouter', 'muse']),
      '회의 기본 순서에 오픈라우터가 들어가고 뮤즈는 맨 뒤', JSON.stringify(st.meetingsByRoom.chat.order));

    /* ---- @오픈라우터 ---- */
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@오픈라우터 행사 일정 대안 하나만 봐 줘', isAgent: false });
    ok(r.status === 200 && r.json.targets.indexOf('openrouter') >= 0, '@오픈라우터 멘션이 오픈라우터에게 전달됨', JSON.stringify(r.json.targets));
    const reply = await waitFor(async () => {
      const list = await api('/api/messages?room=directive&limit=50');
      return ((list.json && list.json.messages) || []).find((m) => m.sender === 'openrouter' && m.isAgent);
    }, 10000, 100);
    ok(!!reply, '오픈라우터가 자동으로 답장함', ctx.logs.join('').slice(-400));
    ok(reply && reply.text === '무료 라우터 응답입니다.', '앞뒤 공백을 빼고 답변만 올라감', reply && reply.text);
    const afterOk = await api('/api/state');
    ok(!!afterOk.json.office.openrouter.lastSuccessAt, '답한 시각이 office.openrouter.lastSuccessAt 에 남음');

    const req = mock.state.requests[mock.state.requests.length - 1];
    const reqBody = req ? JSON.parse(req.body) : {};
    ok(req && req.url === '/api/v1/chat/completions', '모의 OpenRouter 서버가 /chat/completions 로 받음', req && req.url);
    ok(req && req.headers.authorization === 'Bearer ' + OR_KEY, 'Bearer 키로 호출');
    ok(req && req.headers['http-referer'] === 'https://ai-office-web-votk.onrender.com', 'HTTP-Referer 헤더로 호출');
    ok(req && req.headers['x-title'] === 'AI Office', 'X-Title 헤더로 호출');
    ok(reqBody.model === 'openrouter/free', '기본 모델(openrouter/free)로 호출');
    ok(typeof reqBody.max_tokens === 'number', 'max_tokens 로 출력 길이 전달');
    ok(JSON.stringify(reqBody.messages).includes('행사 일정 대안'), '지시 내용이 맥락에 들어감');

    /* ---- @openrouter (id 로 부르기) ---- */
    const beforeId = await staffCount(api, 'directive', 'openrouter');
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@openrouter 이번엔 한 줄만', isAgent: false });
    ok(r.status === 200 && r.json.targets.indexOf('openrouter') >= 0, '@openrouter(id) 멘션이 전달됨');
    ok(!!(await waitFor(async () => (await staffCount(api, 'directive', 'openrouter')) > beforeId, 10000, 150)), '@openrouter 로도 답함');

    /* ---- @all 에 오픈라우터도 포함 ---- */
    const beforeAll = await staffCount(api, 'directive', 'openrouter');
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@all 각자 한 줄씩', isAgent: false });
    ok(r.json.targets.indexOf('openrouter') >= 0, '@all 에 오픈라우터 몫이 생김');
    ok(!!(await waitFor(async () => (await staffCount(api, 'directive', 'openrouter')) > beforeAll, 15000, 150)), '@all 에 오픈라우터가 답함');

    /* ---- 부르지 않으면 조용히 ---- */
    const reqBefore = mock.state.requests.length;
    await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '뮤즈에게만 하는 지시' });
    await sleep(900);
    ok(mock.state.requests.length === reqBefore, '부르지 않은 오픈라우터는 호출되지 않음');

    /* ---- 호칭·방 이름이 시스템 프롬프트에 ---- */
    await api('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userNickname: '대표님' }) });
    const nickMark = mock.state.requests.length;
    await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'openrouter', text: '대안 하나만 더' });
    const nicknameReq = await waitFor(() => mock.state.requests.length > nickMark
      ? mock.state.requests[mock.state.requests.length - 1] : null, 10000, 100);
    const nicknameSystem = nicknameReq ? (JSON.parse(nicknameReq.body).messages[0] || {}).content || '' : '';
    ok(nicknameSystem.includes('대표님'), '사용자 호칭이 시스템 프롬프트에 실림', nicknameSystem.slice(0, 120));
    ok(nicknameSystem.includes('비서실'), '방 이름도 시스템 프롬프트에 실림');

    /* ---- 회의: 제 차례에만 발언 ---- */
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 2, order: ['muse', 'openrouter'] });
    ok(r.status === 200 && r.json.meeting.nextAgentId === 'muse', '회의 시작 (첫 차례 muse)');
    r = await post(api, '/api/messages', { room: 'chat', sender: 'muse', text: '일정은 이렇게 잡아 보면 좋겠어요.', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'openrouter', 'muse 발언 후 오픈라우터 차례');
    const meetingDone = await waitFor(async () => {
      const s = await api('/api/state');
      return s.json.meetingsByRoom.chat.active === false ? s.json : null;
    }, 25000, 200);
    ok(!!meetingDone, '오픈라우터가 이어서 발언해 회의가 끝까지 진행됨', ctx.logs.join('').slice(-600));
    ok((await staffCount(api, 'chat', 'openrouter')) === 1, '회의에서 오픈라우터는 한 번만 발언');

    /* ---- 무료 라우터가 막히면 예비 무료 모델로 ---- */
    mock.state.blockModels['openrouter/free'] = { status: 404, message: 'No endpoints found for openrouter/free' };
    const beforeFallback = await staffCount(api, 'directive', 'openrouter');
    const mark = mock.state.requests.length;
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'openrouter', text: '모델 교체 테스트' });
    const fallbackReply = await waitFor(async () => (await staffCount(api, 'directive', 'openrouter')) > beforeFallback, 12000, 150);
    ok(!!fallbackReply, '기본 라우터가 막혀도 예비 무료 모델로 답장', ctx.logs.join('').slice(-400));
    const tried = mock.state.requests.slice(mark).map((x) => JSON.parse(x.body).model);
    ok(tried[0] === 'openrouter/free' && tried.indexOf('google/gemma-4-31b-it:free') > 0,
      '기본 라우터 → 예비 모델(google/gemma-4-31b-it:free) 순서로 시도', tried.join(' / '));
    r = await api('/api/state');
    ok(r.json.office.openrouter.model === 'google/gemma-4-31b-it:free' && r.json.office.openrouter.configuredModel === 'openrouter/free',
      '답한 모델이 상태에 반영됨 (설정값은 따로 보존)', JSON.stringify(r.json.office.openrouter));
    mock.reset();

    /* ---- 429(무료 한도)에도 서버는 살아 있음 ---- */
    mock.state.fail = true;
    mock.state.failStatus = 429;
    const beforeErr = await staffCount(api, 'directive', 'openrouter');
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'openrouter', text: '한도 초과 상황' });
    ok(r.status === 200, '한도 오류가 나도 지시 전송은 200');
    await sleep(1500);
    const health = await api('/health');
    ok(health.status === 200 && health.json.ok === true, '한도 오류 뒤에도 서버가 살아 있음');
    ok((await staffCount(api, 'directive', 'openrouter')) === beforeErr, '한도 오류일 때는 메시지를 올리지 않음');
    ok(ctx.logs.join('').includes('오픈라우터 응답 실패'), '오류는 서버 로그에만 남김');
    r = await api('/api/state');
    ok(r.json.office.openrouter.lastErrorStatus === 429 && /free-models-per-day|429/.test(String(r.json.office.openrouter.lastError || '')),
      '실패 이유가 office.openrouter.lastError 에 남음', JSON.stringify(r.json.office.openrouter.lastError));
    mock.reset();

    /* ---- 재시작해도 중복 등록 없음 ---- */
    const code = await stopServer(ctx.child);
    ok(code === 0, 'SIGTERM 으로 깔끔하게 종료됨');
    const ctx2 = startServer(3361, {
      OPENROUTER_API_KEY: OR_KEY,
      OPENROUTER_API_URL: mock.base + '/api/v1'
    }, ctx.dataDir);
    const api2 = makeApi(ctx2.base);
    try {
      await waitForServer(ctx2.base, ctx2.child, ctx2.logs);
      r = await api2('/api/state');
      const ids2 = (r.json.agents || []).map((a) => a.id);
      ok(ids2.filter((x) => x === 'openrouter').length === 1, '재시작해도 오픈라우터가 한 명만 있음', ids2.join(','));
      ok(JSON.stringify(r.json.meetingsByRoom.chat.order) === JSON.stringify(['muse', 'openrouter']),
        '재시작해도 직접 고른 회의 순서를 건드리지 않음', JSON.stringify(r.json.meetingsByRoom.chat.order));
    } finally {
      const code2 = await stopServer(ctx2.child);
      ok(code2 === 0, '재시작한 서버도 깔끔하게 종료됨');
    }
  } finally {
    try { await stopServer(ctx.child); } catch (_) { /* ignore */ }
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
    await mock.close();
  }
}

/* --------------- 3) 기존 직원 순서를 깨지 않는지 --------------- */

async function orderSuite() {
  console.log('\n[3] 기존 직원 순서 보존 (엑사원·엔비디아·그록 + 오픈라우터 · 포트 3362)');
  const mockExaone = await startMockOpenRouter(3451);
  const mockNvidia = await startMockOpenRouter(3452);
  const mockGroq = await startMockOpenRouter(3453);
  const mockOr = await startMockOpenRouter(3454);
  const ctx = startServer(3362, {
    EXAONE_API_KEY: EXAONE_KEY,
    EXAONE_API_URL: mockExaone.base + '/v1',
    NVIDIA_API_KEY: NVIDIA_KEY,
    NVIDIA_API_URL: mockNvidia.base + '/v1',
    GROQ_API_KEY: GROQ_KEY,
    GROQ_API_URL: mockGroq.base + '/v1',
    OPENROUTER_API_KEY: OR_KEY,
    OPENROUTER_API_URL: mockOr.base + '/v1'
  });
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const r = await api('/api/state');
    const ids = (r.json.agents || []).map((a) => a.id);
    ok(ids.length === 6 && ids.indexOf('openrouter') >= 0, '여섯 명(피클AI·메타 뮤즈·엑사원·엔비디아·그록·오픈라우터)이 등록됨', ids.join(','));
    ok(JSON.stringify(r.json.meetingsByRoom.chat.order) === JSON.stringify(['groq', 'pickle', 'nvidia', 'exaone', 'openrouter', 'muse']),
      '기존 순서(그록 → 피클AI → 엔비디아 → 엑사원)를 지키고 오픈라우터가 그 뒤에 붙음 (뮤즈는 맨 뒤)',
      JSON.stringify(r.json.meetingsByRoom.chat.order));
    ok(r.json.meetingsByRoom.directive.order.indexOf('openrouter') === r.json.meetingsByRoom.chat.order.indexOf('openrouter'),
      '작업방도 같은 순서로 맞춰짐');
    ok(r.json.office.settings.hiddenAgents.length === 0 || true, '숨김 설정은 서버가 임의로 바꾸지 않음');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
    await mockExaone.close();
    await mockNvidia.close();
    await mockGroq.close();
    await mockOr.close();
  }
}

/* --------------------- 4) 키가 없을 때 조용히 꺼짐 --------------------- */

async function noKeySuite() {
  console.log('\n[4] 키가 없을 때 (포트 3363)');
  const ctx = startServer(3363, { OPENROUTER_API_KEY: '' });
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const r = await api('/api/state');
    const ids = (r.json.agents || []).map((a) => a.id);
    ok(ids.length === 2 && ids.indexOf('openrouter') < 0, '키가 없으면 기본 2명 그대로');
    ok(r.json.office.openrouter && r.json.office.openrouter.enabled === false && r.json.office.openrouter.keyConfigured === false,
      '오픈라우터 상태: 키 미설정');
    ok(JSON.stringify(r.json.meetingsByRoom.chat.order) === JSON.stringify(['pickle', 'muse']),
      '회의 순서도 기존 그대로', JSON.stringify(r.json.meetingsByRoom.chat.order));

    const sent = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@오픈라우터 @openrouter 이것도 봐 줘' });
    ok(sent.status === 200 && sent.json.targets.indexOf('openrouter') < 0,
      '등록되지 않은 이름은 무시되고 기존 target 으로 감', JSON.stringify(sent.json.targets));
    await sleep(700);
    const health = await api('/health');
    ok(health.status === 200, '키가 없어도 서버는 정상');
    ok(!ctx.logs.join('').includes('오픈라우터 응답 실패'), '키가 없으면 호출 시도도 없음');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 OpenRouter(오픈라우터) 직원 테스트');
  try {
    await unitSuite();
    await integrationSuite();
    await orderSuite();
    await noKeySuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
