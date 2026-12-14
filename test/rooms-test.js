#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — 멀티 룸 · 업무 분담판 · 설정 · 백업/복구 테스트
 * 실행: node test/rooms-test.js
 *
 * 1) /api/state 의 기존 모양(rooms.directive.lastId 등)이 그대로인지
 * 2) 주제별 작업방 만들기/이름 바꾸기/지우기, 기본 방 보호
 * 3) 방마다 메시지·회의·분담판이 따로 도는지
 * 4) 사용자 호칭, 직원 숨기기(@all·멘션에서 빠지는지)
 * 5) 백업 JSON 내려받기 / 복구 (서버를 다시 켜도 유지되는지)
 * 6) 예전 store.json(version 1)을 읽어도 그대로 동작하는지
 *
 * 임시 데이터 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeApi(base) {
  return async function api(pathname, options) {
    const res = await fetch(base + pathname, Object.assign({ signal: AbortSignal.timeout(8000) }, options));
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* not json */ }
    return { status: res.status, text, json, headers: res.headers };
  };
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

function startServer(port, dataDir) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-rooms-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      OFFICE_DATA: dir,
      GEMINI_API_KEY: '',
      EXAONE_API_KEY: '',
      NVIDIA_API_KEY: ''
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, dataDir: dir, logs, base: 'http://127.0.0.1:' + port };
}

const post = (api, pathname, body) => api(pathname, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {})
});

const patch = (api, pathname, body) => api(pathname, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {})
});

const put = (api, pathname, body) => api(pathname, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {})
});

/* ------------------------------ 1) 기본 모양 ------------------------------ */

async function shapeSuite() {
  console.log('\n[1] /api/state 모양 (기존 호환 + 새 필드) — 포트 3331');
  const ctx = startServer(3331);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    let r = await api('/api/state');
    const st = r.json || {};

    ok(st.rooms && typeof st.rooms.directive.lastId === 'number', '기존 rooms.directive.lastId 가 그대로 있음');
    ok(st.rooms && typeof st.rooms.chat.lastId === 'number', '기존 rooms.chat.lastId 가 그대로 있음');
    ok(st.meeting && st.meeting.active === false, '기존 meeting 필드가 chat 방 회의를 가리킴');
    ok(Array.isArray(st.roomList) && st.roomList.length === 2, 'roomList 에 기본 방 2개');
    ok(st.roomList.every((x) => x.builtin === true && x.deletable === false), '기본 방은 builtin · 삭제 불가');
    ok(st.roomList.every((x) => Array.isArray(x.board.members)), 'roomList 각 방에 업무 분담판이 있음');
    ok(st.messagesByRoom && st.messagesByRoom.directive && st.messagesByRoom.chat, 'messagesByRoom 이 있음');
    ok(st.meetingsByRoom && st.meetingsByRoom.directive && st.meetingsByRoom.chat, 'meetingsByRoom 이 있음');
    ok(st.meetingsByRoom.chat.active === false && st.meetingsByRoom.directive.active === false, '방마다 회의 상태가 따로');
    ok(st.office && st.office.userNickname === '사용자', '기본 호칭은 사용자');
    ok(st.office && st.office.settings && Array.isArray(st.office.settings.hiddenAgents), '설정에 hiddenAgents 배열');
    ok(st.office && st.office.exaone && st.office.nvidia, 'office.exaone / office.nvidia 상태가 노출됨');

    r = await api('/api/rooms');
    ok(r.status === 200 && Array.isArray(r.json.rooms) && r.json.rooms.length === 2, 'GET /api/rooms → 기본 방 2개');
    ok(r.json && r.json.maxRooms >= 10, '방 최대 개수가 안내됨');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* ------------------------------ 2) 작업방 CRUD ------------------------------ */

