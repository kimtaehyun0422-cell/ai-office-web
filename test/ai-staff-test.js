#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — 엑사원(K-EXAONE) · 엔비디아(NVIDIA NIM) 직원 테스트
 * 실행: node test/ai-staff-test.js
 *
 * 1) lib/exaone.js · lib/nvidia.js 단위 검사 (모킹된 fetch 로 주소·헤더·본문·오류 처리)
 * 2) 실제 서버 + 모의 OpenAI 호환 서버로 자동 응답 검사
 *    - 키가 있을 때 직원이 자동 등록되고 연결됨으로 보이는지
 *    - @엑사원 / @exaone / @nvidia / @all 멘션에 답하는지
 *    - 회의 차례에만 발언하고, 서버 직원끼리 이어서 발언하는지
 *    - 업무 분담판 역할과 사용자 호칭이 시스템 프롬프트에 실리는지
 *    - 모델이 없으면 예비 모델로 재시도하는지
 *    - 키가 없으면 조용히 꺼지는지 (graceful skip)
 *
 * 임시 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Exaone = require('../lib/exaone.js');
const Nvidia = require('../lib/nvidia.js');

const SERVER = path.join(__dirname, '..', 'server.js');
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
  const dataDir = dataDirArg || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-staff-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port), OFFICE_DATA: dataDir, GEMINI_API_KEY: '', GROQ_API_KEY: ''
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
        res.end(JSON.stringify({ error: { message: '모의 오류' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        model: parsed && parsed.model,
        choices: [{
          index: 0,
          message: { role: 'assistant', content: '\n\n' + state.reply + '\n', reasoning_content: state.reasoning },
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
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

/* ------------------------------- 1) 단위 ------------------------------- */

async function exaoneUnitSuite() {
  console.log('\n[1] lib/exaone.js 단위 검사');

  ok(Exaone.API_BASE === 'https://api.exaone.ai/v1', '기본 주소가 EXAONE API Platform');
  ok(Exaone.DEFAULT_MODEL === 'k-exaone_v2.5', '기본 모델 k-exaone_v2.5');
  ok(Exaone.DEFAULT_TIMEOUT_MS === 90000, '기본 타임아웃이 90초 (2026-12-16 60초→90초)', String(Exaone.DEFAULT_TIMEOUT_MS));
  ok(Exaone.endpoint(Exaone.API_BASE) === 'https://api.exaone.ai/v1/chat/completions', '엔드포인트가 /chat/completions');
  ok(Exaone.AGENT.id === 'exaone' && Exaone.AGENT.name === '엑사원', '직원 id/이름');
  ok(Exaone.AGENT.role === '한국어 특화 · 실무 다듬기', '직원 역할 문구');
  ok(!!Exaone.AGENT.emoji && /^#[0-9a-fA-F]{6}$/.test(Exaone.AGENT.color), '이모지·색이 지정됨');

  const marker = { room: 'directive', sender: 'user', isAgent: false, text: '보고서 문장 좀 다듬어 줘', senderName: '나', attachments: [{ name: '초안.hwp', url: '/uploads/a.hwp' }] };
  const messages = Exaone.buildMessages([marker], { limit: 12 });
  ok(messages.length === 1 && messages[0].role === 'user', '사용자 메시지는 user 역할');
  ok(/초안\.hwp/.test(messages[0].content), '텍스트 전용 모델이라 첨부는 파일 이름으로만 전달');
  const withInstruction = Exaone.appendInstruction(messages, '이제 답해 줘');
  ok(/이제 답해 줘/.test(withInstruction[withInstruction.length - 1].content), '마지막에 지시문이 붙음');

  const body = Exaone.buildRequestBody({ chatMessages: [marker], instruction: '답해 줘', maxOutputTokens: 512 });
  ok(body.model === 'k-exaone_v2.5', '요청 본문에 모델 이름');
  ok(body.messages[0].role === 'system', '시스템 프롬프트가 첫 메시지');
  ok(body.messages[0].content.includes('엑사원'), '시스템 프롬프트에 직원 이름');
  ok(body.max_tokens === 512, 'max_tokens 가 전달됨');
  ok(body.reasoning_effort === 'low', '빠른 응답을 위해 reasoning_effort=low');
  ok(body.stream === false, 'stream=false');

  ok(Exaone.extractText({ choices: [{ message: { content: ' 답변 ', reasoning_content: '생각' } }] }) === '답변',
    'reasoning_content 는 빼고 content 만 사용');
  ok(Exaone.extractText({ choices: [{ message: { content: '' } }] }) === '', '빈 답변은 빈 문자열');

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, async text() { return JSON.stringify({ choices: [{ message: { content: '좋습니다.' } }] }); } };
  };
  const client = Exaone.createClient({ apiKey: EXAONE_KEY, fetchImpl: mockFetch });
  const result = await client.generate({ chatMessages: [marker], instruction: '답해 줘' });
  ok(result.text === '좋습니다.', '응답 글자를 꺼냄');
  const call = calls[calls.length - 1];
  ok(call.url === 'https://api.exaone.ai/v1/chat/completions', 'EXAONE 주소로 POST', call.url);
  ok(call.init.method === 'POST', 'POST 로 보냄');
  ok(call.init.headers.Authorization === 'Bearer ' + EXAONE_KEY, 'Authorization: Bearer 헤더');
  ok(!String(call.url).includes(EXAONE_KEY), '키를 주소에 넣지 않음');

  let threw = null;
  const failClient = Exaone.createClient({
    apiKey: EXAONE_KEY,
    fetchImpl: async () => ({ ok: false, status: 401, async text() { return JSON.stringify({ error: { message: 'invalid api key' } }); } })
  });
  try {
    await failClient.generate({ chatMessages: [marker] });
  } catch (err) { threw = err; }
  ok(threw && threw.status === 401 && /invalid api key/.test(threw.message), '401 이면 Error(status) 로 던짐');

  let noKey = null;
  try {
    await Exaone.createClient({ apiKey: '', fetchImpl: mockFetch }).generate({ chatMessages: [marker] });
  } catch (err) { noKey = err; }
  ok(noKey && /EXAONE_API_KEY/.test(noKey.message), '키가 없으면 부르지 않고 오류');

  // 추론이 길어 시간 초과로 끊기면 err.timeout 을 달아 올립니다. (로그·예비 모델 판단용)
  const hangClient = Exaone.createClient({
    apiKey: EXAONE_KEY,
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
    await hangClient.generate({ chatMessages: [marker] });
  } catch (err) { timeoutErr = err; }
  ok(timeoutErr && timeoutErr.timeout === true && /시간 초과/.test(timeoutErr.message),
    '80ms 안에 응답이 없으면 err.timeout 으로 표시해 던짐', timeoutErr && timeoutErr.message);
  ok(Exaone.isTimeoutError(timeoutErr) === true && Exaone.isTimeoutError(new Error('모의 오류')) === false,
    'isTimeoutError 가 시간 초과만 가려냄');
}

async function nvidiaUnitSuite() {
  console.log('\n[2] lib/nvidia.js 단위 검사');

  ok(Nvidia.API_BASE === 'https://integrate.api.nvidia.com/v1', '기본 주소가 NVIDIA NIM');
  ok(Nvidia.DEFAULT_MODEL === 'nvidia/nemotron-3-ultra-550b-a55b', '기본 모델 nvidia/nemotron-3-ultra-550b-a55b');
  ok(Nvidia.endpoint(Nvidia.API_BASE) === 'https://integrate.api.nvidia.com/v1/chat/completions', '엔드포인트가 /chat/completions');
  ok(Nvidia.AGENT.id === 'nvidia' && Nvidia.AGENT.name === '엔비디아', '직원 id/이름');
  ok(Nvidia.AGENT.role === '오픈모델 · 다각도 분석', '직원 역할 문구');
  ok(!!Nvidia.AGENT.emoji && /^#[0-9a-fA-F]{6}$/.test(Nvidia.AGENT.color), '이모지·색이 지정됨');

  const marker = { room: 'chat', sender: 'user', isAgent: false, text: '이 계획의 위험을 짚어 줘', senderName: '나' };
  const body = Nvidia.buildRequestBody({ chatMessages: [marker], instruction: '답해 줘', maxOutputTokens: 256, temperature: 0.5 });
  ok(body.messages[0].role === 'system' && body.messages[0].content.includes('엔비디아'), '시스템 프롬프트에 직원 이름');
  ok(/이 계획의 위험/.test(body.messages[body.messages.length - 1].content), '대화 맥락이 들어감');
  ok(body.max_tokens === 256 && body.temperature === 0.5, 'max_tokens·temperature 전달');
  ok(body.reasoning_effort === undefined, 'NVIDIA 에는 EXAONE 전용 옵션을 보내지 않음');

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, async text() { return JSON.stringify({ choices: [{ message: { content: '위험은 두 가지입니다.' } }] }); } };
  };
  const client = Nvidia.createClient({ apiKey: NVIDIA_KEY, fetchImpl: mockFetch });
  const result = await client.generate({ chatMessages: [marker], instruction: '답해 줘' });
  ok(result.text === '위험은 두 가지입니다.', '응답 글자를 꺼냄');
  const call = calls[calls.length - 1];
  ok(call.url === 'https://integrate.api.nvidia.com/v1/chat/completions', 'NVIDIA 주소로 POST', call.url);
  ok(call.init.headers.Authorization === 'Bearer ' + NVIDIA_KEY, 'Authorization: Bearer 헤더');

  let threw = null;
  const failClient = Nvidia.createClient({
    apiKey: NVIDIA_KEY,
    fetchImpl: async () => ({ ok: false, status: 429, async text() { return JSON.stringify({ error: { message: 'rate limited' } }); } })
  });
  try { await failClient.generate({ chatMessages: [marker] }); } catch (err) { threw = err; }
  ok(threw && threw.status === 429, '429 면 Error(status) 로 던짐');

  let noKey = null;
  try { await Nvidia.createClient({ apiKey: '', fetchImpl: mockFetch }).generate({ chatMessages: [marker] }); } catch (err) { noKey = err; }
  ok(noKey && /NVIDIA_API_KEY/.test(noKey.message), '키가 없으면 부르지 않고 오류');
}

/* --------------------------- 3) 서버 통합 --------------------------- */

async function staffCount(api, room, senderId) {
  const r = await api('/api/messages?room=' + room + '&limit=200');
  const list = (r.json && r.json.messages) || [];
  return list.filter((m) => m.sender === senderId).length;
}

async function integrationSuite() {
  console.log('\n[3] 서버 통합 (모의 EXAONE·NVIDIA · 포트 3351)');
  const mockExaone = await startMockOpenAI(3441, 'exaone');
  const mockNvidia = await startMockOpenAI(3442, 'nvidia');
  const ctx = startServer(3351, {
    EXAONE_API_KEY: EXAONE_KEY,
    EXAONE_API_URL: mockExaone.base + '/v1',
    NVIDIA_API_KEY: NVIDIA_KEY,
    NVIDIA_API_URL: mockNvidia.base + '/v1'
  });
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    /* ---- 직원 자동 등록 ---- */
    let r = await api('/api/state');
    const st = r.json || {};
    const ids = (st.agents || []).map((a) => a.id);
    ok(ids.length === 4 && ids.indexOf('exaone') >= 0 && ids.indexOf('nvidia') >= 0,
      '키가 있으면 5인 체제 중 4명(피클AI·메타 뮤즈·엑사원·엔비디아)이 등록됨', ids.join(','));
    const exaone = (st.agents || []).find((a) => a.id === 'exaone');
    const nvidia = (st.agents || []).find((a) => a.id === 'nvidia');
    ok(exaone && exaone.name === '엑사원' && exaone.role === '한국어 특화 · 실무 다듬기', '엑사원 이름/역할');
    ok(nvidia && nvidia.name === '엔비디아' && nvidia.role === '오픈모델 · 다각도 분석', '엔비디아 이름/역할');
    ok(exaone && exaone.online === true && exaone.status === '연결됨', '엑사원이 연결됨으로 보임');
    ok(st.office.exaone.enabled === true && st.office.exaone.model === 'k-exaone_v2.5', 'office.exaone 상태');
    ok(st.office.exaone.timeoutMs === 90000, '엑사원은 90초까지 기다림 (2026-12-16 60초→90초)', String(st.office.exaone.timeoutMs));
    ok(st.office.nvidia.enabled === true && st.office.nvidia.model === 'nvidia/nemotron-3-ultra-550b-a55b', 'office.nvidia 상태');
    ok(JSON.stringify(st.meeting.order) === JSON.stringify(['pickle', 'nvidia', 'exaone', 'muse']),
      '회의 기본 순서는 제미나이 → 그록 → 피클AI → 엔비디아 → 엑사원 (없는 직원은 빠지고, 뮤즈는 맨 뒤)',
      JSON.stringify(st.meeting.order));

    /* ---- @엑사원 ---- */
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@엑사원 이 보고서 다듬어 줘', isAgent: false });
    ok(r.status === 200 && r.json.targets.indexOf('exaone') >= 0, '@엑사원 멘션이 엑사원에게 전달됨', JSON.stringify(r.json.targets));
    const exaoneReply = await waitFor(async () => {
      const list = await api('/api/messages?room=directive&limit=50');
      return ((list.json && list.json.messages) || []).find((m) => m.sender === 'exaone' && m.isAgent);
    }, 8000, 100);
    ok(!!exaoneReply, '엑사원이 자동으로 답장함', ctx.logs.join('').slice(-400));
    ok(exaoneReply && exaoneReply.text === '모의 응답입니다.', '앞뒤 공백을 빼고 답변만 올라감', exaoneReply && exaoneReply.text);

    const exaoneReq = mockExaone.state.requests[mockExaone.state.requests.length - 1];
    const exaoneBody = exaoneReq ? JSON.parse(exaoneReq.body) : {};
    ok(exaoneReq && exaoneReq.url === '/v1/chat/completions', '모의 EXAONE 서버가 /v1/chat/completions 로 받음', exaoneReq && exaoneReq.url);
    ok(exaoneReq && exaoneReq.headers.authorization === 'Bearer ' + EXAONE_KEY, 'Bearer 키로 호출');
    ok(exaoneBody.model === 'k-exaone_v2.5', 'k-exaone_v2.5 모델로 호출');
    ok(JSON.stringify(exaoneBody.messages).includes('이 보고서 다듬어 줘'), '지시 내용이 맥락에 들어감');
    ok(exaoneBody.reasoning_effort === 'low', 'reasoning_effort=low 로 호출');
    ok(!JSON.stringify(exaoneReply).includes('추론 과정'), 'reasoning_content 는 답변에 섞이지 않음');

    /* ---- @nvidia (id 로 부르기) ---- */
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@nvidia 이 계획 반대 의견도 줘', isAgent: false });
    ok(r.status === 200 && r.json.targets.indexOf('nvidia') >= 0, '@nvidia 멘션이 엔비디아에게 전달됨');
    const nvidiaReply = await waitFor(async () => {
      const list = await api('/api/messages?room=directive&limit=50');
      return ((list.json && list.json.messages) || []).find((m) => m.sender === 'nvidia');
    }, 8000, 100);
    ok(!!nvidiaReply, '엔비디아가 자동으로 답장함', ctx.logs.join('').slice(-400));
    const nvidiaReq = mockNvidia.state.requests[mockNvidia.state.requests.length - 1];
    const nvidiaBody = nvidiaReq ? JSON.parse(nvidiaReq.body) : {};
    ok(nvidiaBody.model === 'nvidia/nemotron-3-ultra-550b-a55b', '기본 모델로 호출');
    ok(nvidiaReq && nvidiaReq.headers.authorization === 'Bearer ' + NVIDIA_KEY, 'NVIDIA 키로 호출');

    /* ---- @all 은 두 직원 모두 ---- */
    let beforeEx = await staffCount(api, 'directive', 'exaone');
    let beforeNv = await staffCount(api, 'directive', 'nvidia');
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@all 각자 한 줄씩', isAgent: false });
    ok(r.json.targets.indexOf('exaone') >= 0 && r.json.targets.indexOf('nvidia') >= 0, '@all 에 두 직원 몫이 생김');
    const both = await waitFor(async () => {
      const a = await staffCount(api, 'directive', 'exaone');
      const b = await staffCount(api, 'directive', 'nvidia');
      return a > beforeEx && b > beforeNv;
    }, 10000, 150);
    ok(!!both, '@all 에 두 직원이 모두 답함');

    /* ---- 부르지 않으면 조용히 ---- */
    const reqBefore = mockExaone.state.requests.length + mockNvidia.state.requests.length;
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '뮤즈에게만 하는 지시', isAgent: false });
    await sleep(900);
    ok(mockExaone.state.requests.length + mockNvidia.state.requests.length === reqBefore, '부르지 않은 직원은 호출되지 않음');

    /* ---- 업무 분담판 + 호칭이 시스템 프롬프트에 ---- */
    r = await post(api, '/api/rooms', { name: '오키나와 여행', emoji: '🏝' });
    const topicId = r.json.room.id;
    await api('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userNickname: '대표님' }) });
    await api('/api/rooms/' + topicId + '/assignments', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'exaone', role: '일정표 문장 다듬기', note: '항공권 먼저' })
    });
    await post(api, '/api/messages', { room: topicId, sender: 'user', text: '@엑사원 일정표 문장 좀 다듬어 줘' });
    const topicReply = await waitFor(async () => {
      const list = await api('/api/messages?room=' + topicId + '&limit=50');
      return ((list.json && list.json.messages) || []).find((m) => m.sender === 'exaone');
    }, 8000, 100);
    ok(!!topicReply, '작업방에서도 @엑사원 이 답함', ctx.logs.join('').slice(-300));
    const topicReq = mockExaone.state.requests[mockExaone.state.requests.length - 1];
    const topicSystem = topicReq ? (JSON.parse(topicReq.body).messages[0] || {}).content || '' : '';
    ok(topicSystem.includes('대표님'), '사용자 호칭이 시스템 프롬프트에 실림', topicSystem.slice(0, 120));
    ok(topicSystem.includes('일정표 문장 다듬기') && topicSystem.includes('항공권 먼저'), '이 방의 담당 역할·메모가 시스템 프롬프트에 실림', topicSystem.slice(0, 200));
    ok(topicSystem.includes('오키나와 여행'), '방 이름도 시스템 프롬프트에 실림');

    /* ---- 회의: 차례에만, 서버 직원끼리 이어서 ---- */
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 3, order: ['muse', 'exaone', 'nvidia'] });
    ok(r.status === 200 && r.json.meeting.nextAgentId === 'muse', '회의 시작 (첫 차례 muse)');
    r = await post(api, '/api/messages', { room: 'chat', sender: 'muse', text: '일정 초안부터 볼게요.', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'exaone', 'muse 발언 후 엑사원 차례');

    const meetingDone = await waitFor(async () => {
      const s = await api('/api/state');
      return s.json.meetingsByRoom.chat.active === false ? s.json : null;
    }, 20000, 200);
    ok(!!meetingDone, '엑사원 → 엔비디아가 이어서 발언해 회의가 끝까지 진행됨', ctx.logs.join('').slice(-600));
    const chatEx = await staffCount(api, 'chat', 'exaone');
    const chatNv = await staffCount(api, 'chat', 'nvidia');
    ok(chatEx === 1 && chatNv === 1, '회의에서 각자 한 번씩만 발언', 'exaone=' + chatEx + ' nvidia=' + chatNv);

    /* ---- 모델이 없으면 예비 모델로 ---- */
    mockExaone.state.blockModel = 'k-exaone_v2.5';
    const beforeFallback = await staffCount(api, 'directive', 'exaone');
    const mark = mockExaone.state.requests.length;
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'exaone', text: '모델 교체 테스트' });
    const fallbackReply = await waitFor(async () => (await staffCount(api, 'directive', 'exaone')) > beforeFallback, 10000, 150);
    ok(!!fallbackReply, '기본 모델이 없어도 예비 모델로 답장');
    const tried = mockExaone.state.requests.slice(mark).map((x) => JSON.parse(x.body).model);
    ok(tried[0] === 'k-exaone_v2.5' && tried.some((m) => m === 'k-exaone'), 'k-exaone_v2.5 → k-exaone 순서로 시도', tried.join(' / '));
    r = await api('/api/state');
    ok(r.json.office.exaone.model === 'k-exaone' && r.json.office.exaone.configuredModel === 'k-exaone_v2.5',
      '답한 모델이 상태에 반영됨 (설정값은 따로 보존)', JSON.stringify(r.json.office.exaone));
    mockExaone.state.blockModel = '';

    /* ---- 기본 모델이 DEGRADED(일시 장애) 400 이어도 예비 모델로 ---- */
    mockNvidia.state.blockModel = Nvidia.DEFAULT_MODEL;
    mockNvidia.state.blockStatus = 400;
    mockNvidia.state.blockMessage = "Function id '9fd8dea3': DEGRADED function cannot be invoked";
    const beforeDegraded = await staffCount(api, 'directive', 'nvidia');
    const degMark = mockNvidia.state.requests.length;
    const degLogFrom = ctx.logs.join('').length;
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'nvidia', text: '일시 장애 테스트' });
    const degradedReply = await waitFor(async () => (await staffCount(api, 'directive', 'nvidia')) > beforeDegraded, 10000, 150);
    ok(!!degradedReply, 'DEGRADED 400 이어도 예비 모델로 답장', ctx.logs.join('').slice(-400));
    const degTried = mockNvidia.state.requests.slice(degMark).map((x) => JSON.parse(x.body).model);
    ok(degTried[0] === Nvidia.DEFAULT_MODEL && degTried.length > 1 && degTried.indexOf(Nvidia.DEFAULT_MODEL) === 0,
      '기본 모델 DEGRADED → 예비 모델로 다시 시도', degTried.join(' / '));
    ok(ctx.logs.join('').slice(degLogFrom).includes('다음 모델을 시도합니다'), '일시 장애는 서버 로그에 남김');
    mockNvidia.state.blockModel = '';
    mockNvidia.state.blockStatus = 404;
    mockNvidia.state.blockMessage = '';

    /* ---- 오류에도 서버는 살아 있음 ---- */
    mockNvidia.state.fail = true;
    const beforeErr = await staffCount(api, 'directive', 'nvidia');
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'nvidia', text: '오류 상황' });
    ok(r.status === 200, '오류가 나도 지시 전송은 200');
    await sleep(1200);
    const health = await api('/health');
    ok(health.status === 200 && health.json.ok === true, '오류 뒤에도 서버가 살아 있음');
    ok((await staffCount(api, 'directive', 'nvidia')) === beforeErr, '오류일 때는 메시지를 올리지 않음');
    ok(ctx.logs.join('').includes('엔비디아 응답 실패'), '오류는 서버 로그에만 남김');
    mockNvidia.state.fail = false;

    /* ---- 재시작해도 중복 등록 없음 ---- */
    const code = await stopServer(ctx.child);
    ok(code === 0, 'SIGTERM 으로 깔끔하게 종료됨');
    const ctx2 = startServer(3352, {
      EXAONE_API_KEY: EXAONE_KEY,
      EXAONE_API_URL: mockExaone.base + '/v1',
      NVIDIA_API_KEY: NVIDIA_KEY,
      NVIDIA_API_URL: mockNvidia.base + '/v1'
    }, ctx.dataDir);
    const api2 = makeApi(ctx2.base);
    try {
      await waitForServer(ctx2.base, ctx2.child, ctx2.logs);
      r = await api2('/api/state');
      const ids2 = (r.json.agents || []).map((a) => a.id);
      ok(ids2.filter((x) => x === 'exaone').length === 1 && ids2.filter((x) => x === 'nvidia').length === 1,
        '재시작해도 두 직원이 한 명씩만 있음', ids2.join(','));
      r = await api2('/api/rooms');
      ok(r.json.rooms.length === 3, '재시작해도 작업방이 유지됨');
    } finally {
      const code2 = await stopServer(ctx2.child);
      ok(code2 === 0, '재시작한 서버도 깔끔하게 종료됨');
      fs.rmSync(ctx2.dataDir, { recursive: true, force: true });
    }
  } finally {
    try { await stopServer(ctx.child); } catch (_) { /* ignore */ }
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
    await mockExaone.close();
    await mockNvidia.close();
  }
}

