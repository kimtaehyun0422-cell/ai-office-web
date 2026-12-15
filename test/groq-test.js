#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — Groq(그록 · GPT-OSS) 직원 테스트
 * 실행: node test/groq-test.js
 *
 * 1) lib/groq.js 단위 검사 (모킹된 fetch 로 주소·헤더·본문·오류 처리)
 * 2) 실제 서버 + 모의 Groq 서버로 자동 응답 검사
 *    - 키가 있을 때 그록이 자동 등록되고 연결됨으로 보이는지
 *    - @그록 / @groq / @all 멘션에 답하는지
 *    - 회의 차례에만 발언하는지
 *    - 기본 모델이 없으면 예비 모델(openai/gpt-oss-20b)로 재시도하는지
 *    - 429(무료 한도) 오류에도 서버가 살아 있는지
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
const Groq = require('../lib/groq.js');
const Nvidia = require('../lib/nvidia.js');
const Exaone = require('../lib/exaone.js');

const SERVER = path.join(__dirname, '..', 'server.js');
const GROQ_KEY = 'gsk-test-key';
const EXAONE_KEY = 'exaone-test-key';
const NVIDIA_KEY = 'nvapi-test-key';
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
  const dataDir = dataDirArg || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-groq-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      OFFICE_DATA: dataDir,
      GEMINI_API_KEY: '',
      EXAONE_API_KEY: '',
      NVIDIA_API_KEY: '',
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
    reasoning: '이건 추론 과정이라 답이 아닙니다.',
    fail: false,
    failStatus: 500,
    blockModel: '',
    blockStatus: 404,
    blockMessage: ''
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      let parsed = null;
      try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
      if (state.blockModel && parsed && parsed.model === state.blockModel) {
        res.writeHead(state.blockStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: state.blockMessage || ('model ' + state.blockModel + ' is not found'), type: 'invalid_request_error' } }));
        return;
      }
      if (state.fail) {
        res.writeHead(state.failStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'rate limit reached (모의 429)' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        model: parsed && parsed.model,
        choices: [{
          index: 0,
          message: { role: 'assistant', content: '\n\n' + state.reply + '\n', reasoning: state.reasoning },
          finish_reason: 'stop'
        }],
        usage: { prompt_tokens: 10, completion_tokens: 20, reasoning_tokens: 12 }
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
      state.reply = '모의 응답입니다.';
      state.blockModel = '';
      state.blockStatus = 404;
      state.blockMessage = '';
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

/* ------------------------------- 1) 단위 ------------------------------- */

async function groqUnitSuite() {
  console.log('\n[1] lib/groq.js 단위 검사');

  ok(Groq.API_BASE === 'https://api.groq.com/openai/v1', '기본 주소가 Groq OpenAI 호환 주소');
  ok(Groq.DEFAULT_MODEL === 'openai/gpt-oss-120b', '기본 모델 openai/gpt-oss-120b');
  ok(Groq.endpoint(Groq.API_BASE) === 'https://api.groq.com/openai/v1/chat/completions', '엔드포인트가 /chat/completions');
  ok(Groq.AGENT.id === 'groq' && Groq.AGENT.name === '그록', '직원 id/이름');
  ok(Groq.AGENT.role === 'Groq', '직원 역할 문구');
  ok(!!Groq.AGENT.emoji && /^#[0-9a-fA-F]{6}$/.test(Groq.AGENT.color), '이모지·색이 지정됨');

  const marker = { room: 'directive', sender: 'user', isAgent: false, text: '공지 문구 초안 좀 만들어 줘', senderName: '나', attachments: [{ name: '안내문.pdf', url: '/uploads/a.pdf' }] };
  const messages = Groq.buildMessages([marker], { limit: 12 });
  ok(messages.length === 1 && messages[0].role === 'user', '사용자 메시지는 user 역할');
  ok(/안내문\.pdf/.test(messages[0].content), '첨부는 파일 이름으로 전달');
  const withInstruction = Groq.appendInstruction(messages, '이제 답해 줘');
  ok(/이제 답해 줘/.test(withInstruction[withInstruction.length - 1].content), '마지막에 지시문이 붙음');

  const body = Groq.buildRequestBody({ chatMessages: [marker], instruction: '답해 줘', maxOutputTokens: 512, temperature: 0.5 });
  ok(body.model === 'openai/gpt-oss-120b', '요청 본문에 모델 이름');
  ok(body.messages[0].role === 'system' && body.messages[0].content.includes('그록'), '시스템 프롬프트가 첫 메시지이고 직원 이름이 들어감');
  ok(body.max_completion_tokens === 512, '출력 길이는 max_completion_tokens 로 전달');
  ok(body.max_tokens === undefined, '폐기된 max_tokens 는 보내지 않음');
  ok(body.temperature === 0.5 && body.top_p === 0.95 && body.stream === false, 'temperature·top_p·stream=false');
  ok(body.reasoning_effort === 'low', 'gpt-oss 계열에는 reasoning_effort=low');

  const llamaBody = Groq.buildRequestBody({ chatMessages: [marker], model: 'llama-3.3-70b-versatile' });
  ok(llamaBody.reasoning_effort === undefined, 'gpt-oss 가 아닌 모델에는 reasoning_effort 를 보내지 않음 (400 방지)');
  ok(Groq.supportsReasoningEffort('openai/gpt-oss-20b') === true && Groq.supportsReasoningEffort('qwen/qwen3-32b') === false,
    'reasoning_effort 지원 여부 판단');

  ok(Groq.extractText({ choices: [{ message: { content: ' 초안입니다. ', reasoning: '생각' } }] }) === '초안입니다.',
    'reasoning 필드는 빼고 content 만 사용');
  ok(Groq.extractText({ choices: [{ message: { content: '' } }] }) === '', '빈 답변은 빈 문자열');

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, async text() { return JSON.stringify({ choices: [{ message: { content: '좋습니다.' } }] }); } };
  };
  const client = Groq.createClient({ apiKey: GROQ_KEY, fetchImpl: mockFetch });
  const result = await client.generate({ chatMessages: [marker], instruction: '답해 줘' });
  ok(result.text === '좋습니다.', '응답 글자를 꺼냄');
  const call = calls[calls.length - 1];
  ok(call.url === 'https://api.groq.com/openai/v1/chat/completions', 'Groq 주소로 POST', call.url);
  ok(call.init.method === 'POST', 'POST 로 보냄');
  ok(call.init.headers.Authorization === 'Bearer ' + GROQ_KEY, 'Authorization: Bearer 헤더');
  ok(!String(call.url).includes(GROQ_KEY), '키를 주소에 넣지 않음');

  let threw = null;
  const failClient = Groq.createClient({
    apiKey: GROQ_KEY,
    fetchImpl: async () => ({ ok: false, status: 429, async text() { return JSON.stringify({ error: { message: 'rate limit reached' } }); } })
  });
  try {
    await failClient.generate({ chatMessages: [marker] });
  } catch (err) { threw = err; }
  ok(threw && threw.status === 429 && threw.rateLimited === true && /rate limit/.test(threw.message), '429 면 Error(status, rateLimited) 로 던짐');

  let noKey = null;
  try {
    await Groq.createClient({ apiKey: '', fetchImpl: mockFetch }).generate({ chatMessages: [marker] });
  } catch (err) { noKey = err; }
  ok(noKey && /GROQ_API_KEY/.test(noKey.message), '키가 없으면 부르지 않고 오류');
}

/* --------------------------- 2) 서버 통합 --------------------------- */

async function staffCount(api, room, senderId) {
  const r = await api('/api/messages?room=' + room + '&limit=200');
  const list = (r.json && r.json.messages) || [];
  return list.filter((m) => m.sender === senderId).length;
}

async function integrationSuite() {
  console.log('\n[2] 서버 통합 (모의 Groq · 포트 3354)');
  const mockGroq = await startMockOpenAI(3443, 'groq');
  const ctx = startServer(3354, {
    GROQ_API_KEY: GROQ_KEY,
    GROQ_API_URL: mockGroq.base + '/v1'
  });
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    /* ---- 직원 자동 등록 ---- */
    let r = await api('/api/state');
    const st = r.json || {};
    const ids = (st.agents || []).map((a) => a.id);
    ok(ids.length === 3 && ids.indexOf('groq') >= 0, '키가 있으면 피클AI·메타 뮤즈·그록 3명이 등록됨', ids.join(','));
    const groq = (st.agents || []).find((a) => a.id === 'groq');
    ok(groq && groq.name === '그록' && groq.role === 'Groq', '그록 이름/역할');
    ok(groq && groq.online === true && groq.status === '연결됨', '그록이 연결됨으로 보임');
    ok(st.office.groq.enabled === true && st.office.groq.model === 'openai/gpt-oss-120b', 'office.groq 상태');
    ok(JSON.stringify(st.meeting.order) === JSON.stringify(['groq', 'pickle', 'muse']),
      '회의 기본 순서는 그록 → 피클AI → 메타 뮤즈', JSON.stringify(st.meeting.order));

    /* ---- @그록 ---- */
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@그록 공지 문구 초안 부탁해', isAgent: false });
    ok(r.status === 200 && r.json.targets.indexOf('groq') >= 0, '@그록 멘션이 그록에게 전달됨', JSON.stringify(r.json.targets));
    const groqReply = await waitFor(async () => {
      const list = await api('/api/messages?room=directive&limit=50');
      return ((list.json && list.json.messages) || []).find((m) => m.sender === 'groq' && m.isAgent);
    }, 8000, 100);
    ok(!!groqReply, '그록이 자동으로 답장함', ctx.logs.join('').slice(-400));
    ok(groqReply && groqReply.text === '모의 응답입니다.', '앞뒤 공백을 빼고 답변만 올라감', groqReply && groqReply.text);

    const groqReq = mockGroq.state.requests[mockGroq.state.requests.length - 1];
    const groqBody = groqReq ? JSON.parse(groqReq.body) : {};
    ok(groqReq && groqReq.url === '/v1/chat/completions', '모의 Groq 서버가 /v1/chat/completions 로 받음', groqReq && groqReq.url);
    ok(groqReq && groqReq.headers.authorization === 'Bearer ' + GROQ_KEY, 'Bearer 키로 호출');
    ok(groqBody.model === 'openai/gpt-oss-120b', '기본 모델(openai/gpt-oss-120b)로 호출');
    ok(groqBody.reasoning_effort === 'low', 'reasoning_effort=low 로 호출');
    ok(typeof groqBody.max_completion_tokens === 'number', 'max_completion_tokens 로 출력 길이 전달');
    ok(JSON.stringify(groqBody.messages).includes('공지 문구 초안 부탁해'), '지시 내용이 맥락에 들어감');
    ok(!JSON.stringify(groqReply).includes('추론 과정'), 'reasoning 필드는 답변에 섞이지 않음');

    /* ---- @groq (id 로 부르기) ---- */
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@groq 이번엔 짧게 한 줄만', isAgent: false });
    ok(r.status === 200 && r.json.targets.indexOf('groq') >= 0, '@groq(id) 멘션이 그록에게 전달됨');

    /* ---- @all 에 그록도 포함 ---- */
    const beforeAll = await staffCount(api, 'directive', 'groq');
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@all 각자 한 줄씩', isAgent: false });
    ok(r.json.targets.indexOf('groq') >= 0, '@all 에 그록 몫이 생김');
    const allAnswered = await waitFor(async () => (await staffCount(api, 'directive', 'groq')) > beforeAll, 10000, 150);
    ok(!!allAnswered, '@all 에 그록이 답함');

    /* ---- 부르지 않으면 조용히 ---- */
    const reqBefore = mockGroq.state.requests.length;
    await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '뮤즈에게만 하는 지시' });
    await sleep(900);
    ok(mockGroq.state.requests.length === reqBefore, '부르지 않은 그록은 호출되지 않음');

    /* ---- 호칭·방 이름이 시스템 프롬프트에 ---- */
    await api('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userNickname: '대표님' }) });
    const nickMark = mockGroq.state.requests.length;
    await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'groq', text: '초안 하나만 더' });
    const nicknameReq = await waitFor(() => mockGroq.state.requests.length > nickMark
      ? mockGroq.state.requests[mockGroq.state.requests.length - 1] : null, 8000, 100);
    const nicknameSystem = nicknameReq ? (JSON.parse(nicknameReq.body).messages[0] || {}).content || '' : '';
    ok(nicknameSystem.includes('대표님'), '사용자 호칭이 시스템 프롬프트에 실림', nicknameSystem.slice(0, 120));
    ok(nicknameSystem.includes('비서실'), '방 이름도 시스템 프롬프트에 실림');

    /* ---- 회의: 제 차례에만 발언 ---- */
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 2, order: ['muse', 'groq'] });
    ok(r.status === 200 && r.json.meeting.nextAgentId === 'muse', '회의 시작 (첫 차례 muse)');
    r = await post(api, '/api/messages', { room: 'chat', sender: 'muse', text: '공지는 이렇게 정리하면 좋겠어요.', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'groq', 'muse 발언 후 그록 차례');
    const meetingDone = await waitFor(async () => {
      const s = await api('/api/state');
      return s.json.meetingsByRoom.chat.active === false ? s.json : null;
    }, 20000, 200);
    ok(!!meetingDone, '그록이 이어서 발언해 회의가 끝까지 진행됨', ctx.logs.join('').slice(-600));
    ok((await staffCount(api, 'chat', 'groq')) === 1, '회의에서 그록은 한 번만 발언');

    /* ---- 기본 모델이 없으면 예비 모델로 ---- */
    mockGroq.state.blockModel = 'openai/gpt-oss-120b';
    const beforeFallback = await staffCount(api, 'directive', 'groq');
    const mark = mockGroq.state.requests.length;
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'groq', text: '모델 교체 테스트' });
    const fallbackReply = await waitFor(async () => (await staffCount(api, 'directive', 'groq')) > beforeFallback, 10000, 150);
    ok(!!fallbackReply, '기본 모델이 없어도 예비 모델로 답장', ctx.logs.join('').slice(-400));
    const tried = mockGroq.state.requests.slice(mark).map((x) => JSON.parse(x.body).model);
    ok(tried[0] === 'openai/gpt-oss-120b' && tried.indexOf('openai/gpt-oss-20b') > 0,
      '기본 모델 → 예비 모델(openai/gpt-oss-20b) 순서로 시도', tried.join(' / '));
    r = await api('/api/state');
    ok(r.json.office.groq.model === 'openai/gpt-oss-20b' && r.json.office.groq.configuredModel === 'openai/gpt-oss-120b',
      '답한 모델이 상태에 반영됨 (설정값은 따로 보존)', JSON.stringify(r.json.office.groq));
    mockGroq.reset();

    /* ---- 429(무료 한도)에도 서버는 살아 있음 ---- */
    mockGroq.state.fail = true;
    mockGroq.state.failStatus = 429;
    const beforeErr = await staffCount(api, 'directive', 'groq');
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'groq', text: '한도 초과 상황' });
    ok(r.status === 200, '한도 오류가 나도 지시 전송은 200');
    await sleep(1200);
    const health = await api('/health');
    ok(health.status === 200 && health.json.ok === true, '한도 오류 뒤에도 서버가 살아 있음');
    ok((await staffCount(api, 'directive', 'groq')) === beforeErr, '한도 오류일 때는 메시지를 올리지 않음');
    ok(ctx.logs.join('').includes('그록 응답 실패'), '오류는 서버 로그에만 남김');
    mockGroq.reset();

    /* ---- 재시작해도 중복 등록 없음 ---- */
    const code = await stopServer(ctx.child);
    ok(code === 0, 'SIGTERM 으로 깔끔하게 종료됨');
    const ctx2 = startServer(3355, {
      GROQ_API_KEY: GROQ_KEY,
      GROQ_API_URL: mockGroq.base + '/v1'
    }, ctx.dataDir);
    const api2 = makeApi(ctx2.base);
    try {
      await waitForServer(ctx2.base, ctx2.child, ctx2.logs);
      r = await api2('/api/state');
      const ids2 = (r.json.agents || []).map((a) => a.id);
      ok(ids2.filter((x) => x === 'groq').length === 1, '재시작해도 그록이 한 명만 있음', ids2.join(','));
      ok(JSON.stringify(r.json.meeting.order) === JSON.stringify(['muse', 'groq']),
        '재시작해도 직접 고른 회의 순서를 건드리지 않음', JSON.stringify(r.json.meeting.order));
    } finally {
      const code2 = await stopServer(ctx2.child);
      ok(code2 === 0, '재시작한 서버도 깔끔하게 종료됨');
      fs.rmSync(ctx2.dataDir, { recursive: true, force: true });
    }
  } finally {
    try { await stopServer(ctx.child); } catch (_) { /* ignore */ }
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
    await mockGroq.close();
  }
}