async function roomSuite() {
  console.log('\n[2] 주제별 작업방 만들기·이름 바꾸기·지우기 — 포트 3332');
  const ctx = startServer(3332);
  const api = makeApi(ctx.base);
  let roomId = null;
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    let r = await post(api, '/api/rooms', { name: '오키나와 여행', emoji: '🏝' });
    ok(r.status === 200 && r.json.ok === true && r.json.room, 'POST /api/rooms → 새 작업방');
    roomId = r.json && r.json.room && r.json.room.id;
    ok(/^r_[A-Za-z0-9_-]+$/.test(roomId || ''), '방 id 가 r_ 형식', String(roomId));
    ok(r.json.room.name === '오키나와 여행' && r.json.room.emoji === '🏝', '이름·아이콘이 그대로 저장됨');
    ok(r.json.room.deletable === true && r.json.room.builtin === false, '만든 방은 지울 수 있음');
    ok(r.json.room.href === '?room=' + encodeURIComponent(roomId), '방 바로가기 주소가 있음');

    r = await post(api, '/api/rooms', { name: '' });
    ok(r.status === 400 && r.json.error.code === 'INVALID_NAME', '빈 이름은 400');

    r = await post(api, '/api/rooms', { name: 'x'.repeat(60) });
    ok(r.status === 200 && Array.from(r.json.room.name).length <= 40, '너무 긴 이름은 40자로 잘림');
    const longRoomId = r.json.room.id;
    await api('/api/rooms/' + longRoomId, { method: 'DELETE' });

    // 방마다 메시지가 따로
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '비서실 지시입니다.' });
    ok(r.status === 200, '비서실 지시 전송');
    r = await post(api, '/api/messages', { room: roomId, sender: 'user', text: '오키나와 일정 짜줘' });
    ok(r.status === 200 && r.json.message.room === roomId, '작업방에 메시지 전송');
    ok(Array.isArray(r.json.message.mentions), '작업방 메시지에도 mentions 필드가 있음');

    r = await api('/api/messages?room=' + roomId);
    ok(r.status === 200 && r.json.messages.length === 1, '작업방에는 그 방 메시지만');
    r = await api('/api/messages?room=directive');
    ok(r.status === 200 && r.json.messages.length === 1, '비서실 방은 그대로');
    r = await api('/api/state');
    ok(r.json.rooms[roomId] && r.json.rooms[roomId].count === 1, 'state.rooms[방id] 에 개수가 담김');
    ok(r.json.messagesByRoom[roomId].count === 1, 'messagesByRoom 에도 담김');

    r = await api('/api/messages?room=nosuchroom');
    ok(r.status === 400 && r.json.error.code === 'UNKNOWN_ROOM', '없는 방 조회는 400');
    ok(Array.isArray(r.json.rooms) && r.json.rooms.length >= 3, '400 응답에 지금 있는 방 목록이 담김');

    // 이름·아이콘 바꾸기
    r = await patch(api, '/api/rooms/' + roomId, { name: '오키나와 3박4일', emoji: '🌺' });
    ok(r.status === 200 && r.json.room.name === '오키나와 3박4일' && r.json.room.emoji === '🌺', 'PATCH /api/rooms/:id → 이름·아이콘 변경');

    // 기본 방 보호
    r = await patch(api, '/api/rooms/chat', { name: '바꿔보기' });
    ok(r.status === 403 && r.json.error.code === 'ROOM_LOCKED', '기본 방 이름 변경은 403 ROOM_LOCKED');
    r = await api('/api/rooms/directive', { method: 'DELETE' });
    ok(r.status === 400 && r.json.error.code === 'ROOM_LOCKED', '비서실 지시 방 삭제는 400');
    r = await api('/api/rooms/chat', { method: 'DELETE' });
    ok(r.status === 400 && r.json.error.code === 'ROOM_LOCKED', '채팅방 삭제는 400');
    r = await api('/api/rooms/nope', { method: 'DELETE' });
    ok(r.status === 404, '없는 방 삭제는 404');

    // 방 안 메시지 하나 지우기 / 방 비우기
    r = await api('/api/messages?room=' + roomId, { method: 'DELETE' });
    ok(r.status === 200 && r.json.deleted >= 1, '작업방 대화 비우기');
    r = await api('/api/messages?room=' + roomId);
    ok(r.json.messages.length === 0, '비운 뒤에는 메시지가 없음');

    // 방 지우기
    await post(api, '/api/messages', { room: roomId, sender: 'user', text: '지워질 메시지' });
    r = await api('/api/rooms/' + roomId, { method: 'DELETE' });
    ok(r.status === 200 && r.json.deleted === roomId && r.json.removedMessages === 1, 'DELETE /api/rooms/:id → 방과 메시지 삭제', JSON.stringify(r.json));
    r = await api('/api/messages?room=' + roomId);
    ok(r.status === 400, '지운 방은 조회할 수 없음');
    r = await api('/api/state');
    ok(!r.json.roomList.some((x) => x.id === roomId), 'roomList 에서도 사라짐');
    roomId = null;
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* --------------------- 3) 방마다 독립된 회의 · 분담판 --------------------- */

