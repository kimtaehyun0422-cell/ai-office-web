#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — 대역폭 절감 테스트 (gzip 압축 · 경량 폴링 /api/pulse)
 * 실행: node test/bandwidth-test.js
 *
 * 1) gzip: Accept-Encoding: gzip 이면 JSON·JS 응답이 압축되어 크기가 줄어든다.
 * 2) identity: 감시 스크립트처럼 Accept-Encoding: identity 로 오면 예전처럼 비압축으로 준다.
 * 3) 작은 응답(/health, /api/pulse)은 압축하지 않고, HEAD 에도 길이를 알려 준다.
 * 4) /api/pulse 는 200바이트 안팎이고, 메시지 추가·삭제에 따라 msgRev 가 바뀐다.
 * 5) 설정·방 변경에 따라 stateRev, 회의 시작/종료에 따라 meetingsRev 가 바뀐다.
 * 6) /api/messages 응답에도 msgRev 가 실려, 화면이 바로 서명을 맞출 수 있다.
 *
 * 임시 데이터 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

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
    const buf = Buffer.from(await res.arrayBuffer());
    const encoding = res.headers.get('content-encoding') || '';
    let body = buf;
    if (encoding === 'gzip') {
      try { body = zlib.gunzipSync(buf); } catch (_) { /* 그대로 둡니다 */ }
    }
    const text = body.toString('utf8');
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* not json */ }
    return { status: res.status, text, json, headers: res.headers, rawSize: buf.length, encoding };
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

function startServer(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-bandwidth-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      OFFICE_DATA: dir,
      GEMINI_API_KEY: '',
      EXAONE_API_KEY: '',
      NVIDIA_API_KEY: '',
      GROQ_API_KEY: ''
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

const put = (api, pathname, body) => api(pathname, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {})
});

const gz = { headers: { 'Accept-Encoding': 'gzip' } };
const identity = { headers: { 'Accept-Encoding': 'identity' } };

// fetch 는 gzip 을 알아서 풀어 버려서 "전송된 바이트"를 셀 수 없습니다.
// 압축 효과를 확인할 때는 http 로 받은 그대로의 바이트 수를 씁니다.
function fetchRaw(base, pathname, acceptEncoding) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + pathname, { headers: { 'Accept-Encoding': acceptEncoding || 'identity' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const encoding = String(res.headers['content-encoding'] || '');
        let body = buf;
        if (encoding === 'gzip') {
          try { body = zlib.gunzipSync(buf); } catch (_) { /* 그대로 */ }
        }
        let json = null;
        try { json = JSON.parse(body.toString('utf8')); } catch (_) { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, wireSize: buf.length, bodySize: body.length, encoding, json });
      });
    });
    req.on('error', reject);
    req.setTimeout(8000, () => { req.destroy(new Error('timeout')); });
  });
}

async function seedMessages(api, room, count) {
  for (let i = 0; i < count; i += 1) {
    await post(api, '/api/messages', { room, text: '채우기 ' + i, sender: 'user' });
  }
}

/* --------------------------------- 압축 --------------------------------- */

