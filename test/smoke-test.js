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
    // GEMINI_API_KEY 를 비워 두어 기본 에이전트 2명 기준으로 검사합니다.
    env: Object.assign({}, process.env, { PORT: String(port), OFFICE_DATA: dataDir, GEMINI_API_KEY: '' }, extraEnv || {}),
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
    ok(JSON.stringify(r.json.meeting.order) === JSON.stringify(['pickle', 'muse']),
      '기본 회의 순서는 정해진 순서(제미나이→피클AI→메타 뮤즈→엔비디아→엑사원)에서 지금 있는 직원만 남김',
      JSON.stringify(r.json.meeting.order));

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

    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 20, order: ['muse', 'pickle'] })
    });
    ok(r.status === 200 && r.json.meeting.active === true && r.json.meeting.maxTurns === 20, '20턴처럼 긴 회의도 시작할 수 있음 (maxTurns 20 유지)');
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' })
    });
    ok(r.status === 200 && r.json.meeting.active === false, '20턴 회의도 중간에 멈출 수 있음');

    // 회의 제한 시간: 따로 안 보내면 기본 30분, 보내면 그 시간 그대로
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 12, order: ['muse', 'pickle'] })
    });
    ok(r.status === 200 && r.json.meeting.durationMinutes === 30, '회의 시간을 안 보내면 기본 30분',
      String(r.json && r.json.meeting && r.json.meeting.durationMinutes));
    ok(r.json.meeting.durationChosen === false, '시간을 안 보낸 회의는 아직 직접 고른 시간이 아님',
      String(r.json && r.json.meeting && r.json.meeting.durationChosen));
    const defaultMeetingEndsAt = Date.parse(r.json.meeting.endsAt) - Date.parse(r.json.meeting.startedAt);
    ok(Math.round(defaultMeetingEndsAt / 60000) === 30, '기본 회의의 자동 종료 시각도 30분 뒤',
      String(defaultMeetingEndsAt / 60000) + '분');
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' })
    });
    ok(r.status === 200 && r.json.meeting.active === false, '기본 30분 회의도 중간에 멈출 수 있음');

    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 12, durationMinutes: 60, order: ['muse', 'pickle'] })
    });
    ok(r.status === 200 && r.json.meeting.durationMinutes === 60, '보낸 회의 시간(60분)이 그대로 적용됨',
      String(r.json && r.json.meeting && r.json.meeting.durationMinutes));
    ok(r.json.meeting.durationChosen === true, '직접 고른 시간은 durationChosen 으로 표시됨');
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' })
    });
    ok(r.status === 200 && r.json.meeting.durationMinutes === 60, '회의를 끝내도 고른 60분이 남음',
      String(r.json && r.json.meeting && r.json.meeting.durationMinutes));

    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 12, durationMinutes: 10, order: ['muse', 'pickle'] })
    });
    ok(r.status === 200 && r.json.meeting.durationMinutes === 10, '10분도 고를 수 있음', String(r.json && r.json.meeting && r.json.meeting.durationMinutes));
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' })
    });
    ok(r.status === 200 && r.json.meeting.durationMinutes === 10, '직접 고른 10분은 회의가 끝나도 10분 그대로',
      String(r.json && r.json.meeting && r.json.meeting.durationMinutes));
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 12, durationMinutes: 999, order: ['muse', 'pickle'] })
    });
    ok(r.status === 200 && r.json.meeting.durationMinutes === 240, '너무 긴 시간은 240분으로 잘림',
      String(r.json && r.json.meeting && r.json.meeting.durationMinutes));
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' })
    });
    ok(r.status === 200 && r.json.meeting.active === false, '시간 시험 회의도 정리됨');

    // 기본 발언 순서: 제미나이 → 피클AI → 메타 뮤즈 → 엔비디아 → 엑사원 (없는 직원은 빠짐)
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', maxTurns: 4 })
    });
    ok(r.status === 200 && JSON.stringify(r.json.meeting.order) === JSON.stringify(['pickle', 'muse'])
      && r.json.meeting.nextAgentId === 'pickle', '순서를 안 보내면 기본 순서로 회의가 시작됨', JSON.stringify(r.json.meeting.order));
    r = await api('/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' })
    });
    ok(r.status === 200 && r.json.meeting.active === false, '기본 순서 회의도 종료됨');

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

    /* ---------------- 말풍선 하나 지우기 (DELETE /api/messages/:id) ---------------- */

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'directive', sender: 'user', target: 'muse', text: '지울 말풍선입니다.', isAgent: false })
    });
    const delId = r.json && r.json.message && r.json.message.id;
    r = await api('/api/messages/' + delId, { method: 'DELETE' });
    ok(r.status === 200 && r.json.ok === true && r.json.deleted.id === delId, 'DELETE /api/messages/:id → 말풍선 하나 삭제');
    ok(r.json && r.json.room === 'directive' && typeof r.json.remaining === 'number', '삭제 응답에 방과 남은 개수가 담김');

    r = await api('/api/messages?room=directive&limit=200');
    ok(!r.json.messages.some((m) => m.id === delId), '지운 메시지는 목록에서 사라짐');

    r = await api('/api/messages/' + delId, { method: 'DELETE' });
    ok(r.status === 404 && r.json.error.code === 'MESSAGE_NOT_FOUND', '이미 지운 id 를 또 지우면 404');

    r = await api('/api/messages/999999', { method: 'DELETE' });
    ok(r.status === 404 && r.json.error.code === 'MESSAGE_NOT_FOUND', '없는 메시지 id → 404');

    r = await api('/api/messages/abc', { method: 'DELETE' });
    ok(r.status === 400 && r.json.error.code === 'INVALID_ID', '숫자가 아닌 id → 400');

    // 에이전트 답장 말풍선도 지울 수 있음
    r = await api('/api/messages?room=directive&limit=200');
    const agentMsg = (r.json.messages || []).find((m) => m.isAgent);
    ok(!!agentMsg, '지울 에이전트 답장이 있음');
    r = await api('/api/messages/' + agentMsg.id, { method: 'DELETE' });
    ok(r.status === 200 && r.json.deleted.id === agentMsg.id, '에이전트 답장도 하나씩 삭제 가능');

    /* ---------------- 사진·파일 첨부 ---------------- */

    // 1x1 투명 PNG
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: '점심 메뉴.png', mimeType: 'image/png', dataBase64: pngBase64 })
    });
    ok(r.status === 200 && r.json && r.json.ok === true && r.json.file && r.json.file.url,
      'POST /api/upload (이미지) → 200 OK 와 url', r.text.slice(0, 200));
    const pngFile = (r.json && r.json.file) || {};
    ok(pngFile.name === '점심 메뉴.png', '업로드 응답에 원래 파일명이 유지됨');
    ok(pngFile.mimeType === 'image/png', '업로드 응답에 mimeType 이 담김');
    ok(/^\/uploads\/[A-Za-z0-9._-]+$/.test(pngFile.url || ''), '저장 파일명은 안전한 ASCII 이름');
    ok(pngFile.size === Buffer.from(pngBase64, 'base64').length, '업로드 응답의 size 가 실제 바이트 수와 같음');

    r = await api(pngFile.url);
    ok(r.status === 200 && r.text.length > 0, 'GET ' + pngFile.url + ' → 200 OK');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        room: 'directive', sender: 'user', target: 'muse', text: '', isAgent: false,
        attachments: [{ name: pngFile.name, url: pngFile.url, mimeType: pngFile.mimeType, size: pngFile.size }]
      })
    });
    ok(r.status === 200 && r.json && r.json.message && r.json.message.attachments.length === 1,
      '텍스트 없이 첨부만 있는 메시지 전송 → 200 OK');
    const attachMsgId = r.json && r.json.message && r.json.message.id;
    ok(r.json && r.json.message && r.json.message.attachments[0].url === pngFile.url, '메시지에 첨부 url 이 보존됨');

    r = await api('/api/messages?room=directive&since=' + (attachMsgId - 1));
    const attachMsg = r.json && r.json.messages.find((m) => m.id === attachMsgId);
    ok(attachMsg && attachMsg.attachments && attachMsg.attachments[0].name === '점심 메뉴.png',
      'GET /api/messages 응답에도 attachments 가 포함됨');

    const xlsxBase64 = Buffer.from('fake-xlsx-bytes').toString('base64');
    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: '견적서.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', dataBase64: xlsxBase64 })
    });
    ok(r.status === 200 && r.json.file.url.endsWith('.xlsx'), '엑셀 파일 업로드 → .xlsx 로 저장됨');
    const sheetUrl = r.json.file.url;

    const sheetRes = await fetch(ctx.base + sheetUrl);
    ok(sheetRes.status === 200, 'GET ' + sheetUrl + ' → 200 OK');
    ok(/attachment/.test(sheetRes.headers.get('content-disposition') || ''), '이미지가 아닌 파일은 attachment 로 내려받게 헤더 처리');
    ok(/spreadsheetml\.sheet/.test(sheetRes.headers.get('content-type') || ''), '엑셀 파일의 Content-Type 이 올바름');
    await sheetRes.arrayBuffer();

    const pngRes = await fetch(ctx.base + pngFile.url);
    ok(/image\/png/.test(pngRes.headers.get('content-type') || ''), '이미지의 Content-Type 이 image/png');
    ok(/inline/.test(pngRes.headers.get('content-disposition') || ''), '이미지는 inline 으로 바로 보여 줌');
    await pngRes.arrayBuffer();

    // data URL 통째로 넣기
    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'data-url.png', dataBase64: 'data:image/png;base64,' + pngBase64 })
    });
    ok(r.status === 200 && r.json.file.mimeType === 'image/png', 'data: URL 형태로 넣어도 mimeType 을 읽어냄');

    // 거부 케이스
    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mimeType: 'image/png', dataBase64: pngBase64 })
    });
    ok(r.status === 400 && r.json.error.code === 'MISSING_FILENAME', 'filename 없이 업로드 → 400');

    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'broken.png', mimeType: 'image/png', dataBase64: '!!!not-base64!!!' })
    });
    ok(r.status === 400 && r.json.error.code === 'INVALID_BASE64', '잘못된 base64 → 400');

    // 업로드 한도는 30MB 입니다. 안내서 JSON(limits)으로 확인합니다.
    r = await api('/agent-guide.json');
    ok(r.json && r.json.limits && r.json.limits.maxUploadBytes === 30 * 1024 * 1024, '안내서 JSON 에 업로드 한도 30MB 가 실림');

    // 예전 5MB 경계를 넘는 6MB 파일은 이제 통과해야 합니다.
    let midBase64 = Buffer.alloc(6 * 1024 * 1024, 7).toString('base64');
    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ filename: 'mid.bin', mimeType: 'application/octet-stream', dataBase64: midBase64 })
    });
    ok(r.status === 200 && r.json && r.json.file && r.json.file.size === 6 * 1024 * 1024, '5MB 를 넘는 6MB 파일 업로드 → 200 OK', r.text.slice(0, 200));
    midBase64 = null;
    // 30MB 초과 거부는 [3] 에서 작은 한도로 같은 검사 코드를 확인합니다. (테스트 메모리 절약)

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'directive', sender: 'user', target: 'muse', text: '', isAgent: false })
    });
    ok(r.status === 400, '텍스트도 첨부도 없으면 400');

    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        room: 'directive', sender: 'user', target: 'muse', text: '이상한 첨부', isAgent: false,
        attachments: [{ name: 'x', url: 'javascript:alert(1)' }, { name: 'ok.png', url: pngFile.url, mimeType: 'image/png' }]
      })
    });
    ok(r.status === 200 && r.json.message.attachments.length === 1, 'http(s)/uploads 가 아닌 첨부 url 은 걸러짐');

    // 에이전트도 첨부를 보낼 수 있음 (회의방 순서 무관하게 directive 방)
    r = await api('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        room: 'directive', sender: 'muse', isAgent: true, text: '견적서 보내드려요.',
        attachments: [{ name: '견적서.xlsx', url: sheetUrl, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 15 }]
      })
    });
    ok(r.status === 200 && r.json.message.attachments.length === 1 && r.json.message.isAgent === true, '에이전트 답장에도 첨부 가능');

    r = await api('/uploads/..%2Fstore.json');
    ok(r.status === 404 || r.status === 400 || r.status === 403, '경로 탐색 업로드 요청은 거부됨', 'status ' + r.status);

    r = await api('/uploads/nosuchfile.png');
    ok(r.status === 404, '없는 업로드 파일 → 404');

    r = await api('/agent-guide.md');
    ok(r.status === 200 && r.text.includes('/api/upload') && r.text.includes('attachments'), '안내서에 업로드/첨부 방법이 추가됨');

    r = await api('/agent-guide.json');
    ok(r.status === 200 && r.json.endpoints.some((e) => e.path === '/api/upload'), '기계용 안내서에 /api/upload 가 목록에 있음');

    // 업로드 파일이 실제로 디스크에 쌓였는지
    const uploadsDir = path.join(ctx.dataDir, 'uploads');
    const stored = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir) : [];
    ok(stored.some((f) => f.endsWith('.png')) && stored.some((f) => f.endsWith('.xlsx')), '업로드 파일이 data/uploads/ 에 저장됨');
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

