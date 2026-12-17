#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — AI 원팀(/api/team-run) 테스트
 * 실행: node test/team-run-test.js
 *
 * 1) 편성 규칙: 일의 성격(아이디어·수치·구조·종합)에 따라 2~5명을 고르는지
 * 2) 실행: 다섯 직원을 병렬로 부르고, 역할 프롬프트가 서로 다른지, 실패해도 나머지가 살아 있는지
 * 3) 비동기 실행(async:true → jobId → GET ?job=...)
 * 4) 잘못된 입력(빈 task·모르는 직원·팀장 투입·뮤즈)
 * 5) 키가 하나도 없을 때 503
 * 6) 오피스 대화(지시실·회의방)는 건드리지 않는지
 *
 * 임시 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'server.js');
const GEMINI_KEY = 'gemini-test-key';
const EXAONE_KEY = 'exaone-test-key';
const NVIDIA_KEY = 'nvapi-test-key';
const GROQ_KEY = 'gsk-test-key';
const OPENROUTER_KEY = 'sk-or-test-key';
const REPLY_DELAY_MS = 250;
// 시간 초과 검사를 빨리 돌리려고 테스트 서버만 1.5초로 낮춥니다. (실제 기본값 35초)
const TEAM_TIMEOUT_MS = 1500;
const TEAM_SLOW_MS = 1800;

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
    const res = await fetch(base + pathname, Object.assign({ signal: AbortSignal.timeout(20000) }, options));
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

async function waitFor(fn, timeout = 15000, step = 100) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return value;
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
  const dataDir = dataDirArg || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-team-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      OFFICE_DATA: dataDir,
      OFFICE_KEY: '',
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

/* ---------------------- 모의 직원 API 서버 (OpenAI 호환) ---------------------- */

// 최종안(팀장 검수) 요청에 돌려줄 기본 JSON — 테스트에서 갈아 끼웁니다.
const DEFAULT_FINAL_REPLY = JSON.stringify({
  summary: '가족여행은 예약 → 예산 확인 순서로 진행합니다.',
  consensus: ['항공·숙소는 오늘 예약', '예산은 확인 필요'],
  steps: [
    { when: 'today', text: '항공권 후보 3개 비교하기' },
    { when: 'later', text: '숙소 예약하고 일정표 정리' }
  ],
  needsToolWork: []
});

function systemTextOfParsed(parsed) {
  if (!parsed) return '';
  const instruction = parsed.systemInstruction || parsed.system_instruction;
  if (instruction) return String((instruction.parts || []).map((p) => p.text).join(''));
  const sys = (parsed.messages || []).find((m) => m.role === 'system');
  return sys ? String(sys.content || '') : '';
}

async function startMockOpenAI(port, name, reply) {
  const state = {
    name,
    reply: reply || (name + ' 몫의 답입니다.'),
    finalReply: DEFAULT_FINAL_REPLY,
    delayMs: REPLY_DELAY_MS,
    fail: false,
    failStatus: 500,
    failOnce: false,
    finalFail: false,
    // OpenRouter 처럼 본문이 잘려 비는 응답(finish_reason: "length")을 한 번 흔내기
    lengthOnce: false,
    requests: []
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
      const isFinal = /팀장 검수/.test(systemTextOfParsed(parsed));
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body, parsed, at: Date.now(), isFinal });
      if (state.delayMs) await sleep(state.delayMs);
      if (state.lengthOnce) {
        state.lengthOnce = false;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-truncated',
          object: 'chat.completion',
          model: parsed && parsed.model,
          choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }]
        }));
        return;
      }
      if (state.fail || state.failOnce || (state.finalFail && isFinal)) {
        if (state.failOnce) state.failOnce = false;
        res.writeHead(state.failStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: name + ' 모의 오류' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        model: parsed && parsed.model,
        choices: [{
          index: 0,
          message: { role: 'assistant', content: isFinal ? state.finalReply : state.reply, reasoning: '추론' },
          finish_reason: 'stop'
        }]
      }));
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    state,
    base: 'http://127.0.0.1:' + port + '/v1',
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