/* --------------------- 4) 키가 없을 때 조용히 꺼짐 --------------------- */

async function noKeySuite() {
  console.log('\n[4] 키가 없을 때 (포트 3353)');
  const ctx = startServer(3353, { EXAONE_API_KEY: '', NVIDIA_API_KEY: '' });
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const r = await api('/api/state');
    const ids = (r.json.agents || []).map((a) => a.id);
    ok(ids.length === 2 && ids.indexOf('exaone') < 0 && ids.indexOf('nvidia') < 0, '키가 없으면 기본 2명 그대로');
    ok(r.json.office.exaone.enabled === false && r.json.office.exaone.keyConfigured === false, '엑사원 상태: 키 미설정');
    ok(r.json.office.nvidia.enabled === false && r.json.office.nvidia.keyConfigured === false, '엔비디아 상태: 키 미설정');

    const sent = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@엑사원 @엔비디아 이것도 봐 줘' });
    ok(sent.status === 200 && sent.json.targets.indexOf('exaone') < 0 && sent.json.targets.indexOf('nvidia') < 0,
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
  console.log('AI 오피스 엑사원 · 엔비디아 직원 테스트');
  try {
    await exaoneUnitSuite();
    await nvidiaUnitSuite();
    await integrationSuite();
    await noKeySuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