async function limitSuite() {
  console.log('\n[3] 업로드 한도 (포트 3313, 한도를 8KB 로 낮춰 검사)');
  const ctx = startServer(3313, { OFFICE_MAX_UPLOAD_BYTES: String(8 * 1024) });
  const api = makeApi(ctx.base);

  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    // 실제 30MB 한도는 [1] 의 안내서 JSON 과 6MB 업로드로 확인하고,
    // 경계 검사 코드는 작은 한도로 가볍게 돌립니다. (메모리 절약)
    let r = await api('/agent-guide.json');
    ok(r.json && r.json.limits && r.json.limits.maxUploadBytes === 8 * 1024, 'OFFICE_MAX_UPLOAD_BYTES 값이 한도로 반영됨');

    const smallBase64 = Buffer.alloc(6 * 1024, 3).toString('base64');
    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'small.bin', mimeType: 'application/octet-stream', dataBase64: smallBase64 })
    });
    ok(r.status === 200 && r.json && r.json.file && r.json.file.size === 6 * 1024, '한도 안쪽 파일 → 200 OK', r.text.slice(0, 200));

    const bigBase64 = Buffer.alloc(8 * 1024 + 1, 3).toString('base64');
    r = await api('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'big.bin', mimeType: 'application/octet-stream', dataBase64: bigBase64 })
    });
    ok(r.status === 413 && r.json && r.json.error && r.json.error.code === 'FILE_TOO_LARGE', '한도 1바이트 초과 파일 → 413 FILE_TOO_LARGE', r.text.slice(0, 200));
    ok(r.json && r.json.error && /8KB/.test(r.json.error.message || ''), '거부 메시지에 실제 한도가 담김', r.json && r.json.error && r.json.error.message);
  } finally {
    const code = await stopServer(ctx.child);
    ok(code === 0, '한도 테스트 서버도 깔끔하게 종료됨', 'exit code: ' + code);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 스모크 테스트');
  try {
    await mainSuite();
    await authSuite();
    await limitSuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