/* --------------- 3) 기존 다섯 명 순서를 깨지 않는지 --------------- */

async function orderSuite() {
  console.log('\n[3] 기존 직원 순서 보존 (엑사원·엔비디아·그록 · 포트 3356)');
  const mockExaone = await startMockOpenAI(3444, 'exaone');
  const mockNvidia = await startMockOpenAI(3445, 'nvidia');
  const mockGroq = await startMockOpenAI(3446, 'groq');
  const ctx = startServer(3356, {
    EXAONE_API_KEY: EXAONE_KEY,
    EXAONE_API_URL: mockExaone.base + '/v1',
    NVIDIA_API_KEY: NVIDIA_KEY,
    NVIDIA_API_URL: mockNvidia.base + '/v1',
    GROQ_API_KEY: GROQ_KEY,
    GROQ_API_URL: mockGroq.base + '/v1'
  });
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const r = await api('/api/state');
    const ids = (r.json.agents || []).map((a) => a.id);
    ok(ids.length === 5 && ids.indexOf('groq') >= 0, '다섯 명(피클AI·메타 뮤즈·엑사원·엔비디아·그록)이 등록됨', ids.join(','));
    ok(JSON.stringify(r.json.meeting.order) === JSON.stringify(['groq', 'pickle', 'nvidia', 'exaone', 'muse']),
      '새 기본 순서(그록 → 피클AI → 엔비디아 → 엑사원)로 나오고 뮤즈는 맨 뒤',
      JSON.stringify(r.json.meeting.order));
    ok(Nvidia.DEFAULT_MODEL === 'nvidia/nemotron-3-ultra-550b-a55b' && Exaone.DEFAULT_MODEL === 'k-exaone_v2.5',
      '다른 직원의 기본 모델은 건드리지 않음');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
    await mockExaone.close();
    await mockNvidia.close();
    await mockGroq.close();
  }
}

