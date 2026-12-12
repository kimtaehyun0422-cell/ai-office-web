#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 @멘션 / @all 테스트
 * 실행: node test/mention-test.js
 *
 * 1) public/mentions.js 파서 단위 검사 (서버·화면이 같이 쓰는 규칙)
 * 2) 실제 서버를 임시 데이터 폴더로 켜서 지시 전달·회의 규칙·안내서 응답 검사
 *
 * 임시 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Mentions = require('../public/mentions.js');

const SERVER = path.join(__dirname, '..', 'server.js');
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

function makeApi(base) {
  return async function api(pathname, options) {
    const res = await fetch(base + pathname, Object.assign({ signal: AbortSignal.timeout(5000) }, options));
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* not json */ }
    return { status: res.status, text, json };
  };
}

async function waitForServer(base, child, logs) {
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null) throw new Error('서버가 일찍 종료되었습니다.\n' + logs.join(''));
    try {
      const res = await fetch(base + '/health', { signal: AbortSignal.timeout(1000) });
      if (res.status) return;
    } catch (_) { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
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

function startServer(port, dataDir, extraEnv) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-mention-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    // GEMINI_API_KEY 를 비워 두어 기본 에이전트 2명 기준으로 검사합니다.
    env: Object.assign({}, process.env, { PORT: String(port), OFFICE_DATA: dir, GEMINI_API_KEY: '' }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, dataDir: dir, logs, base: 'http://127.0.0.1:' + port };
}