async function independenceSuite() {
  console.log('\n[3] 방마다 독립된 회의·업무 분담판 — 포트 3333');
  const ctx = startServer(3333);
  const api = makeApi(ctx.base);
  let roomA = null;
  let roomB = null;
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    let r = await post(api, '/api/rooms', { name: '매장 정산' });
    roomA = r.json.room.id;
    r = await post(api, '/api/rooms', { name: '오키나와 여행' });
    roomB = r.json.room.id;

    // 작업방 회의 시작 (room 지정)
    r = await post(api, '/api/meeting', { action: 'start', room: roomA, maxTurns: 2, order: ['muse', 'pickle'] });
    ok(r.status === 200 && r.json.meeting.active === true && r.json.room === roomA, '작업방에서 회의 시작');
    ok(r.json.meeting.nextAgentId === 'muse', '첫 차례는 순서의 첫 직원');

    r = await api('/api/state');
    ok(r.json.meetingsByRoom[roomA].active === true, '그 방의 회의만 진행 중');
    ok(r.json.meetingsByRoom.chat.active === false && r.json.meetingsByRoom[roomB].active === false, '다른 방 회의는 그대로 대기');
    ok(r.json.meeting.active === false, '기존 meeting(chat) 도 그대로 대기');

    // 차례 아닌 직원은 409
    r = await post(api, '/api/messages', { room: roomA, sender: 'pickle', text: '새치기', isAgent: true });
    ok(r.status === 409 && r.json.error.code === 'OUT_OF_TURN', '작업방에서도 차례가 아니면 409');
    ok(r.json.error && r.json.meeting && r.json.meeting.room === roomA, '409 응답의 회의 정보가 그 방 것');

    r = await post(api, '/api/messages', { room: roomA, sender: 'muse', text: '정산표부터 볼게요.', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'pickle', '발언하면 그 방의 턴이 넘어감');
    r = await post(api, '/api/messages', { room: roomA, sender: 'pickle', text: '마감했어요.', isAgent: true });
    ok(r.status === 200 && r.json.meetingEnded === true, '그 방의 최대 턴을 채우면 자동 종료');
    r = await api('/api/state');
    ok(r.json.meetingsByRoom[roomA].active === false, '종료 후 그 방 회의만 비활성');

    // 다른 방은 영향 없음 — chat 방에서 회의 시작해도 roomA 영향 없음
    r = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 2, order: ['muse', 'pickle'] });
    ok(r.status === 200 && r.json.meeting.active === true, 'chat 방 회의는 따로 시작됨');
    r = await api('/api/state');
    ok(r.json.meetingsByRoom[roomA].active === false && r.json.meetingsByRoom[roomB].active === false, '작업방 회의는 그대로 대기');
    await post(api, '/api/meeting', { action: 'stop', room: 'chat' });

    // 업무 분담판
    r = await patch(api, '/api/rooms/' + roomA + '/assignments', {
      assignments: [
        { id: 'muse', role: '정산표 검토', note: '마감 후 30분 내' },
        { id: 'pickle', role: '영수증 정리' }
      ]
    });
    ok(r.status === 200 && Array.isArray(r.json.assignments), 'PATCH /api/rooms/:id/assignments → 저장');
    const museRow = (r.json.assignments || []).find((a) => a.id === 'muse');
    ok(museRow && museRow.role === '정산표 검토' && museRow.note === '마감 후 30분 내', '역할·메모가 저장됨');

    r = await api('/api/state');
    const boardA = r.json.roomList.find((x) => x.id === roomA).board;
    const memberA = boardA.members.find((m) => m.id === 'muse');
    ok(memberA && memberA.role === '정산표 검토', '분담판 보기에 역할이 반영됨');
    const boardB = r.json.roomList.find((x) => x.id === roomB).board;
    const memberB = boardB.members.find((m) => m.id === 'muse');
    ok(memberB && memberB.role !== '정산표 검토', '다른 방 분담판에는 영향 없음');

    ok(boardA.summary && boardA.summary.length > 0 && boardA.summary.indexOf('\n') < 0, '분담판 1줄 요약이 있음', boardA.summary);
    ok(['대기', '협업 중', '회의 중'].indexOf(boardA.phaseLabel) >= 0, 'phaseLabel 이 대기/협업 중/회의 중 중 하나', boardA.phaseLabel);
    ok(boardA.members.every((m) => typeof m.statusLabel === 'string' && m.statusLabel.length > 0), '직원마다 현재 상태 문구가 있음');

    r = await patch(api, '/api/rooms/' + roomA + '/assignments', { id: 'nobody', role: '??' });
    ok(r.status === 400 && r.json.error.code === 'UNKNOWN_AGENT', '없는 직원 id 는 400');

    // 분담판이 시스템 프롬프트에 실리는지는 AI 직원 테스트에서 확인합니다.
    r = await patch(api, '/api/rooms/' + roomA + '/assignments', { assignments: [{ id: 'muse', role: '', note: '' }] });
    ok(r.status === 200 && !(r.json.assignments.find((a) => a.id === 'muse').role), '빈 역할은 지워짐');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* ------------------------- 4) 호칭 · 직원 숨기기 ------------------------- */