async function startMockGemini(port, reply) {
  const state = {
    reply: reply || '제미나이 몫의 답입니다.',
    finalReply: DEFAULT_FINAL_REPLY,
    delayMs: REPLY_DELAY_MS,
    // 시간 초과 재현용: slowOnce 는 첫 요청만, slowAll 은 전부 느리게 답합니다.
    slowOnce: false,
    slowAll: false,
    slowMs: 0,
    failOnce: false,
    failStatus: 500,
    finalFail: false,
    requests: []
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
      const isFinal = /팀장 검수/.test(systemTextOfParsed(parsed));
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body, parsed, at: Date.now(), isFinal });
      const slow = state.slowAll || state.slowOnce;
      if (state.slowOnce) state.slowOnce = false;
      if (state.delayMs) await sleep(state.delayMs);
      if (slow && state.slowMs) await sleep(state.slowMs);
      // 시간 초과로 클라이언트(fetch)가 끊긴 뒤에는 응답을 쓸 곳이 없습니다.
      if (res.writableEnded || res.destroyed) return;
      if (state.failOnce || (state.finalFail && isFinal)) {
        state.failOnce = false;
        res.writeHead(state.failStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: state.failStatus, message: '제미나이 모의 오류 ' + state.failStatus } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{
          content: { role: 'model', parts: [{ text: isFinal ? state.finalReply : state.reply }] },
          finishReason: 'STOP'
        }]
      }));
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    state,
    base: 'http://127.0.0.1:' + port + '/v1beta',
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

/* ---------------------------- 본문 꺼내기 도우미 ---------------------------- */

function systemPromptOf(mock, index) {
  const req = mock.state.requests[index === undefined ? mock.state.requests.length - 1 : index];
  if (!req || !req.parsed) return '';
  const instruction = req.parsed.systemInstruction || req.parsed.system_instruction;
  if (instruction) {
    return String((instruction.parts || []).map((p) => p.text).join(''));
  }
  const sys = (req.parsed.messages || []).find((m) => m.role === 'system');
  return sys ? String(sys.content || '') : '';
}

function userTextOfRequest(req) {
  if (!req || !req.parsed) return '';
  if (Array.isArray(req.parsed.contents)) {
    return (req.parsed.contents || []).map((c) => (c.parts || []).map((p) => p.text).join('')).join('\n');
  }
  return (req.parsed.messages || []).filter((m) => m.role !== 'system').map((m) => String(m.content || '')).join('\n');
}

function userTextOf(mock) {
  return userTextOfRequest(mock.state.requests[mock.state.requests.length - 1]);
}

/* ------------------------------- 테스트 본문 ------------------------------- */