async function compressionSuite() {
  console.log('\n[1] gzip 압축 / identity 비압축 — 포트 3341');
  const ctx = startServer(3341);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    await seedMessages(api, 'chat', 40);

    let r = await api('/api/state', identity);
    ok(r.status === 200 && r.encoding === '', '/api/state · identity → 압축하지 않음', r.encoding);
    ok(r.json && r.json.ok === true, '/api/state · identity → JSON 그대로 읽힘');
    const plainJson = r.json;

    let wire = await fetchRaw(ctx.base, '/api/state', 'identity');
    const plainSize = wire.wireSize;
    ok(wire.encoding === '' && wire.json && wire.json.ok === true, '/api/state · identity 전송 바이트 측정');

    wire = await fetchRaw(ctx.base, '/api/state', 'gzip');
    ok(wire.encoding === 'gzip', '/api/state · gzip 요청 → Content-Encoding: gzip', wire.encoding);
    ok(String(wire.headers['vary'] || '') === 'Accept-Encoding', '/api/state · Vary: Accept-Encoding 헤더');
    ok(wire.json && wire.json.ok === true, '/api/state · gzip 응답도 그대로 읽힘');
    ok(wire.json
      && JSON.stringify(wire.json.roomList.map((x) => x.id)) === JSON.stringify(plainJson.roomList.map((x) => x.id))
      && wire.json.messagesByRoom.chat.count === plainJson.messagesByRoom.chat.count,
      '/api/state · 압축 여부와 무관하게 같은 내용');
    ok(wire.wireSize < plainSize * 0.5, '/api/state · gzip 이 원본의 절반보다 작음 (' + plainSize + ' → ' + wire.wireSize + 'B)',
      plainSize + ' → ' + wire.wireSize);

    const gzMessagesWire = await fetchRaw(ctx.base, '/api/messages?room=chat&limit=300', 'gzip');
    const plainMessagesWire = await fetchRaw(ctx.base, '/api/messages?room=chat&limit=300', 'identity');
    ok(gzMessagesWire.encoding === 'gzip' && gzMessagesWire.json.count === 40, '/api/messages · gzip 으로 40건 조회');
    ok(gzMessagesWire.wireSize < plainMessagesWire.wireSize * 0.4,
      '/api/messages · gzip 이 원본의 40%보다 작음 (' + plainMessagesWire.wireSize + ' → ' + gzMessagesWire.wireSize + 'B)',
      plainMessagesWire.wireSize + ' → ' + gzMessagesWire.wireSize);

    r = await api('/api/state', { headers: { 'Accept-Encoding': 'gzip;q=0, identity' } });
    ok(r.encoding === '', 'gzip;q=0 이면 압축하지 않음', r.encoding);

    r = await api('/health', gz);
    ok(r.encoding === '', '작은 응답(/health)은 압축하지 않음', r.encoding);

    const appWire = await fetchRaw(ctx.base, '/app.js?v=test', 'gzip');
    const rawApp = fs.statSync(path.join(__dirname, '..', 'public', 'app.js')).size;
    ok(appWire.status === 200 && appWire.encoding === 'gzip', '정적 파일(app.js)도 gzip 으로 내려감', appWire.encoding);
    ok(appWire.wireSize < rawApp * 0.4, 'app.js 압축 크기가 원본의 40%보다 작음 (' + rawApp + ' → ' + appWire.wireSize + 'B)');

    r = await api('/api/backup', identity);
    ok(r.status === 200 && r.encoding === '' && r.json && r.json.store, '/api/backup · identity → 비압축 백업(감시 스크립트 호환)');

    const head = await fetch(ctx.base + '/api/pulse?room=chat', { method: 'HEAD', headers: { 'Accept-Encoding': 'gzip' } });
    ok(head.status === 200 && Number(head.headers.get('content-length')) > 0, 'HEAD /api/pulse → 길이만 알려 줌');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* ------------------------------ 경량 폴링 ------------------------------ */

async function pulseSuite() {
  console.log('\n[2] 경량 폴링 /api/pulse — 포트 3342');
  const ctx = startServer(3342);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);

    let r = await api('/api/pulse?room=chat');
    const st = r.json || {};
    ok(r.status === 200 && st.ok === true, 'GET /api/pulse → 200 OK');
    ok(typeof st.msgRev === 'string' && st.count === 0 && st.lastId === 0, 'pulse 에 msgRev·count·lastId 가 있음');
    ok(typeof st.stateRev === 'string' && typeof st.meetingsRev === 'string', 'pulse 에 stateRev·meetingsRev 가 있음');
    ok(st.meeting && st.meeting.active === false, 'pulse 에 회의 상태가 함께 옴');
    ok(r.text.length <= 260, 'pulse 응답이 260바이트 이하 (' + r.text.length + 'B)');
    const emptyRev = st.msgRev;
    const emptyStateRev = st.stateRev;

    // 메시지가 그대로면 서명도 그대로 (화면이 본문을 다시 받지 않음)
    r = await api('/api/pulse?room=chat');
    ok(r.json.msgRev === emptyRev, '변화가 없으면 msgRev 그대로');

    await post(api, '/api/messages', { room: 'chat', text: '첫 번째', sender: 'user' });
    r = await api('/api/pulse?room=chat');
    ok(r.json.msgRev !== emptyRev && r.json.count === 1, '메시지를 보내면 msgRev 가 바뀜', r.json.msgRev);
    const afterFirst = r.json.msgRev;

    await post(api, '/api/messages', { room: 'chat', text: '두 번째', sender: 'user' });
    r = await api('/api/pulse?room=chat');
    ok(r.json.msgRev !== afterFirst && r.json.count === 2, '메시지를 더 보내면 msgRev 가 또 바뀜');
    const afterSecond = r.json.msgRev;

    r = await api('/api/pulse?room=directive');
    ok(r.json.msgRev !== afterSecond && r.json.count === 0, '다른 방(directive) 서명은 따로 논다');

    const list = await api('/api/messages?room=chat&limit=300');
    const victim = list.json.messages[0].id;
    await api('/api/messages/' + victim, { method: 'DELETE' });
    r = await api('/api/pulse?room=chat');
    ok(r.json.msgRev !== afterSecond && r.json.count === 1, '메시지를 지우면 msgRev 가 바뀜', r.json.msgRev);
    const afterDelete = r.json.msgRev;

    // 지우고 같은 개수만큼 다시 넣어도(개수는 같지만 id 합계가 달라짐) 알아챔
    await post(api, '/api/messages', { room: 'chat', text: '다시 하나', sender: 'user' });
    r = await api('/api/pulse?room=chat');
    ok(r.json.msgRev !== afterDelete && r.json.count === 2, '지운 뒤 새로 넣어도 msgRev 가 바뀜');

    r = await api('/api/messages?room=chat&limit=300');
    const messagesRev = r.json.msgRev;
    const pulseRev = (await api('/api/pulse?room=chat')).json.msgRev;
    ok(messagesRev === pulseRev, '/api/messages 의 msgRev 와 pulse 의 msgRev 가 같음', messagesRev + ' vs ' + pulseRev);

    /* ---- stateRev ---- */
    r = await api('/api/pulse?room=chat');
    ok(r.json.stateRev === emptyStateRev, '직원·설정·방·회의가 그대로면 stateRev 그대로 (메시지는 영향 없음)');

    await put(api, '/api/settings', { userNickname: '태태' });
    r = await api('/api/pulse?room=chat');
    ok(r.json.stateRev !== emptyStateRev, '사용자 호칭을 바꾸면 stateRev 가 바뀜');
    const afterNick = r.json.stateRev;

    await post(api, '/api/rooms', { name: '테스트 방', emoji: '🧪' });
    r = await api('/api/pulse?room=chat');
    ok(r.json.stateRev !== afterNick, '새 작업방을 만들면 stateRev 가 바뀜');

    const state = await api('/api/state');
    ok(state.json.stateRev === r.json.stateRev, '/api/state 의 stateRev 와 pulse 의 stateRev 가 같음');

    /* ---- meetingsRev ---- */
    const beforeMeetings = (await api('/api/pulse?room=chat')).json.meetingsRev;
    let m = await post(api, '/api/meeting', { action: 'start', room: 'chat', maxTurns: 1, order: ['muse'] });
    ok(m.status === 200 && m.json.ok !== false, '회의 시작 (뮤즈 1턴)');
    r = await api('/api/pulse?room=chat');
    ok(r.json.meetingsRev !== beforeMeetings, '회의를 시작하면 meetingsRev 가 바뀜');
    ok(r.json.meeting.active === true, 'pulse 의 meeting.active 가 true 로 바뀜');
    const startedRev = r.json.meetingsRev;

    m = await post(api, '/api/meeting', { action: 'stop', room: 'chat' });
    ok(m.status === 200, '회의 종료');
    r = await api('/api/pulse?room=chat');
    ok(r.json.meetingsRev !== startedRev, '회의를 끝내면 meetingsRev 가 또 바뀜');
    ok(r.json.meeting.active === false, 'pulse 의 meeting.active 가 false 로 돌아옴');

    const minutes = await api('/api/meetings?limit=10');
    ok(minutes.json.meetingsRev === r.json.meetingsRev, "회의록(/api/meetings)의 meetingsRev 와 같음");

    /* ---- 오류 처리 ---- */
    r = await api('/api/pulse?room=없는방');
    ok(r.status === 400 && r.json && r.json.ok === false, '없는 방은 400 UNKNOWN_ROOM');

    r = await api('/api/pulse');
    ok(r.status === 200 && r.json.room === 'chat', 'room 을 비우면 chat 기준으로 응답');
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

/* ------------------------ 화면이 실제로 아끼는지 (jsdom) ------------------------ */

async function screenSuite() {
  console.log('\n[3] 화면 폴링 — 바뀐 게 없으면 /api/messages 를 부르지 않음 (포트 3343)');
  // 의존성 없는 저장소라 jsdom 은 있으면 쓰고, 없으면 건너뜁니다. (ui-test 와 같은 방식)
  let jsdom = null;
  for (const mod of ['jsdom', '/workspace/.tools/domtest/node_modules/jsdom']) {
    try {
      jsdom = require(mod);
      break;
    } catch (_) { /* 다음 경로 */ }
  }
  if (!jsdom) {
    console.log('  · jsdom 이 없어 건너뜁니다.');
    return;
  }
  const ctx = startServer(3343);
  const api = makeApi(ctx.base);
  try {
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    // 비서실 지시방은 받을 직원(target)을 정해야 해서 뮤즈에게 보냅니다.
    await post(api, '/api/messages', { room: 'directive', text: '처음 메시지', sender: 'user', target: 'muse' });

    const hits = [];
    const { JSDOM, VirtualConsole } = jsdom;
    const vc = new VirtualConsole();
    vc.on('jsdomError', () => {});
    const dom = await JSDOM.fromURL(ctx.base + '/', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vc,
      beforeParse(window) {
        window.fetch = (input, init) => {
          const url = new URL(String(input), ctx.base);
          hits.push(url.pathname);
          return fetch(url, init);
        };
        window.confirm = () => true;
        window.Notification = undefined;
      }
    });

    const count = (name) => hits.filter((p) => p === name).length;
    await sleep(3500);
    const msgCallsAfterLoad = count('/api/messages');
    const pulseCallsAfterLoad = count('/api/pulse');
    ok(pulseCallsAfterLoad >= 1, '화면이 /api/pulse 로 상태를 확인함', String(pulseCallsAfterLoad));

    // 아무 변화 없이 7초 — 그동안 본문(/api/messages)은 더 부르지 않아야 합니다.
    await sleep(7000);
    ok(count('/api/messages') - msgCallsAfterLoad <= 1,
      '변화가 없으면 /api/messages 를 다시 부르지 않음 (7초 동안 ' + (count('/api/messages') - msgCallsAfterLoad) + '회)',
      String(count('/api/messages') - msgCallsAfterLoad));
    ok(count('/api/pulse') >= pulseCallsAfterLoad + 2, '/api/pulse 는 3초 간격으로 계속 확인함',
      String(count('/api/pulse')));

    // 새 메시지가 생기면 곧바로 받아 화면에 보여야 합니다.
    const before = count('/api/messages');
    await post(api, '/api/messages', { room: 'directive', text: '새 소식 도착', sender: 'user', target: 'muse' });
    let shown = null;
    for (let i = 0; i < 40; i += 1) {
      await sleep(250);
      const text = dom.window.document.body.textContent || '';
      if (text.includes('새 소식 도착')) { shown = text; break; }
    }
    ok(!!shown, '새 메시지는 폴링으로 받아 화면에 나타남');
    ok(count('/api/messages') > before, '새 메시지가 생기면 그때 /api/messages 를 부름');
    dom.window.close();
  } finally {
    await stopServer(ctx.child);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

async function main() {
  await compressionSuite();
  await pulseSuite();
  await screenSuite();
  console.log('\n결과: ' + passed + ' 통과 · ' + failed + ' 실패');
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