async function settingsSuite() {
  console.log('\n[4] 사용자 호칭 · 직원 숨기기 — 포트 3334');
  const ctx = startServer(3334);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    let r = await put(api, '/api/settings', { userNickname: '대표님' });
    ok(r.status === 200 && r.json.settings.userNickname === '대표님', 'PUT /api/settings → 호칭 저장');
    r = await api('/api/settings');
    ok(r.status === 200 && r.json.settings.userNickname === '대표님', 'GET /api/settings → 호칭 조회');
    r = await api('/api/state');
    ok(r.json.office.userNickname === '대표님', '/api/state 에도 호칭이 반영됨');

    r = await put(api, '/api/settings', { userNickname: '가'.repeat(30) });
    ok(r.status === 400 && r.json.error.code === 'INVALID_NICKNAME', '너무 긴 호칭은 400');
    r = await put(api, '/api/settings', { userNickname: '' });
    ok(r.status === 200 && r.json.settings.userNickname === '사용자', '빈 호칭은 기본값(사용자)으로');

    // 직원 숨기기
    r = await put(api, '/api/agents', { id: 'pickle', hidden: true });
    ok(r.status === 200 && r.json.agent.hidden === true && r.json.agent.status === '숨김', 'PUT /api/agents { hidden: true }');
    r = await api('/api/state');
    ok(r.json.office.settings.hiddenAgents.indexOf('pickle') >= 0, '설정에 숨긴 직원이 기록됨');

    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@all 각자 한 줄씩' });
    ok(r.status === 200 && r.json.targets.indexOf('pickle') < 0 && r.json.targets.indexOf('muse') >= 0,
      '@all 에 숨긴 직원은 빠짐', JSON.stringify(r.json.targets));
    ok(r.json.targets.length === 1, '@all 은 보이는 직원에게만 전달');

    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@피클AI 이거 봐줘' });
    ok(r.status === 200 && r.json.targets.indexOf('pickle') < 0, '숨긴 직원을 @이름 으로 불러도 전달되지 않음');

    // 다시 보이기
    r = await put(api, '/api/agents', { id: 'pickle', hidden: false });
    ok(r.status === 200 && r.json.agent.hidden === false, '다시 보이기');
    r = await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '@all 다시 한 줄씩' });
    ok(r.json.targets.indexOf('pickle') >= 0, '다시 켜면 @all 에 포함됨');

    r = await api('/api/state');
    const melon = r.json.agents.find((a) => a.id === 'pickle');
    ok(melon && melon.hidden === false, 'state.agents 의 hidden 이 false 로 돌아옴');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* ---------------------------- 5) 백업 / 복구 ---------------------------- */