const post = (api, body) => api('/api/messages', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

function parserSuite() {
  console.log('\n[1] @멘션 파서 (public/mentions.js)');
  const agents = [
    { id: 'muse', name: '메타 뮤즈' },
    { id: 'pickle', name: '피클AI' },
    { id: 'agent2', name: '단비' }
  ];

  let r = Mentions.parseMentions('@all 오늘 점심 후보 각자 하나씩', agents);
  ok(r.all === true && r.ids.length === 0, '@all 은 모두 부르기로 읽힘');

  r = Mentions.parseMentions('@전체 확인해 주세요', agents);
  ok(r.all === true, '@전체 도 @all 과 같게 읽힘');

  r = Mentions.parseMentions('안녕 @메타 뮤즈 이거 봐줘', agents);
  ok(!r.all && r.ids.length === 1 && r.ids[0] === 'muse', '띄어쓰기가 있는 이름(@메타 뮤즈)도 찾아냄');

  r = Mentions.parseMentions('@피클AI 확인', agents);
  ok(r.ids.length === 1 && r.ids[0] === 'pickle', '이름(@피클AI)으로 찾아냄');

  r = Mentions.parseMentions('@muse 이어서 부탁', agents);
  ok(r.ids.length === 1 && r.ids[0] === 'muse', 'id(@muse)로도 찾아냄');

  r = Mentions.parseMentions('@단비야 뭐 해', agents);
  ok(r.ids.length === 1 && r.ids[0] === 'agent2', '이름 뒤에 조사가 붙어도 찾아냄(@단비야)');

  r = Mentions.parseMentions('@피클AI에게 물어봐', agents);
  ok(r.ids.length === 1 && r.ids[0] === 'pickle', '받침 있는 조사(@피클AI에게)도 찾아냄');

  r = Mentions.parseMentions('@없는사람 이거 봐', agents);
  ok(!r.all && r.ids.length === 0, '등록되지 않은 이름은 멘션으로 치지 않음');

  r = Mentions.parseMentions('메일은 hong@all.com 으로 주세요', agents);
  ok(!r.all && r.ids.length === 0, '이메일 주소 속 @all 은 멘션이 아님');

  r = Mentions.parseMentions('@all @피클AI 둘 다', agents);
  ok(r.all === true && r.ids.length === 1 && r.ids[0] === 'pickle', '@all 과 @이름을 함께 써도 둘 다 읽힘');

  const consecutive = Mentions.parseMentions('@메타 뮤즈@엑사원@엔비디아 너넨 출근 안함?', [
    { id: 'muse', name: '메타 뮤즈' },
    { id: 'exaone', name: '엑사원' },
    { id: 'nvidia', name: '엔비디아' }
  ]);
  ok(
    consecutive.ids.length === 3 &&
    consecutive.ids.includes('muse') &&
    consecutive.ids.includes('exaone') &&
    consecutive.ids.includes('nvidia'),
    '띄어쓰기 없는 연속 멘션(@메타 뮤즈@엑사원@엔비디아)도 모두 찾아냄'
  );

  r = Mentions.parseMentions('', agents);
  ok(!r.all && r.ids.length === 0 && r.tokens.length === 0, '빈 글은 멘션 없음');

  const segments = Mentions.splitSegments('@all 그리고 @피클AI 확인', agents);
  ok(segments.map((s) => s.type).join(',') === 'mention,text,mention,text', '본문이 멘션/글자 조각으로 나뉨');
  ok(segments.map((s) => s.text).join('') === '@all 그리고 @피클AI 확인', '조각을 이으면 원문 그대로');
  ok(segments[0].all === true && segments[2].agentId === 'pickle', '조각마다 멘션 정보가 담김');

  const q = Mentions.queryAt('안녕 @피', 6);
  ok(q && q.query === '피' && q.start === 3, '커서 앞의 @피 를 자동완성 질의로 잡음');
  ok(Mentions.queryAt('안녕 @피클AI 끝', 11) === null, '이미 완성된 멘션 뒤에서는 자동완성이 열리지 않음');
  ok(Mentions.queryAt('메일 abc@all', 9) === null, '이메일 속 @ 는 자동완성을 열지 않음');

  const applied = Mentions.applyMention('안녕 @피', 3, 6, '@피클AI');
  ok(applied.value === '안녕 @피클AI' && applied.caret === 8, '자동완성 선택이 @피 를 멘션으로 바꿈');
  const applied2 = Mentions.applyMention('@all', 0, 4, '@메타 뮤즈');
  ok(applied2.value === '@메타 뮤즈', '멘션 하나만 바꾸고 뒤 글자는 그대로 둠');
}

async function apiSuite() {
  console.log('\n[2] 서버 동작 (포트 3313)');
  const ctx = startServer(3313);
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    let r = await api('/api/state');
    ok(r.status === 200 && r.json.mentions && r.json.mentions.all === '@all',
      'GET /api/state 에 @멘션 규칙(mentions)이 있음');
    ok(r.json.mentions.agents.some((a) => a.token === '@메타 뮤즈' && a.altToken === '@muse'),
      'mentions.agents 에 부를 수 있는 토큰이 정리돼 있음');
    ok(Array.isArray(r.json.mentions.rules) && r.json.mentions.rules.length >= 4,
      'mentions.rules 에 규칙 설명이 담김');

    /* ---- @all ---- */
    r = await post(api, { room: 'directive', sender: 'user', target: 'muse', text: '@all 오늘 점심 후보를 각자 하나씩', isAgent: false });
    ok(r.status === 200 && r.json.ok, 'POST 지시(@all) → 200 OK', r.text.slice(0, 200));
    ok(Array.isArray(r.json.messages) && r.json.messages.length === 2,
      '@all 지시는 에이전트 수만큼(2건) 따로 만들어짐', 'messages=' + (r.json.messages || []).length);
    ok(r.json.targets.slice().sort().join(',') === 'muse,pickle', '@all 지시가 모든 에이전트에게 전달됨');
    ok(r.json.mentionAll === true && r.json.mentionGroup, '@all 이라는 표시와 묶음 id 가 남음');
    ok(r.json.messages.every((m) => m.read === false), '전달된 지시는 아직 확인됨이 아님');

    const allCopyFor = (id) => r.json.messages.find((m) => m.target === id);
    const museCopy = allCopyFor('muse');
    const pickleCopy = allCopyFor('pickle');
    ok(museCopy && pickleCopy && museCopy.id !== pickleCopy.id, '에이전트마다 자기 몫의 메시지를 받음');
    ok(museCopy.mentionAll === true && museCopy.mentionGroup === pickleCopy.mentionGroup, '두 몫이 같은 묶음으로 표시됨');

    r = await api('/api/messages?room=directive&agent=muse&unread=1');
    ok(r.status === 200 && r.json.messages.length === 1 && r.json.messages[0].id === museCopy.id,
      'muse 는 @all 지시 중 자기 몫만 가져감');
    ok(r.json.messages[0].mentionAll === true, '가져간 메시지에 mentionAll 이 실려 있음');

    r = await api('/api/messages?room=directive&agent=pickle&unread=1');
    ok(r.status === 200 && r.json.messages.length === 1 && r.json.messages[0].id === pickleCopy.id,
      'pickle 도 자기 몫을 따로 가져감 (읽음 상태가 섞이지 않음)');

    /* ---- @이름 ---- */
    r = await post(api, { room: 'directive', sender: 'user', target: 'muse', text: '@피클AI 견적서 정리해 주세요', isAgent: false });
    ok(r.status === 200 && r.json.messages.length === 1 && r.json.targets[0] === 'pickle',
      '고른 대상이 muse 여도 @피클AI 지시는 pickle 에게 감');
    ok(r.json.mentions.join(',') === '피클AI', 'mentions 에 부른 이름이 담김');

    r = await post(api, { room: 'directive', sender: 'user', target: 'pickle', text: '@메타 뮤즈 아이디어 주세요', isAgent: false });
    ok(r.status === 200 && r.json.targets[0] === 'muse', '띄어쓰기 이름(@메타 뮤즈)도 그 에이전트에게 감');

    r = await post(api, { room: 'directive', sender: 'user', target: 'pickle', text: '@muse @pickle 둘 다 봐주세요', isAgent: false });
    ok(r.status === 200 && r.json.messages.length === 2 && r.json.mentionAll === false,
      '여러 명을 @이름 으로 부르면 각자에게 따로 감');
    ok(r.json.mentions.length === 2, 'mentions 에 두 사람이 모두 담김');

    /* ---- 멘션 없음 = 기존 동작 ---- */
    r = await post(api, { room: 'directive', sender: 'user', target: 'pickle', text: '그냥 평범한 지시입니다', isAgent: false });
    ok(r.status === 200 && r.json.messages.length === 1 && r.json.targets[0] === 'pickle',
      '멘션이 없으면 기존처럼 target 에이전트에게 감');
    ok(r.json.messages[0].mentions.length === 0 && r.json.messages[0].mentionAll === false,
      '멘션이 없으면 mentions 가 비어 있음');

    r = await post(api, { room: 'directive', sender: 'user', target: 'muse', text: '메일은 hong@all.com 으로 주세요', isAgent: false });
    ok(r.status === 200 && r.json.targets.length === 1 && r.json.targets[0] === 'muse' && r.json.mentionAll === false,
      '이메일 속 @all 은 멘션으로 처리되지 않음');

    /* ---- 첨부와 함께 ---- */
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: '메뉴.png', mimeType: 'image/png', dataBase64: pngBase64 })
    });
    const file = r.json.file;
    r = await post(api, {
      room: 'directive', sender: 'user', target: 'muse', text: '@all 이 사진 보고 의견 주세요', isAgent: false,
      attachments: [{ name: file.name, url: file.url, mimeType: file.mimeType, size: file.size }]
    });
    ok(r.status === 200 && r.json.messages.length === 2 && r.json.messages.every((m) => m.attachments.length === 1),
      '@all 지시에도 첨부가 각 몫에 그대로 들어감');

    /* ---- 회의방은 턴 규칙 우선 ---- */
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 4, order: ['muse', 'pickle'] })
    });
    ok(r.status === 200 && r.json.meeting.active === true, '회의 시작');

    r = await post(api, { room: 'chat', sender: 'pickle', text: '@all 먼저 말해봅니다', isAgent: true });
    ok(r.status === 409 && r.json.error.code === 'OUT_OF_TURN', '회의방에서는 @all 을 써도 차례를 건너뛸 수 없음');

    r = await post(api, { room: 'chat', sender: 'muse', text: '@피클AI 다음은 정리 부탁해요', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'pickle', '차례인 에이전트는 @이름 을 넣어 발언할 수 있음');
    ok(r.json.message.mentions.some((m) => m.id === 'pickle'), '회의 발언에도 mentions 가 담김');

    r = await post(api, { room: 'chat', sender: 'user', text: '@all 정리된 것만 다시 볼까요', isAgent: false });
    ok(r.status === 200 && r.json.messages.length === 1 && r.json.message.target === null,
      '회의방 진행자 메시지는 @all 이어도 한 건으로 남고 턴을 세지 않음');
    ok(r.json.meeting.turnCount === 1, '진행자 메시지는 회의 턴으로 계산되지 않음');

    /* ---- 안내서 ---- */
    r = await api('/agent-guide.md');
    ok(r.status === 200 && r.text.includes('## 5. 멘션(@) 사용법'), 'GET /agent-guide.md 에 멘션 안내 절이 생김');
    ok(r.text.includes('@all') && r.text.includes('mentionAll'), '안내서가 @all 과 mentionAll 규칙을 설명함');
    ok(r.text.includes('@메타 뮤즈') && r.text.includes('@muse'), '안내서에 부를 수 있는 이름이 실제 에이전트 기준으로 적힘');

    r = await api('/agent-guide.json');
    ok(r.status === 200 && r.json.mentions && r.json.mentions.all === '@all', 'GET /agent-guide.json 에 mentions 규칙이 있음');
    ok(r.json.endpoints.some((e) => e.path === '/api/messages' && /mention/.test(e.description)),
      '기계용 안내서의 /api/messages 설명에 멘션이 언급됨');

    r = await api('/agent-guide');
    ok(r.status === 200 && r.text.includes('멘션(@) 사용법'), 'GET /agent-guide(HTML) 에 멘션 안내 카드가 생김');

    /* ---- 새로고침해도 멘션 정보가 남는지 (저장 → 재시작) ---- */
    const beforeRestart = await api('/api/messages?room=directive&limit=50');
    const allMsg = (beforeRestart.json.messages || []).find((m) => m.mentionAll);
    ok(!!allMsg, '저장된 지시에 mentionAll 이 남아 있음');

    const code = await stopServer(ctx.child);
    ok(code === 0, 'SIGTERM 으로 서버가 깔끔하게 종료됨', 'exit code: ' + code);

    const ctx2 = startServer(3313, ctx.dataDir);
    const api2 = makeApi(ctx2.base);
    try {
      await waitForServer(ctx2.base, ctx2.child, ctx2.logs);
      r = await api2('/api/messages?room=directive&limit=50');
      const reloaded = (r.json.messages || []).find((m) => m.id === allMsg.id);
      ok(reloaded && reloaded.mentionAll === true, '서버를 다시 켜도 mentionAll 이 유지됨');
      ok((r.json.messages || []).some((m) => (m.mentions || []).some((x) => x.name === '피클AI')),
        '서버를 다시 켜도 @이름 멘션이 유지됨');
    } finally {
      const code2 = await stopServer(ctx2.child);
      ok(code2 === 0, '재시작한 서버도 깔끔하게 종료됨', 'exit code: ' + code2);
    }
  } finally {
    try { await stopServer(ctx.child); } catch (_) { /* ignore */ }
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 @멘션 테스트');
  try {
    parserSuite();
    await apiSuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