async function main() {
  console.log('\n[1] 편성 규칙 (자동 배분)');

  const mocks = {
    gemini: await startMockGemini(3461),
    exaone: await startMockOpenAI(3462, 'exaone'),
    nvidia: await startMockOpenAI(3463, 'nvidia'),
    groq: await startMockOpenAI(3464, 'groq'),
    openrouter: await startMockOpenAI(3465, 'openrouter')
  };

  const ctx = startServer(3364, {
    GEMINI_API_KEY: GEMINI_KEY,
    GEMINI_API_URL: mocks.gemini.base,
    GEMINI_TIMEOUT_MS: String(TEAM_TIMEOUT_MS),
    EXAONE_API_KEY: EXAONE_KEY,
    EXAONE_API_URL: mocks.exaone.base,
    NVIDIA_API_KEY: NVIDIA_KEY,
    NVIDIA_API_URL: mocks.nvidia.base,
    GROQ_API_KEY: GROQ_KEY,
    GROQ_API_URL: mocks.groq.base,
    OPENROUTER_API_KEY: OPENROUTER_KEY,
    OPENROUTER_API_URL: mocks.openrouter.base
  });

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    const api = makeApi(ctx.base);

    // 편성만 보려고 답 내용은 상관없습니다.
    const idea = await post(api, '/api/team-run', { task: '가게 인스타 홍보 문구랑 이벤트 아이디어 좀 뽑아줘' });
    ok(idea.status === 200 && idea.json && idea.json.ok, '아이디어 일감 → 200 OK', idea.text.slice(0, 200));
    ok(idea.json && idea.json.picked.join(',') === 'gemini,exaone', '아이디어·카피 → 제미나이 + 엑사원', JSON.stringify(idea.json && idea.json.picked));
    ok(idea.json && /아이디어|카피/.test(idea.json.reason || ''), '왜 그렇게 편성했는지 이유를 함께 돌려줌', idea.json && idea.json.reason);

    const numbers = await post(api, '/api/team-run', { task: '이번 달 배달 수수료랑 광고비 넣어서 정산 수치 계산해줘' });
    ok(numbers.json && numbers.json.picked.join(',') === 'nvidia,groq', '수치·계산 → 엔비디아 + 그록', JSON.stringify(numbers.json && numbers.json.picked));

    const allMark = {};
    const allStartedAt = Date.now();
    ['gemini', 'exaone', 'nvidia', 'groq', 'openrouter'].forEach((id) => { allMark[id] = mocks[id].state.requests.length; });
    const all = await post(api, '/api/team-run', { task: '이 일 전체적으로 종합 검수해줘' });
    ok(all.json && all.json.picked.length === 5, '종합·검수 → 다섯 명 모두', JSON.stringify(all.json && all.json.picked));
    ok(all.json && all.json.picked.indexOf('openrouter') >= 0, '오픈라우터도 정식 직원으로 편성에 들어감', JSON.stringify(all.json && all.json.picked));
    const allTimes = ['gemini', 'exaone', 'nvidia', 'groq', 'openrouter']
      .map((id) => { const r = mocks[id].state.requests[allMark[id]]; return r ? r.at - allStartedAt : null; })
      .filter((t) => t !== null);
    const allRoundGap = allTimes.length === 5 ? Math.max.apply(null, allTimes) - Math.min.apply(null, allTimes) : -1;

    const forced = await post(api, '/api/team-run', { task: '가볍게 한 줄만', mode: 'all' });
    ok(forced.json && forced.json.picked.length === 5, 'mode:"all" → 다섯 명 모두', JSON.stringify(forced.json && forced.json.picked));

    const routerOnly = await post(api, '/api/team-run', { task: '가볍게 한 줄만', agents: ['openrouter'] });
    ok(routerOnly.json && routerOnly.json.picked.join(',') === 'openrouter', 'agents:["openrouter"] → 오픈라우터 혼자서도 답함', JSON.stringify(routerOnly.json && routerOnly.json.picked));
    ok(routerOnly.json && routerOnly.json.agents[0] && routerOnly.json.agents[0].ok === true && routerOnly.json.agents[0].role, '오픈라우터 카드에 역할이 붙음', JSON.stringify(routerOnly.json && routerOnly.json.agents[0]));

    // 오픈라우터 무료 라우터는 추론 모델이 걸리면 본문 없이 length 로 끝날 때가 있습니다.
    const truncatedMark = mocks.openrouter.state.requests.length;
    mocks.openrouter.state.lengthOnce = true;
    const truncated = await post(api, '/api/team-run', { task: '가볍게 한 줄만', agents: ['openrouter'], depth: 'quick' });
    const truncatedCard = truncated.json && truncated.json.agents[0];
    ok(truncatedCard && truncatedCard.ok === true && truncatedCard.text, '본문이 잘려 비면 예비 모델로 다시 시도해 답을 받음', JSON.stringify(truncatedCard && truncatedCard.error));
    ok(mocks.openrouter.state.requests.length - truncatedMark >= 2, '잘린 응답 뒤 다른 모델로 한 번 더 부름', String(mocks.openrouter.state.requests.length - truncatedMark));

    const byIds = await post(api, '/api/team-run', { task: '아무거나', agents: ['groq', 'gemini'] });
    ok(byIds.json && byIds.json.picked.join(',') === 'groq,gemini', 'agents 로 지정하면 그 직원만 (순서 유지)', JSON.stringify(byIds.json && byIds.json.picked));
    ok(byIds.json && /지정한 직원/.test(byIds.json.reason || ''), '지정 편성도 이유를 남김');

    const plain = await post(api, '/api/team-run', { task: '음... 그냥 좀 봐줘' });
    ok(plain.json && plain.json.picked.length === 2, '성격이 흐릿하면 기본 2인', JSON.stringify(plain.json && plain.json.picked));

    const long = await post(api, '/api/team-run', {
      task: '다음 주 가족여행 준비하자. 항공이랑 숙소 예약하고, 첫날 저녁 식당 후보를 아이디어로 뽑아 주고, 둘째 날 일정 순서도 정리해 줘. 비용도 대략 계산해서 예산 안에 들어오는지 봐줘.'
    });
    ok(long.json && long.json.picked.length === 3, '여러 성격이 섞인 긴 일감 → 3인 편성', JSON.stringify(long.json && long.json.picked));

    console.log('\n[2] 실행 (병렬 · 역할 프롬프트 · 실패 격리)');

    ok(idea.json && Array.isArray(idea.json.agents) && idea.json.agents.length === 2, '편성한 직원 수만큼 답 카드가 옴');
    ok(idea.json && idea.json.agents.every((a) => a.ok === true && a.text), '카드마다 ok:true 와 본문', JSON.stringify(idea.json && idea.json.agents.map((a) => [a.id, a.ok, a.text && a.text.slice(0, 20)])));
    ok(idea.json && idea.json.agents.every((a) => typeof a.ms === 'number' && a.ms >= REPLY_DELAY_MS - 30), '카드마다 걸린 시간(ms)', JSON.stringify(idea.json && idea.json.agents.map((a) => a.ms)));
    // 병렬 확인: 1라운드 네 요청이 거의 동시에 떠야 합니다. (뒤에 2라운드·최종안이 붙어 합계 시간으로는 잴 수 없음)
    ok(allRoundGap >= 0 && allRoundGap < REPLY_DELAY_MS, '1라운드는 병렬 호출 (다섯 요청이 거의 동시에 출발)', String(allRoundGap) + 'ms');
    ok(idea.json && idea.json.agents.every((a) => a.role && a.focus && a.emoji), '카드에 역할·담당 범위·이모지가 붙음');

    const geminiSys = systemPromptOf(mocks.gemini, 0);
    const exaoneSys = systemPromptOf(mocks.exaone, 0);
    ok(/아이디어/.test(geminiSys) && /아이디어/.test(exaoneSys) === false, '제미나이에게 아이디어·카피 몫을 맡김');
    ok(/한국어 감각|실행 문장/.test(exaoneSys), '엑사원에게 한국어 감각·실행 문장 몫을 맡김');
    ok(/제미나이/.test(geminiSys) && /엑사원/.test(exaoneSys), '각자 자기 이름의 시스템 프롬프트를 그대로 이어받음');

    const exaoneBody = mocks.exaone.state.requests[0].parsed;
    const geminiBody = mocks.gemini.state.requests[0].parsed;
    ok(exaoneBody && exaoneBody.max_tokens === 3072, '엑사원은 추론 토큰이 본문을 비우지 않게 3072 토큰을 줌', JSON.stringify(exaoneBody && exaoneBody.max_tokens));
    ok(geminiBody && geminiBody.generationConfig && geminiBody.generationConfig.maxOutputTokens === 1024, '다른 직원은 1024 토큰', JSON.stringify(geminiBody && geminiBody.generationConfig));

    const nvidiaSys = systemPromptOf(mocks.nvidia, 0);
    ok(/수치/.test(nvidiaSys) && /논리 검증/.test(nvidiaSys), '엔비디아에게 수치·논리 검증 몫을 맡김');
    const nvidiaTexts = mocks.nvidia.state.requests
      .map((r) => (r.parsed && Array.isArray(r.parsed.messages)
        ? r.parsed.messages.filter((m) => m.role !== 'system').map((m) => String(m.content || '')).join('\n')
        : ''));
    ok(nvidiaTexts.some((t) => /배달 수수료/.test(t)), '같은 지시 원문이 그대로 전달됨');

    const visionMs = numbers.json.totalMs;
    ok(typeof visionMs === 'number' && visionMs > 0, '총 소요 시간을 함께 돌려줌', String(visionMs));

    // 한 명이 죽어도 나머지는 살아 있어야 합니다.
    const before = mocks.nvidia.state.requests.length;
    mocks.nvidia.state.fail = true;
    const partial = await post(api, '/api/team-run', { task: '정산 수치 계산 검수해줘' });
    mocks.nvidia.state.fail = false;
    ok(partial.status === 200 && partial.json && partial.json.ok, '한 직원이 실패해도 200 OK');
    const nvCard = partial.json && partial.json.agents.find((a) => a.id === 'nvidia');
    const groqCard = partial.json && partial.json.agents.find((a) => a.id === 'groq');
    ok(nvCard && nvCard.ok === false && /모의 오류|500/.test(nvCard.error || ''), '실패한 카드는 ok:false 와 이유', JSON.stringify(nvCard && nvCard.error));
    ok(groqCard && groqCard.ok === true && groqCard.text, '같은 편성의 다른 직원은 정상 답변');
    ok(mocks.nvidia.state.requests.length > before, '실패한 직원도 실제로 호출되긴 했음');

    // 503(모델이 잠깐 밀림)은 예비 모델로 한 번 더 시도합니다.
    mocks.exaone.state.failStatus = 503;
    mocks.exaone.state.failOnce = true;
    const retried = await post(api, '/api/team-run', { task: '문구 하나만', agents: ['exaone'] });
    mocks.exaone.state.failStatus = 500;
    const retriedCard = retried.json && retried.json.agents[0];
    ok(retriedCard && retriedCard.ok === true, '503 이 오면 예비 모델로 다시 시도해 답을 받음', JSON.stringify(retriedCard && retriedCard.error));

    // 제미나이: 첫 모델이 느려 시간 초과(abort)여도 예비 모델로 답을 받습니다. (2026-12-16 완화)
    mocks.gemini.state.slowOnce = true;
    mocks.gemini.state.slowMs = TEAM_SLOW_MS;
    const slowMark = mocks.gemini.state.requests.length;
    const slowRun = await post(api, '/api/team-run', { task: '가볍게 한 줄만', agents: ['gemini'] });
    mocks.gemini.state.slowOnce = false;
    const slowCard = slowRun.json && slowRun.json.agents[0];
    ok(slowCard && slowCard.ok === true && slowCard.text, '첫 모델이 시간 초과여도 예비 모델로 답 카드를 받음', JSON.stringify(slowCard && slowCard.error));
    const slowTried = mocks.gemini.state.requests.slice(slowMark).map((x) => x.url);
    ok(slowTried.length === 2 && slowTried[1] !== slowTried[0], '시간 초과 뒤 다른 모델로 한 번 더 시도', slowTried.join(' / '));
    ok(slowCard && slowCard.ms >= TEAM_TIMEOUT_MS - 100, '시간 초과까지 기다린 시간이 카드에 담김 (ms)', String(slowCard && slowCard.ms));

    // 예비 모델까지 느리면 한 번에서 멈춰 대기 시간이 무한정 늘지 않습니다.
    mocks.gemini.state.slowAll = true;
    mocks.gemini.state.slowMs = TEAM_SLOW_MS;
    const allSlowMark = mocks.gemini.state.requests.length;
    const allSlowRun = await post(api, '/api/team-run', { task: '가볍게 한 줄만', agents: ['gemini'] });
    mocks.gemini.state.slowAll = false;
    const allSlowCard = allSlowRun.json && allSlowRun.json.agents[0];
    ok(allSlowCard && allSlowCard.ok === false && /시간 초과/.test(allSlowCard.error || ''),
      '예비 모델도 시간 초과면 그 카드만 실패로 남김', JSON.stringify(allSlowCard && allSlowCard.error));
    ok(mocks.gemini.state.requests.length - allSlowMark === 2,
      '시간 초과 재시도는 한 번까지만 (미니앱 폴링 150초 안에 들어오게)', String(mocks.gemini.state.requests.length - allSlowMark));

    // 429(분당 한도)도 예비 모델로 한 번 더 시도합니다.
    mocks.gemini.state.failOnce = true;
    mocks.gemini.state.failStatus = 429;
    const rateMark = mocks.gemini.state.requests.length;
    const rateRun = await post(api, '/api/team-run', { task: '가볍게 한 줄만', agents: ['gemini'] });
    mocks.gemini.state.failStatus = 500;
    const rateCard = rateRun.json && rateRun.json.agents[0];
    ok(rateCard && rateCard.ok === true, '429(분당 한도)도 예비 모델로 답을 받음', JSON.stringify(rateCard && rateCard.error));
    ok(mocks.gemini.state.requests.length - rateMark === 2, '429 는 예비 모델 한 번 더', String(mocks.gemini.state.requests.length - rateMark));

    console.log('\n[3] 비동기 실행 (jobId → GET ?job=...)');

    const started = await post(api, '/api/team-run', { task: '가족여행 홍보 문구 아이디어 전체 다 봐줘', async: true });
    ok(started.status === 202 && started.json && started.json.jobId, 'async:true → 202 + jobId', started.text.slice(0, 120));
    ok(started.json && started.json.status === 'running', '처음엔 running');
    ok(started.json && /^\/api\/team-run\?job=/.test(started.json.poll || ''), 'poll 주소를 함께 안내');

    const jobId = started.json && started.json.jobId;
    const done = await waitFor(async () => {
      const r = await api('/api/team-run?job=' + jobId);
      return r.json && r.json.status === 'done' ? r.json : null;
    }, 20000);
    ok(done, '폴링하면 done 으로 끝남');
    ok(done && done.agents.length === done.picked.length && done.agents.every((a) => a.ok === true), '폴링 결과에 직원별 답 카드');
    ok(done && typeof done.totalMs === 'number' && done.totalMs > 0, '끝난 뒤 총 소요 시간');
    ok(done && done.task === '가족여행 홍보 문구 아이디어 전체 다 봐줘', '지시 원문을 그대로 기억');

    const missingJob = await api('/api/team-run?job=not-a-real-job');
    ok(missingJob.status === 404 && missingJob.json && missingJob.json.error.code === 'JOB_NOT_FOUND', '없는 jobId → 404 JOB_NOT_FOUND');

    console.log('\n[4] 잘못된 입력');

    const noTask = await post(api, '/api/team-run', {});
    ok(noTask.status === 400 && noTask.json.error.code === 'NO_TASK', '빈 task → 400 NO_TASK');

    const tooLong = await post(api, '/api/team-run', { task: '가'.repeat(2001) });
    ok(tooLong.status === 400 && tooLong.json.error.code === 'TASK_TOO_LONG', '2000자 초과 → 400 TASK_TOO_LONG');

    const unknown = await post(api, '/api/team-run', { task: '뭐든', agents: ['gemini', 'chatgpt'] });
    ok(unknown.status === 400 && unknown.json.error.code === 'UNKNOWN_AGENT', '모르는 직원 → 400 UNKNOWN_AGENT');

    const leader = await post(api, '/api/team-run', { task: '뭐든', agents: ['pickle'] });
    ok(leader.status === 400 && leader.json.error.code === 'LEADER_NOT_WORKER', '팀장(피클AI) 투입 → 400 LEADER_NOT_WORKER');

    const muse = await post(api, '/api/team-run', { task: '문구 하나만', agents: ['gemini', 'muse'] });
    ok(muse.status === 200 && muse.json.picked.join(',') === 'gemini', '뮤즈를 넣으면 서버 직원만 부름');
    ok(muse.json && muse.json.skipped.some((s) => s.id === 'muse' && /@뮤즈/.test(s.reason)), '뮤즈는 건너뛴 이유를 남김', JSON.stringify(muse.json && muse.json.skipped));

    console.log('\n[5] 편성표 GET');

    const roster = await api('/api/team-run');
    ok(roster.status === 200 && roster.json.roster.length === 5, 'GET /api/team-run → 직원 5명 편성표');
    ok(roster.json.roster.some((m) => m.id === 'openrouter' && m.connected === true), '편성표에 오픈라우터가 정식 직원으로', JSON.stringify(roster.json.roster.map((m) => [m.id, m.connected])));
    ok(roster.json.roster.every((m) => m.connected === true && m.role && m.emoji), '키가 있으면 connected:true + 역할·이모지');
    ok(roster.json.leader && roster.json.leader.id === 'pickle' && roster.json.leader.name === '댕댕', '팀장은 피클AI(댕댕)');
    ok(roster.json.optional.length === 1 && roster.json.optional[0].id === 'muse', '메타 뮤즈는 선택 슬롯으로 따로');
    ok(roster.json.lanes.length === 5, '배분 규칙 5줄(아이디어·구조·수치·반론·전체)');
    ok(roster.json.defaultDepth === 'auto' && roster.json.depths.length === 3, '기본은 자동 회의(auto), 깊이 3가지(auto·quick·meeting)', JSON.stringify(roster.json.depths));
    ok(roster.json.stages.join(',') === 'round1,round2,finalizing,done', 'stage 목록을 함께 알려 줌', JSON.stringify(roster.json.stages));

    console.log('\n[6] 오피스 대화는 건드리지 않음');

    const dir = await api('/api/messages?room=directive&limit=200');
    const chat = await api('/api/messages?room=chat&limit=200');
    const dirCount = ((dir.json && dir.json.messages) || []).length;
    const chatCount = ((chat.json && chat.json.messages) || []).length;
    ok(dirCount === 0 && chatCount === 0, '팀 실행은 지시실·회의방에 글을 남기지 않음', dirCount + '/' + chatCount);
    const state = await api('/api/state');
    ok(state.json && !state.json.roomList.some((r) => r.id === 'team'), 'team 이라는 방도 생기지 않음');

    console.log('\n[7] 자동 회의 깊이 (depth)');

    const quickForced = await post(api, '/api/team-run', { task: '이번 주말 가족 모임 계획 세우고 비교해줘', depth: 'quick' });
    ok(quickForced.json && quickForced.json.depth === 'quick', 'depth:quick → 1라운드로 고정', JSON.stringify(quickForced.json && quickForced.json.depth));
    ok(quickForced.json && quickForced.json.roundsExecuted === 1 && quickForced.json.rounds.length === 1, 'quick 은 rounds 도 1개', JSON.stringify(quickForced.json && quickForced.json.roundsExecuted));
    ok(quickForced.json && quickForced.json.final && quickForced.json.final.summary, 'quick 이어도 팀장 최종안은 만듬');

    const autoShort = await post(api, '/api/team-run', { task: '한 줄로만 말해줘' });
    ok(autoShort.json && autoShort.json.depth === 'quick' && autoShort.json.roundsExecuted === 1,
      '짧은 확인 지시 → 자동으로 1라운드', JSON.stringify(autoShort.json && [autoShort.json.depth, autoShort.json.roundReason]));
    ok(autoShort.json && /1라운드/.test(autoShort.json.roundReason || ''), '왜 1라운드인지 이유를 남김', autoShort.json && autoShort.json.roundReason);

    const autoMeeting = await post(api, '/api/team-run', { task: '주말 장보기 계획과 예산을 비교해서 추천해줘' });
    ok(autoMeeting.json && autoMeeting.json.depth === 'meeting' && autoMeeting.json.roundsExecuted === 2,
      '추천·비교·계획 지시 → 자동으로 2라운드', JSON.stringify(autoMeeting.json && [autoMeeting.json.depth, autoMeeting.json.roundsExecuted]));
    ok(autoMeeting.json && /신호|추천|비교|계획/.test(autoMeeting.json.roundReason || ''), '자동 판단 이유에 걸린 신호를 적음', autoMeeting.json && autoMeeting.json.roundReason);
    ok(autoMeeting.json && autoMeeting.json.rounds.length === 2 && autoMeeting.json.rounds[1].agents.length >= 2,
      '2라운드 카드가 1라운드 성공 직원 수만큼', JSON.stringify(autoMeeting.json && autoMeeting.json.rounds.map((r) => r.agents.length)));
    ok(autoMeeting.json && autoMeeting.json.rounds[1].agents.every((a) => a.ok && a.text), '2라운드 카드에 반론·보완 답이 담김');
    ok(autoMeeting.json && autoMeeting.json.rounds[0].label && autoMeeting.json.rounds[1].label, '라운드마다 이름표(label)', JSON.stringify(autoMeeting.json && autoMeeting.json.rounds.map((r) => r.label)));

    const meetingGroqReqs = mocks.groq.state.requests.filter((r) => !r.isFinal && /\[2라운드\]/.test(systemTextOfParsed(r.parsed)));
    const round2UserText = meetingGroqReqs.length ? userTextOfRequest(meetingGroqReqs[meetingGroqReqs.length - 1]) : '';
    ok(meetingGroqReqs.length >= 1, '2라운드 요청이 실제로 나감', String(meetingGroqReqs.length));
    ok(/다른 직원 1라운드 요점/.test(round2UserText), '2라운드 프롬프트에 동료 요점 요약이 들어감', round2UserText.slice(0, 160));
    ok(/엔비디아|제미나이|엑사원/.test(round2UserText), '누구의 요점인지 이름이 붙음');
    ok(/3~5줄/.test(round2UserText), '2라운드는 짧게(3~5줄) 쓰도록 지시');

    const longAuto = await post(api, '/api/team-run', {
      task: '다음 주 가족여행 준비를 위해 항공과 숙소를 알아보고 첫날 저녁 식당 후보와 둘째 날 일정을 함께 짜 주세요.'
    });
    ok(longAuto.json && longAuto.json.depth === 'meeting', '25자 이상 긴 복합 지시 → 2라운드', JSON.stringify(longAuto.json && longAuto.json.roundReason));

    console.log('\n[8] 비동기 단계(stage)와 최종안');

    const staged = await post(api, '/api/team-run', { task: '가족여행 짐 싸기 계획을 비교해서 정리해줘', async: true });
    ok(staged.json && ['round1', 'round2', 'finalizing', 'done'].indexOf(staged.json.stage) >= 0, '시작 응답에도 stage 가 있음', staged.json && staged.json.stage);
    ok(staged.json && staged.json.roundsPlanned === 2 && staged.json.roundsExecuted === 2, '자동 판단 결과(2라운드 예정)를 바로 알려 줌');
    const seenStages = [];
    const addStage = (s) => { if (s && seenStages.indexOf(s) < 0) seenStages.push(s); };
    addStage(staged.json && staged.json.stage);
    const stagedDone = await waitFor(async () => {
      const r = await api('/api/team-run?job=' + staged.json.jobId);
      if (r.json && r.json.stage) addStage(r.json.stage);
      return r.json && r.json.status === 'done' ? r.json : null;
    }, 25000, 40);
    ok(stagedDone, '2라운드 작업이 끝까지 돔');
    ok(seenStages.indexOf('round2') >= 0 || seenStages.indexOf('finalizing') >= 0, '폴링 중 stage 가 round2·finalizing 을 거침', seenStages.join(' → '));
    ok(stagedDone && stagedDone.stage === 'done', '끝나면 stage:done');
    ok(stagedDone && stagedDone.roundsExecuted === 2 && stagedDone.rounds.length === 2, '2라운드 실행 기록이 남음');
    ok(stagedDone && stagedDone.final && stagedDone.final.summary, 'final 에 한 줄 핵심 결론');
    ok(stagedDone && Array.isArray(stagedDone.final.consensus) && stagedDone.final.consensus.length > 0, 'final 에 결정·주의점 목록');
    ok(stagedDone && Array.isArray(stagedDone.final.steps) && stagedDone.final.steps.some((s) => s.when === 'today') && stagedDone.final.steps.some((s) => s.when === 'later'), 'steps 가 오늘/나중 할 일로 나뉨', JSON.stringify(stagedDone && stagedDone.final.steps));
    ok(stagedDone && Array.isArray(stagedDone.final.needsToolWork), 'needsToolWork 는 항상 배열');
    ok(stagedDone && stagedDone.final.by === 'groq', '최종안은 빠른 모델(그록)이 맡음', stagedDone && stagedDone.final.by);

    console.log('\n[9] 최종안 JSON 읽기 (코드펜스 · 도구 필요 항목)');

    mocks.groq.state.finalReply = '```json\n' + JSON.stringify({
      summary: '내일 비 소식이라 우산을 챙깁니다.',
      consensus: ['오전에 비', '오후는 맑음'],
      steps: [{ when: 'today', text: '우산 챙기기' }, { when: 'later', text: '주말 일정 확인' }],
      needsToolWork: ['날씨 조회', '이미지 생성']
    }) + '\n```';
    const toolFinal = await post(api, '/api/team-run', { task: '내일 날씨 보고 나들이 준비 정리해줘', depth: 'quick' });
    mocks.groq.state.finalReply = DEFAULT_FINAL_REPLY;
    ok(toolFinal.json && toolFinal.json.final && toolFinal.json.final.summary.indexOf('우산') >= 0, '코드펜스에 싸인 JSON 도 읽음', toolFinal.json && toolFinal.json.final && toolFinal.json.final.summary);
    ok(toolFinal.json && toolFinal.json.final.needsToolWork.join(',').indexOf('날씨') >= 0, 'needsToolWork 를 그대로 전달', JSON.stringify(toolFinal.json && toolFinal.json.final && toolFinal.json.final.needsToolWork));

    console.log('\n[10] 최종안 fallback (모델 둘 다 실패 → 서버 정리)');

    mocks.groq.state.finalFail = true;
    mocks.gemini.state.finalFail = true;
    mocks.openrouter.state.finalFail = true;
    const fb = await post(api, '/api/team-run', { task: '가게 홍보 문구 정리해줘', depth: 'quick' });
    mocks.groq.state.finalFail = false;
    mocks.gemini.state.finalFail = false;
    mocks.openrouter.state.finalFail = false;
    ok(fb.json && fb.json.final && fb.json.final.by === 'server', '그록·제미나이·오픈라우터가 모두 실패하면 서버가 구조만 정리', JSON.stringify(fb.json && fb.json.final && fb.json.final.by));
    ok(fb.json && fb.json.final.summary && fb.json.final.steps.length > 0, 'fallback 도 summary·steps 를 채움');
    ok(fb.json && /서버/.test(fb.json.final.note || ''), 'fallback 임을 note 로 알림', fb.json && fb.json.final && fb.json.final.note);
    ok(fb.json && fb.json.final.by !== 'groq', '실패한 모델 이름을 최종안 작성자로 적지 않음');

    console.log('\n[11] 키가 없으면 조용히 503');

    const empty = startServer(3365);
    try {
      await waitForServer(empty.base, empty.child, empty.logs);
      const emptyApi = makeApi(empty.base);
      const r = await post(emptyApi, '/api/team-run', { task: '아이디어 좀' });
      ok(r.status === 503 && r.json.error.code === 'TEAM_OFFLINE', 'API 키가 없으면 503 TEAM_OFFLINE', r.text.slice(0, 160));
      ok(r.json && Array.isArray(r.json.roster) && r.json.roster.every((m) => m.connected === false), '편성표에 연결 안 됨으로 표시');
      const rosterEmpty = await emptyApi('/api/team-run');
      ok(rosterEmpty.status === 200 && rosterEmpty.json.offline.length === 5, 'GET 편성표는 200 이고 offline 목록에 다섯 명');
    } finally {
      await stopServer(empty.child);
    }
  } finally {
    await stopServer(ctx.child);
    for (const m of Object.values(mocks)) await m.close();
  }

  console.log('\n──────────────────────────────');
  console.log('통과 ' + passed + ' · 실패 ' + failed);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error('\n테스트가 중단되었습니다:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