async function backupSuite() {
  console.log('\n[5] 백업 / 복구 — 포트 3335');
  const ctx = startServer(3335);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    await post(api, '/api/messages', { room: 'directive', sender: 'user', target: 'muse', text: '백업 전 지시' });
    let r = await post(api, '/api/rooms', { name: '백업 방', emoji: '💾' });
    const roomId = r.json.room.id;
    await post(api, '/api/messages', { room: roomId, sender: 'user', text: '방 메시지' });
    await put(api, '/api/settings', { userNickname: '사장님' });
    await patch(api, '/api/rooms/' + roomId + '/assignments', { id: 'muse', role: '백업 역할' });

    r = await api('/api/backup');
    const disposition = r.headers.get('content-disposition') || '';
    ok(r.status === 200, 'GET /api/backup → 200');
    ok(/attachment/.test(disposition) && /ai-office-backup-\d{8}\.json/.test(disposition), 'JSON 파일로 내려옴', disposition);
    ok(r.json && r.json.kind === 'ai-office-backup' && r.json.exportedAt, '백업 종류·시각이 담김');
    const payload = r.json;
    ok(payload.store && Array.isArray(payload.store.messages) && payload.store.messages.length === 2, '메시지 2건이 담김');
    ok(payload.store.roomList.length === 3, '방 3개가 담김');
    ok(payload.store.settings.userNickname === '사장님', '호칭도 담김');
    const savedRoom = payload.store.roomList.find((x) => x.id === roomId);
    ok(savedRoom && savedRoom.assignments.muse.role === '백업 역할', '분담판 역할도 담김');

    // 백업한 뒤에 지워 보고, 복구해서 돌아오는지
    await api('/api/rooms/' + roomId, { method: 'DELETE' });
    await api('/api/messages?room=directive', { method: 'DELETE' });
    await put(api, '/api/settings', { userNickname: '사용자' });
    r = await api('/api/state');
    ok(r.json.roomList.length === 2 && r.json.rooms.directive.count === 0, '백업 후 지운 상태 확인');

    r = await post(api, '/api/backup/restore', payload);
    ok(r.status === 200 && r.json.restored === true, 'POST /api/backup/restore → 복구');
    ok(r.json.messages === 2 && r.json.rooms === 3, '복구 결과에 메시지·방 수가 담김', JSON.stringify({ m: r.json.messages, r: r.json.rooms }));
    r = await api('/api/state');
    ok(r.json.roomList.length === 3 && r.json.rooms.directive.count === 1, '방과 메시지가 되살아남');
    ok(r.json.office.userNickname === '사장님', '호칭도 되살아남');
    const restoredRoom = r.json.roomList.find((x) => x.id === roomId);
    ok(restoredRoom && restoredRoom.name === '백업 방' && restoredRoom.assignments.some((a) => a.role === '백업 역할'), '방 이름·분담판도 되살아남');

    r = await post(api, '/api/backup/restore', { hello: 'world' });
    ok(r.status === 400 && r.json.error.code === 'INVALID_BACKUP', '백업이 아닌 JSON 은 400');

    // 예전 기본 순서(직원 목록 순서 그대로)로 저장된 백업을 복구하면 새 기본 순서로 맞춰짐
    const legacyPayload = JSON.parse(JSON.stringify(payload));
    legacyPayload.store.meetings.chat.order = ['muse', 'pickle'];
    r = await post(api, '/api/backup/restore', legacyPayload);
    ok(r.status === 200 && r.json.restored === true, '예전 기본 순서가 든 백업도 복구됨');
    r = await api('/api/state');
    ok(JSON.stringify(r.json.meeting.order) === JSON.stringify(['pickle', 'muse']),
      '예전 기본 순서는 새 기본 순서(제미나이→피클AI→메타 뮤즈→엔비디아→엑사원)로 바뀜',
      JSON.stringify(r.json.meeting.order));

    // 회의 제한 시간 기본값이 10 → 30분으로 바뀐 뒤의 백업 복구
    // 대기 중 회의의 옛 기본값(10분)은 30분으로 옮기고, 진행 중이거나 직접 고른 10분은 그대로 둡니다.
    const durPayload = JSON.parse(JSON.stringify(payload));
    durPayload.store.meetings.chat = Object.assign({}, durPayload.store.meetings.chat, {
      active: false, durationMinutes: 10, durationChosen: false
    });
    r = await post(api, '/api/backup/restore', durPayload);
    ok(r.status === 200 && r.json.restored === true, '옛 기본 10분이 든 백업도 복구됨');
    r = await api('/api/state');
    ok(r.json.meeting.durationMinutes === 30, '대기 중 회의의 옛 기본값 10분은 30분으로 옮겨짐',
      String(r.json.meeting.durationMinutes));

    const activeDurPayload = JSON.parse(JSON.stringify(payload));
    activeDurPayload.store.meetings.chat = Object.assign({}, activeDurPayload.store.meetings.chat, {
      active: true, durationMinutes: 10, durationChosen: false, turnCount: 0,
      startedAt: new Date().toISOString(), endedAt: null, nextAgentId: 'pickle'
    });
    r = await post(api, '/api/backup/restore', activeDurPayload);
    ok(r.status === 200 && r.json.restored === true, '진행 중 10분 회의가 든 백업도 복구됨');
    r = await api('/api/state');
    ok(r.json.meeting.active === true && r.json.meeting.durationMinutes === 10,
      '진행 중인 회의의 시간은 건드리지 않음', String(r.json.meeting.durationMinutes));
    await post(api, '/api/meeting', { action: 'stop', room: 'chat' });

    const chosenDurPayload = JSON.parse(JSON.stringify(payload));
    chosenDurPayload.store.meetings.chat = Object.assign({}, chosenDurPayload.store.meetings.chat, {
      active: false, durationMinutes: 10, durationChosen: true
    });
    r = await post(api, '/api/backup/restore', chosenDurPayload);
    ok(r.status === 200 && r.json.restored === true, '직접 고른 10분이 든 백업도 복구됨');
    r = await api('/api/state');
    ok(r.json.meeting.durationMinutes === 10, '사용자가 직접 고른 10분은 30분으로 바꾸지 않음',
      String(r.json.meeting.durationMinutes));

    // 재시작해도 유지
    const code = await stopServer(ctx.child);
    ok(code === 0, '서버가 깔끔하게 종료됨');

    const ctx2 = startServer(3336, ctx.dataDir);
    try {
      await waitForServer(ctx2.base, ctx2.child, ctx2.logs);
      const api2 = makeApi(ctx2.base);
      r = await api2('/api/state');
      ok(r.json.roomList.length === 3 && r.json.office.userNickname === '사장님', '재시작해도 방·호칭이 유지됨');
      r = await api2('/api/messages?room=' + roomId);
      ok(r.status === 200 && r.json.messages.length === 1, '재시작해도 방 메시지가 유지됨');
    } finally {
      await stopServer(ctx2.child);
    }
  } finally {
    try { await stopServer(ctx.child); } catch (_) { /* ignore */ }
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* ------------------------ 6) 예전 저장소(version 1) ------------------------ */