/* --------------------- 4) 키가 없을 때 조용히 꺼짐 --------------------- */

async function noKeySuite() {
  console.log('\n[4] 키가 없을 때 (포트 3357)');
  const ctx = startServer(3357, { GROQ_API_KEY: '' });
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const r = await api('/api/state');
    const ids = (r.json.agents || []).map((a) => a.id);
    ok(ids.length === 2 && ids.indexOf('groq') < 0, '키가 없으면 기본 2명 그대로');
    ok(r.json.office.groq.enabled === false && r.json.office.groq.keyConfigured === false, '그록 상태: 키 미설정');
    ok(JSON.stringify(r.json.meeting.order) === JSON.stringify(['pickle', 'muse']), '회의 순서도 기존 그대로');

    const sent = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@그록 @groq 이것도 봐 줘' });
    ok(sent.status === 200 && sent.json.targets.indexOf('groq') < 0,
      '등록되지 않은 이름은 무시되고 기존 target 으로 감', JSON.stringify(sent.json.targets));
    await sleep(600);
    const health = await api('/health');
    ok(health.status === 200, '키가 없어도 서버는 정상');
    ok(!ctx.logs.join('').includes('응답 실패'), '키가 없으면 호출 시도도 없음');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 Groq(그록) 직원 테스트');
  try {
    await groqUnitSuite();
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
