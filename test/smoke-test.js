#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 스모크 테스트
 * 실행: node test/smoke-test.js
 *
 * 임시 데이터 폴더를 사용하므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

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

function startServer(port, extraEnv) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-test-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, { PORT: String(port), OFFICE_DATA: dataDir }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, dataDir, logs, base: 'http://127.0.0.1:' + port };
}

async function mainSuite() {
  console.log('\n[1] 기본 기능 (포트 3311)');
  const ctx = startServer(3311);
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    ok(true, '서버가 시작되고 /health 가 응답함');

    let r = await api('/api/state');
    ok(r.status === 200 && r.json && r.json.ok === true, 'GET /api/state → 200 OK');
    ok(r.json && Array.isArray(r.json.agents) && r.json.agents.length === 2, '기본 에이전트 2명이 있음');
    ok(r.json && r.json.meeting && r.json.meeting.active === false, '회의가 처음에는 비활성 상태');
    ok(r.json && r.json.rooms && typeof r.json.rooms.directive.lastId === 'number', 'rooms 에 마지막 메시지 id 가 있음');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'directive', sender: 'user', target: 'muse', text: '첫 번째 테스트 지시입니다.', isAgent: false })
    });
    ok(r.status === 200 && r.json && r.json.ok === true, 'POST /api/messages (사용자 지시) → 200 OK');
    const directiveId = r.json && r.json.message && r.json.message.id;

    r = await api('/api/messages?room=directive&since=0');
    ok(r.status === 200 && r.json && r.json.messages.length === 1, 'GET /api/messages?room=directive → 지시 1건 조회');
    ok(r.json && r.json.messages[0].read === false, '조회 전 지시는 확인됨이 아님');

    r = await api('/api/messages?room=directive&agent=muse&unread=1');
    ok(r.status === 200 && r.json.messages.length === 1 && r.json.messages[0].read === true, 'unread=1 로 미확인 지시만 조회');

    r = await api('/api/messages?room=directive&unread=1');
    ok(r.status === 400, 'unread=1 은 agent 없이 사용할 수 없음');

    r = await api('/api/messages?room=directive&agent=muse&since=0');
    ok(r.status === 200 && r.json && r.json.messages.length === 1, '에이전트 필터로 지시 조회');
    ok(r.json && r.json.messages[0].read === true, '에이전트가 조회하면 확인됨으로 표시됨');

    r = await api('/api/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'muse' })
    });
    ok(r.status === 200 && r.json && r.json.agent.online === true, 'POST /api/heartbeat → 에이전트가 연결됨으로 갱신');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'directive', sender: 'muse', text: '지시 확인했습니다. 바로 진행할게요.', isAgent: true })
    });
    ok(r.status === 200 && r.json && r.json.message.isAgent === true, 'POST /api/messages (에이전트 답장) → 200 OK');

    r = await api('/api/messages?room=directive&since=' + directiveId);
    ok(r.status === 200 && r.json && r.json.messages.length === 1 && r.json.messages[0].sender === 'muse', 'since 이후 새 메시지만 조회됨');

    r = await api('/api/messages?room=directive');
    ok(r.status === 200 && r.json && r.json.messages.length === 2, 'limit 없이 조회하면 최근 메시지가 모두 돌아옴');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'directive', sender: 'user', target: 'muse', text: '', isAgent: false })
    });
    ok(r.status === 400, '빈 메시지는 400 으로 거부됨');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'directive', sender: 'user', target: 'nobody', text: '없는 대상', isAgent: false })
    });
    ok(r.status === 400, '없는 에이전트 대상은 400 으로 거부됨');

    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 2, order: ['muse', 'pickle'] })
    });
    ok(r.status === 200 && r.json && r.json.meeting.active === true, 'POST /api/meeting start → 회의 시작');
    ok(r.json && r.json.meeting.nextAgentId === 'muse', '첫 발언자는 순서의 첫 에이전트');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'chat', sender: 'pickle', text: '순서를 건너뛰고 말해봅니다.', isAgent: true })
    });
    ok(r.status === 409 && r.json && r.json.error.code === 'OUT_OF_TURN', '차례가 아닌 에이전트 발언은 409 OUT_OF_TURN');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'chat', sender: 'muse', text: '첫 번째 발언입니다.', isAgent: true })
    });
    ok(r.status === 200 && r.json && r.json.nextAgentId === 'pickle', '1턴 발언 후 다음 발언자가 넘어감');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'chat', sender: 'pickle', text: '두 번째 발언입니다.', isAgent: true })
    });
    ok(r.status === 200 && r.json && r.json.meetingEnded === true, '최대 턴을 채우면 회의가 자동 종료됨');
    ok(r.json && r.json.meeting.active === false, '종료 후 회의 상태가 비활성');

    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 4, order: ['muse', 'pickle'] })
    });
    const secondMeetingStart = r.json && r.json.meeting.startedAt;
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' })
    });
    ok(r.status === 200 && r.json.meeting.active === false && r.json.meeting.endedAt, 'POST /api/meeting stop → 회의 종료', new Date(secondMeetingStart).toString());

    r = await api('/api/state');
    ok(r.status === 200 && r.json.counts.directive === 2 && r.json.counts.chat >= 6, 'GET /api/state 에 메시지 수가 반영됨');

    r = await api('/agent-guide');
    ok(r.status === 200 && r.text.includes('AI 오피스 연결 안내'), 'GET /agent-guide → 200 OK (HTML 안내서)');

    r = await api('/agent-guide.md');
    ok(r.status === 200 && r.text.includes('/api/state') && r.text.includes('/api/heartbeat'), 'GET /agent-guide.md → 200 OK (마크다운)');

    r = await api('/agent-guide.json');
    ok(r.status === 200 && r.json && r.json.ok === true && Array.isArray(r.json.endpoints), 'GET /agent-guide.json → 200 OK (기계용)');

    r = await api('/');
    ok(r.status === 200 && r.text.includes('AI 오피스') && r.text.includes('/app.js'), 'GET / → 200 OK (index.html)');

    r = await api('/styles.css');
    ok(r.status === 200 && r.text.includes('--accent'), 'GET /styles.css → 200 OK');

    r = await api('/api/agents', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'muse', name: '단비', role: '피클AI 비서', heartbeatSec: 20 })
    });
    ok(r.status === 200 && r.json.agent.name === '단비' && r.json.agent.heartbeatSec === 20, 'PUT /api/agents → 이름/역할/주기 수정');

    r = await api('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '테스트 봇', role: '검증', emoji: '🤖' })
    });
    ok(r.status === 200 && r.json.agent && r.json.agent.id, 'POST /api/agents → 에이전트 추가');

    const addedId = r.json && r.json.agent && r.json.agent.id;
    r = await api('/api/agents?id=' + encodeURIComponent(addedId), { method: 'DELETE' });
    ok(r.status === 200 && r.json.ok === true, 'DELETE /api/agents → 에이전트 삭제');

    r = await api('/api/messages?room=directive&limit=1');
    ok(r.status === 200 && r.json.messages.length === 1, 'limit 으로 최근 메시지 개수 제한');

    r = await api('/api/messages?room=wrong');
    ok(r.status === 400, '잘못된 room 은 400 으로 거부됨');

    // 조회한 만큼만 확인됨 처리되는지
    const first = await api('/api/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'directive', sender: 'user', target: 'pickle', text: '읽음 테스트 1', isAgent: false })
    });
    const second = await api('/api/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'directive', sender: 'user', target: 'pickle', text: '읽음 테스트 2', isAgent: false })
    });
    const firstId = first.json.message.id;
    const secondId = second.json.message.id;

    r = await api('/api/messages?room=directive&agent=pickle&since=' + (firstId - 1) + '&limit=1');
    ok(r.status === 200 && r.json.messages.length === 1 && r.json.messages[0].id === firstId && r.json.messages[0].read === true,
      'limit 으로 가져간 메시지만 확인됨 처리');
    r = await api('/api/messages?room=directive&since=0&limit=50');
    const secondMsg = r.json.messages.find((m) => m.id === secondId);
    ok(secondMsg && secondMsg.read === false, '아직 가져가지 않은 지시는 확인됨이 아님');

    r = await api('/api/unknown');
    ok(r.status === 404 && r.json && r.json.error, '없는 API 주소는 JSON 404');
  } finally {
    const code = await stopServer(ctx.child);
    ok(code === 0, 'SIGTERM 으로 서버가 깔끔하게 종료됨 (exit 0)', 'exit code: ' + code);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

async function authSuite() {
  console.log('\n[2] 접속 키 보호 (포트 3312)');
  const ctx = startServer(3312, { OFFICE_KEY: 'test-secret' });
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    let r = await api('/api/state');
    ok(r.status === 401, '키 없이 API 접근 → 401');

    r = await api('/agent-guide');
    ok(r.status === 401 && r.text.includes('접속 키'), '키 없이 안내서 접근 → 401');

    r = await api('/api/state?key=test-secret');
    ok(r.status === 200, '키와 함께 API 접근 → 200 OK');

    r = await api('/agent-guide?key=test-secret');
    ok(r.status === 200 && r.text.includes('AI 오피스 연결 안내'), '키와 함께 안내서 접근 → 200 OK');

    r = await api('/api/state', { headers: { 'x-office-key': 'test-secret' } });
    ok(r.status === 200, 'x-office-key 헤더로도 접근 가능');

    r = await api('/api/state?key=wrong');
    ok(r.status === 401, '잘못된 키 → 401');
  } finally {
    const code = await stopServer(ctx.child);
    ok(code === 0, '접속 키 서버도 깔끔하게 종료됨', 'exit code: ' + code);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 스모크 테스트');
  try {
    await mainSuite();
    await authSuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