async function legacySuite() {
  console.log('\n[6] 예전 store.json 호환 (version 1) — 포트 3337');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-legacy-'));
  const legacy = {
    version: 1,
    createdAt: '2026-12-10T10:00:00.000Z',
    settings: { title: 'AI 오피스', pollSeconds: 25 },
    agents: [
      { id: 'muse', name: '메타 뮤즈', role: 'Meta Muse', subtitle: '아이디어 · 기획', emoji: '🎧', color: '#7c5cf0', heartbeatSec: 25, lastSeen: null },
      { id: 'pickle', name: '피클AI', role: 'Pickle AI', subtitle: '실행 · 정리', emoji: '🥒', color: '#2f9e5f', heartbeatSec: 25, lastSeen: null }
    ],
    messages: [
      {
        id: 1, room: 'directive', sender: 'user', senderName: '나', target: 'muse', text: '예전 지시',
        attachments: [], mentions: [], mentionAll: false, mentionGroup: null,
        isAgent: false, system: false, createdAt: '2026-12-10T10:01:00.000Z', read: true, readAt: null
      },
      {
        id: 2, room: 'chat', sender: 'muse', senderName: '메타 뮤즈', target: null, text: '예전 발언',
        attachments: [], mentions: [], mentionAll: false, mentionGroup: null,
        isAgent: true, system: false, createdAt: '2026-12-10T10:02:00.000Z', read: false, readAt: null
      }
    ],
    meeting: {
      active: true, maxTurns: 4, turnCount: 1, order: ['muse', 'pickle'],
      nextAgentId: 'pickle', startedAt: new Date().toISOString(), endedAt: null, durationMinutes: 10
    },
    seq: 2
  };
  fs.writeFileSync(path.join(dataDir, 'store.json'), JSON.stringify(legacy), 'utf8');

  const ctx = startServer(3337, dataDir);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    let r = await api('/api/state');
    ok(r.status === 200, '예전 저장소로도 서버가 뜸');
    ok(r.json.rooms.directive.count === 1 && r.json.rooms.chat.count === 1, '예전 메시지가 그대로 살아 있음');
    ok(r.json.roomList.length === 2 && r.json.roomList.every((x) => x.builtin), '기본 방 2개가 자동으로 채워짐');
    ok(r.json.meeting.active === true && r.json.meeting.nextAgentId === 'pickle', '예전 회의 상태가 chat 방 회의로 이어짐');
    ok(r.json.meetingsByRoom.directive.active === false, '지시 방에는 빈 회의 상태가 생김');
    ok(r.json.meetingsByRoom.directive.durationMinutes === 30, '새로 생긴 회의의 제한 시간은 기본 30분',
      String(r.json.meetingsByRoom.directive.durationMinutes));
    ok(r.json.meetingsByRoom.chat.durationMinutes === 10, '예전에 진행 중이던 10분 회의는 시간이 그대로',
      String(r.json.meetingsByRoom.chat.durationMinutes));
    ok(r.json.office.userNickname === '사용자', '호칭 기본값이 채워짐');

    r = await post(api, '/api/messages', { room: 'chat', sender: 'pickle', text: '이어서 발언합니다.', isAgent: true });
    ok(r.status === 200 && r.json.nextAgentId === 'muse', '예전 회의도 그대로 이어짐');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('AI 오피스 멀티 룸 · 분담판 · 백업 테스트');
  try {
    await shapeSuite();
    await roomSuite();
    await independenceSuite();
    await settingsSuite();
    await backupSuite();
    await legacySuite();
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
