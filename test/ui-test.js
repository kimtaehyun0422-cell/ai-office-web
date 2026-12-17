#!/usr/bin/env node
'use strict';

/*
 * AI 오피스 — 화면(DOM) 테스트
 * 실행: node test/ui-test.js
 *
 * 1) index.html / app.js 정적 검사 (필수 요소·캐시 버스터·API 연결)
 * 2) jsdom 이 있으면 실제 화면을 띄워 방 탭·분담판·작업방 만들기/지우기·
 *    호칭 저장·직원 숨기기·백업 버튼까지 눌러 봅니다.
 *    (jsdom 이 없으면 1)만 검사하고 안내를 남깁니다. 외부 패키지는 쓰지 않습니다.)
 *
 * 임시 데이터 폴더를 쓰므로 실제 data/store.json 은 건드리지 않습니다.
 */

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server.js');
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

function startServer(port) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-ui-'));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port), OFFICE_DATA: dataDir, GEMINI_API_KEY: '', EXAONE_API_KEY: '', NVIDIA_API_KEY: ''
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, dataDir, logs, base: 'http://127.0.0.1:' + port };
}

/* ------------------------------ 1) 정적 검사 ------------------------------ */

function staticSuite() {
  console.log('\n[1] 화면 정적 검사 (index.html · app.js)');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');

  const mustHave = [
    ['id="roomTabsExtra"', '방 탭을 담는 자리'],
    ['id="newRoomBtn"', '+ 새 작업방 버튼'],
    ['id="tab-minutes"', '회의록 탭'],
    ['id="panel-minutes"', '회의록 화면'],
    ['id="minutesList"', '회의록 카드 목록'],
    ['id="directiveTarget"', '지시 대상 고르기'],
    ['id="chatMeetingFold"', '회의 시작 영역 접기'],
    ['id="chatAgenda"', '회의 안건 입력'],
    ['id="chatTurnPick"', '최대 발언 수 고르기 버튼'],
    ['id="turnOptions"', '최대 발언 수 라디오 목록'],
    ['id="turnDialog"', '최대 발언 수 선택창'],
    ['id="panel-topic"', '주제별 작업방 화면'],
    ['id="topicChat"', '작업방 대화 영역'],
    ['id="topicBoard"', '작업방 업무 분담판'],
    ['id="topicMeetingBar"', '작업방 회의 바'],
    ['id="directiveBoard"', '비서실 업무 분담판'],
    ['id="chatBoard"', '채팅방 업무 분담판'],
    ['id="directiveBoardSummary"', '분담판 1줄 요약'],
    ['id="backupBtn"', '상단 백업 버튼'],
    ['id="restoreBtn"', '상단 복구 버튼'],
    ['id="restoreFile"', '복구 파일 선택'],
    ['id="nicknameInput"', '호칭 입력'],
    ['id="notifyToggle"', '응답 알림 스위치'],
    ['id="notifyPermission"', '알림 권한 요청 버튼'],
    ['id="apiAgents"', 'API 직원 상태'],
    ['id="roomDialog"', '방 관리 창'],
    ['id="settingsDialog"', '설정 창'],
    ['id="topicLink"', '방 링크 복사 버튼']
  ];
  for (const [needle, label] of mustHave) {
    ok(html.includes(needle), label + ' 가 있음');
  }

  // 회의 최대 발언 수: 5회(1바퀴) · 10 · 15 · 20 · 25 · 30회(6바퀴)
  const turnMenu = ['5', '10', '15', '20', '25', '30'];
  for (const id of ['chatMaxTurns', 'topicMaxTurns']) {
    const block = (html.match(new RegExp('<select id="' + id + '"[\\s\\S]*?</select>')) || [''])[0];
    const values = Array.from(block.matchAll(/<option value="(\d+)"/g)).map((m) => m[1]);
    ok(values.join(',') === turnMenu.join(','), id + ' 에 5·10·15·20·25·30회 옵션이 순서대로 있음', values.join(','));
    ok(/<option value="5" selected>/.test(block), id + ' 기본값은 5회');
    ok(!/<option value="(2|4|6|8)"/.test(block), id + ' 에 2·4·6·8턴 옵션이 없음');
    ok(/5회 \(1바퀴\)/.test(block) && /30회 \(6바퀴\)/.test(block), id + ' 선택지가 ‘5회 (1바퀴) ~ 30회 (6바퀴)’로 표시됨');
  }
  ok(/id="chatMeetingProgress">최대 5회 · 30분</.test(html), '채팅방 회의 바 초기 문구가 최대 5회 · 30분');
  ok(/id="topicMeetingProgress">최대 5회 · 30분</.test(html), '작업방 회의 바 초기 문구가 최대 5회 · 30분');
  ok(/TURN_OPTIONS = \[5, 10, 15, 20, 25, 30\]/.test(app), 'app.js 가 5~30회(5회 단위)만 쓰도록 정의함');
  ok(/function turnLabel\(/.test(app) && /바퀴/.test(app), 'app.js 가 ‘10회 (2바퀴)’처럼 바퀴 수를 붙여 표시함');
  ok(/renderMeetingBar\(room\);/.test(app), '턴 선택 change 이벤트가 회의 바를 다시 그림');
  ok(/id="turnOptions"[^>]*role="radiogroup"/.test(html) && /type = 'radio'/.test(app), '최대 발언 수는 라디오 목록(모달)에서 고름');
  ok(/meeting-body/.test(html) && /meeting-fold/.test(css), '회의 시작 영역을 접고 펼칠 수 있음');
  ok(!/directiveAgents|chatAgents|topicAgents/.test(html), '상단 직원 명패 줄은 화면에서 뺌');
  ok(/mention-dot/.test(css) && app.includes('mention-dot'), '하단 @멘션 호출 버튼에 온라인 상태 점을 그림');

  // 회의록 스크롤 회귀 검사: 목록이 플렉스 칸이라 카드가 줄어들면 내용이 넘치지 않아
  // overflow-y: auto 인데도 스크롤이 생기지 않습니다. 카드는 줄지 않게 고정되어야 합니다.
  ok(/\.minutes > \.minute-card \{ flex: 0 0 auto; \}/.test(css), '회의록 카드는 플렉스에서 줄지 않게 고정(flex: 0 0 auto)');
  ok(/\.minute-card \{[\s\S]{0,120}?flex: 0 0 auto;/.test(css), '.minute-card 자체도 flex: 0 0 auto');
  ok(/\.minutes \{[\s\S]{0,220}?overflow-y: auto;/.test(css), '회의록 목록은 세로 스크롤 영역(overflow-y: auto)');
  ok(/list\.dataset\.sig === sig/.test(app), '회의록은 내용이 같으면 다시 그리지 않아 스크롤 위치가 튀지 않음');
  ok(/openIds/.test(app) && /prevScroll/.test(app), '회의록을 다시 그려도 펼친 카드와 스크롤 위치를 되살림');

  // 회의 제한 시간: 10 · 20 · 30(기본) · 60분 선택칸
  for (const id of ['chatDuration', 'topicDuration']) {
    const block = (html.match(new RegExp('<select id="' + id + '"[\\s\\S]*?</select>')) || [''])[0];
    const values = Array.from(block.matchAll(/<option value="(\d+)"/g)).map((m) => m[1]);
    ok(values.join(',') === '10,20,30,60', id + ' 에 10·20·30·60분 옵션이 순서대로 있음', values.join(','));
    ok(/<option value="30" selected>/.test(block), id + ' 기본값은 30분');
  }
  ok(/DURATION_OPTIONS = \[10, 20, 30, 60\]/.test(app), 'app.js 가 10·20·30·60분만 쓰도록 정의함');
  ok(/DEFAULT_DURATION = 30/.test(app), 'app.js 회의 제한 시간 기본값이 30분');
  ok(/durationMinutes/.test(app), '회의 시작 요청이 durationMinutes 를 보냄');

  ok(/styles\.css\?v=18/.test(html), 'styles.css 캐시 버스터 v=18');
  ok(/app\.js\?v=20/.test(html), 'app.js 캐시 버스터 v=20');
  ok(/mentions\.js\?v=14/.test(html), 'mentions.js 캐시 버스터 v=14');
  ok(/viewport/.test(html) && /width=device-width/.test(html), '모바일 viewport 설정');
  ok(/board-body/.test(html) && /aria-expanded/.test(html), '분담판이 접이식(aria-expanded)으로 만들어짐');
  ok(/\.board \{/.test(css) && /max-height: 38vh/.test(css), '분담판 펼친 높이가 화면을 다 먹지 않게 제한됨');
  ok(/\.tabs \{[^}]*overflow-x: auto/.test(css), '방 탭이 넘치면 가로 스크롤');

  const apiRefs = [
    ['/api/rooms', '방 목록·만들기'],
    ['/api/backup', '백업 내려받기'],
    ['/api/backup/restore', '백업 복구'],
    ['/api/settings', '호칭 저장'],
    ['/api/meeting', '회의 시작/종료'],
    ['/api/meetings', '회의록 목록'],
    ['/assignments', '업무 분담 저장'],
    ['/api/messages', '메시지']
  ];
  for (const [needle, label] of apiRefs) {
    ok(app.includes(needle), label + ' API 를 화면이 사용함');
  }
  ok(/searchParams\.set\('room'/.test(app), '방 선택이 ?room=<id> 로 동기화됨');
  ok(/Notification/.test(app) && /requestPermission/.test(app), '브라우저 알림 API 를 사용함');
  ok(/localStorage/.test(app) && /aiOffice\.notify/.test(app), '알림 설정을 localStorage 에 저장');

  for (const file of ['app.js', 'mentions.js']) {
    let syntaxOk = true;
    try {
      execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', file)], { stdio: 'pipe' });
    } catch (_) {
      syntaxOk = false;
    }
    ok(syntaxOk, file + ' 문법 검사 통과');
  }
}

/* ------------------------------ 2) DOM 검사 ------------------------------ */

async function domSuite(base) {
  let jsdom = null;
  try {
    // 의존성 없는 저장소라 jsdom 은 있으면 쓰고, 없으면 건너뜁니다.
    jsdom = require('jsdom');
  } catch (_) {
    console.log('\n[2] jsdom 이 없어 실제 화면 클릭 검사는 건너뜁니다. (정적 검사는 위에서 통과)');
    return;
  }

  console.log('\n[2] 실제 화면 검사 (jsdom)');
  const { JSDOM, VirtualConsole } = jsdom;
  const vc = new VirtualConsole();
  const pageErrors = [];
  vc.on('jsdomError', (e) => {
    if (!/Not implemented/.test(e.message)) pageErrors.push(e.message);
  });

  const dom = await JSDOM.fromURL(base + '/', {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.fetch = (input, init) => fetch(new URL(String(input), base), init);
      window.confirm = () => true;
      window.Notification = undefined;
    }
  });
  const { window } = dom;
  const doc = window.document;
  const $ = (sel) => doc.querySelector(sel);
  const $$ = (sel) => Array.from(doc.querySelectorAll(sel));
  const apiPost = (p, body) => fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

  try {
    const ready = await waitFor(() => $('#directiveTarget option'), 8000);
    ok(!!ready, '화면이 열리고 지시 대상·멘션 버튼이 그려짐');
    await sleep(400);

    ok(!!$('#tab-directive') && !!$('#tab-chat') && !!$('#tab-minutes') && !!$('#newRoomBtn'), '방 탭(비서실·채팅방·회의록) + 새 방 버튼');
    const summary = ($('#directiveBoardSummary') || {}).textContent || '';
    ok(summary.trim().length > 0, '분담판에 1줄 요약이 보임', summary);
    ok($('#directiveBoardBody').hidden === true, '분담판은 처음에 접혀 있음');

    $('#directiveBoardToggle').click();
    await sleep(150);
    ok($('#directiveBoardBody').hidden === false, '분담판을 누르면 펼쳐짐');
    ok($$('#directiveBoardMembers .board-member').length >= 2, '펼치면 직원 카드가 보임');

    const roleInput = $('#directiveBoardMembers .board-member .bm-role');
    roleInput.value = '화면 테스트 역할';
    $('#directiveBoardSave').click();
    const roleSaved = await waitFor(async () => {
      const st = await (await fetch(base + '/api/state')).json();
      const room = (st.roomList || []).find((x) => x.id === 'directive');
      return room && room.assignments.some((a) => a.role === '화면 테스트 역할');
    }, 5000);
    ok(!!roleSaved, '분담판 역할 저장이 서버에 반영됨');

    // 작업방 만들기
    $('#newRoomBtn').click();
    await sleep(100);
    ok($('#roomDialog').hasAttribute('open'), '새 작업방 창이 열림');
    $('#roomNameInput').value = '오키나와 여행';
    $('#roomEmojiInput').value = '🏝';
    $('#roomForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    const tab = await waitFor(() => $$('#roomTabsExtra .tab-wrap').find((x) => /오키나와/.test(x.textContent || '')), 6000);
    ok(!!tab, '작업방 탭이 생김');
    ok($('#panel-topic').hidden === false, '작업방 화면이 보임');
    ok(/room=r_/.test(window.location.search), '주소에 ?room=<id> 가 붙음', window.location.search);

    // 작업방에서 메시지 보내기
    $('#topicInput').value = '오키나와 일정 짜줘';
    $('#topicInput').dispatchEvent(new window.Event('input', { bubbles: true }));
    ok($('#topicSend').disabled === false, '작업방 전송 버튼이 활성화됨');
    $('#topicSend').click();
    const sentMsg = await waitFor(() => $$('#topicChat .msg').length > 0, 6000);
    ok(!!sentMsg, '작업방에 메시지가 그려짐');
    ok(!!$('#topicLink'), '방 링크 복사 버튼이 있음');

    // 작업방 회의: 시작해 둔 안건이 종료 버튼을 누르면 비워짐
    const topicId = new URLSearchParams(window.location.search).get('room');
    $('#topicAgenda').value = '작업방 회의 안건';
    $('#topicAgenda').dispatchEvent(new window.Event('input', { bubbles: true }));
    $('#topicMeetingToggle').click();
    const topicStarted = await waitFor(async () => {
      const s4 = await (await fetch(base + '/api/state')).json();
      const mt4 = (s4.meetingsByRoom || {})[topicId] || {};
      return mt4.active === true && mt4.agenda === '작업방 회의 안건'
        && $('#topicMeetingBar').classList.contains('live')
        && $('#topicMeetingToggle').disabled === false;
    }, 6000);
    ok(!!topicStarted, '작업방에서 적은 안건으로 회의가 시작됨');
    ok($('#topicAgenda').value === '작업방 회의 안건', '작업방 회의 중에는 적은 안건이 보임', $('#topicAgenda').value);
    $('#topicMeetingToggle').click();
    const topicCleared = await waitFor(() => $('#topicAgenda').value === ''
      && !$('#topicMeetingBar').classList.contains('live'), 6000);
    ok(!!topicCleared, '작업방 회의를 종료하면 안건 입력칸이 빈칸으로 초기화됨', JSON.stringify($('#topicAgenda').value));

    // 방 이름 바꾸기
    $('#roomTabsExtra .tab-menu').click();
    await sleep(100);
    $('#roomNameInput').value = '오키나와 3박4일';
    $('#roomForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    const renamed = await waitFor(() => /오키나와 3박4일/.test(($('#roomTabsExtra .tab-wrap') || {}).textContent || ''), 6000);
    ok(!!renamed, '탭에서 방 이름이 바뀜');

    // 호칭 저장
    $('#settingsBtn').click();
    await sleep(100);
    ok($('#settingsDialog').hasAttribute('open'), '설정 창이 열림');
    $('#nicknameInput').value = '대표님';
    $('#nicknameSave').click();
    const nick = await waitFor(async () => {
      const st = await (await fetch(base + '/api/state')).json();
      return st.office && st.office.userNickname === '대표님';
    }, 5000);
    ok(!!nick, '호칭이 저장되고 화면에 반영됨');

    // 직원 숨기기 → 방 목록/멘션에서 빠짐
    const hideBtn = $$('#agentEditor .agent-row .mini-btn').find((b) => b.textContent === '숨기기');
    ok(!!hideBtn, '설정에 숨기기 버튼이 있음');
    hideBtn.click();
    const hidden = await waitFor(async () => {
      const st = await (await fetch(base + '/api/state')).json();
      return st.office.settings.hiddenAgents.length === 1;
    }, 6000);
    ok(!!hidden, '직원을 숨길 수 있음');
    $('#settingsClose').click();
    await sleep(300);
    ok($$('#directiveTarget option').length === 1, '숨긴 직원은 지시 대상 목록에서 빠짐', String($$('#directiveTarget option').length));
    ok($$('#directiveMentions .mention-chip').length === 2, '숨긴 직원은 멘션 목록에서 빠짐 (@all + 1명)');
    ok($$('#directiveMentions .mention-dot').length === 2, '멘션 버튼 옆에 온라인 상태 점이 붙음');

    // 백업 내려받기 경로
    const backup = await (await fetch(base + '/api/backup')).json();
    ok(backup.kind === 'ai-office-backup' && (backup.store.roomList || []).length === 3, '백업 JSON 에 방 3개가 담김');

    // 작업방 지우기
    $('#roomTabsExtra .tab-menu').click();
    await sleep(100);
    ok($('#roomDeleteBtn').hidden === false, '방 관리 창에 삭제 버튼이 보임');
    $('#roomDeleteBtn').click();
    const deleted = await waitFor(() => $$('#roomTabsExtra .tab-wrap').length === 0, 6000);
    ok(!!deleted, '작업방을 지우면 탭에서 사라짐');
    ok($('#panel-directive').hidden === false, '방을 지우면 비서실 지시로 돌아옴');

    // 회의에는 보이는 직원이 2명 이상 필요하므로, 숨겼던 직원을 다시 보이게 합니다.
    // (API 키 없이 두 명뿐인 환경에서도 회의 시작 검사를 할 수 있게)
    const stNow = await (await fetch(base + '/api/state')).json();
    const hiddenNow = ((stNow.office.settings.hiddenAgents) || [])[0];
    if (hiddenNow) {
      await fetch(base + '/api/agents', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: hiddenNow, hidden: false })
      });
      await waitFor(async () => {
        const s5 = await (await fetch(base + '/api/state')).json();
        return (s5.office.settings.hiddenAgents || []).length === 0;
      }, 5000);
      await sleep(300);
    }

    // 회의 최대 턴: 지난 회의의 값이 아니라 지금 고른 값을 보여 줌
    const st = await (await fetch(base + '/api/state')).json();
    const agentIds = (st.agents || []).map((a) => a.id);
    let mr = await apiPost('/api/meeting', { action: 'start', room: 'chat', maxTurns: 8, order: agentIds });
    ok(mr.status === 200, '8턴 회의를 API 로 시작함 (지난 회의 값)');
    mr = await apiPost('/api/meeting', { action: 'stop', room: 'chat' });
    ok(mr.status === 200, '8턴 회의를 중간에 종료함');

    $('#tab-chat').click();
    await sleep(300);
    const idleShown = await waitFor(() => {
      const bar = $('#chatMeetingProgress');
      return bar && !$('#chatMeetingBar').classList.contains('live') && bar.textContent === '최대 10회 · 30분';
    }, 9000);
    ok(!!idleShown, '대기 중 뱃지는 지난 회의 8턴이 아니라 드롭다운 값(가장 가까운 10회) · 30분을 보여 줌',
      ($('#chatMeetingProgress') || {}).textContent);
    ok(($('#chatDuration') || {}).value === '30', '대기 중 제한 시간 칸은 기본 30분', ($('#chatDuration') || {}).value);
    ok(($('#chatMaxTurns') || {}).value === '10', '대기 중 드롭다운도 10회로 맞춰져 빈칸이 아님', ($('#chatMaxTurns') || {}).value);
    ok(/10회/.test(($('#chatTurnLabel') || {}).textContent || ''), '최대 발언 수 버튼도 10회 (2바퀴)로 보임',
      ($('#chatTurnLabel') || {}).textContent);
    ok(/10회/.test(($('#directiveMeetingHint') || {}).textContent || ''), '비서실 안내도 지난 8턴이 아니라 고를 수 있는 10회로 맞춰짐',
      ($('#directiveMeetingHint') || {}).textContent);

    $('#chatMaxTurns').value = '20';
    $('#chatMaxTurns').dispatchEvent(new window.Event('change', { bubbles: true }));
    ok($('#chatMeetingProgress').textContent === '최대 20회 · 30분', '드롭다운을 20회로 바꾸면 뱃지가 바로 최대 20회 · 30분',
      $('#chatMeetingProgress').textContent);
    ok(/최대 20회/.test(($('#chatHint') || {}).textContent || ''), '안내 문구도 바로 최대 20회로 바뀜',
      ($('#chatHint') || {}).textContent);

    $('#chatDuration').value = '60';
    $('#chatDuration').dispatchEvent(new window.Event('change', { bubbles: true }));
    ok($('#chatMeetingProgress').textContent === '최대 20회 · 60분', '제한 시간을 60분으로 바꾸면 뱃지가 바로 최대 20회 · 60분',
      $('#chatMeetingProgress').textContent);
    ok(/60분/.test(($('#chatHint') || {}).textContent || ''), '안내 문구도 바로 60분으로 바뀜',
      ($('#chatHint') || {}).textContent);
    await sleep(2600);
    ok($('#chatMeetingProgress').textContent === '최대 20회 · 60분', '잠시 뒤 상태를 새로 그려도 고른 값 20회 · 60분이 유지됨',
      $('#chatMeetingProgress').textContent);
    ok($('#chatDuration').value === '60', '새로 그려도 제한 시간 칸은 고른 60분', $('#chatDuration').value);

    // 회의 시작 영역은 접고 펼칠 수 있습니다. (접어도 상태 줄은 남음)
    $('#chatMeetingFold').click();
    await sleep(120);
    ok($('#chatMeetingBody').hidden === true && /펼치기/.test($('#chatMeetingFold').textContent), '접기를 누르면 회의 설정이 접히고 버튼이 펼치기로 바뀜',
      $('#chatMeetingFold').textContent);
    ok($('#chatMeetingProgress').textContent === '최대 20회 · 60분', '접어도 최대 발언 수·시간 뱃지는 그대로 보임');
    $('#chatMeetingFold').click();
    await sleep(120);
    ok($('#chatMeetingBody').hidden === false && /접기/.test($('#chatMeetingFold').textContent), '다시 누르면 회의 설정이 펼쳐짐');

    // 최대 발언 수는 라디오 모달에서 고름: 30회 (6바퀴)
    $('#chatTurnPick').click();
    await sleep(150);
    ok($('#turnDialog').hasAttribute('open'), '최대 발언 수 선택창이 열림');
    const radios = $$('#turnOptions input[type="radio"]');
    ok(radios.length === 6 && radios[5].value === '30', '5회~30회 라디오 6개가 있음', String(radios.length));
    radios[5].checked = true;
    radios[5].dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(200);
    ok($('#chatMaxTurns').value === '30', '라디오로 고른 30회가 선택칸에 반영됨', $('#chatMaxTurns').value);
    ok($('#chatMeetingProgress').textContent === '최대 30회 · 60분', '라디오를 고르면 뱃지도 최대 30회 · 60분',
      $('#chatMeetingProgress').textContent);
    ok($('#turnDialog').hasAttribute('open') === false, '고르면 선택창이 닫힘');

    // 고른 턴·시간 그대로 회의가 시작되는지 (서버까지 확인)
    // 앞에서 숨긴 직원을 다시 보이게 해야 회의 참석자가 2명 이상이 됩니다.
    const stHidden = await (await fetch(base + '/api/state')).json();
    const hiddenId = ((stHidden.office.settings.hiddenAgents) || [])[0];
    if (hiddenId) {
      await fetch(base + '/api/agents', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: hiddenId, hidden: false })
      });
      await waitFor(async () => {
        const st3 = await (await fetch(base + '/api/state')).json();
        return (st3.office.settings.hiddenAgents || []).length === 0;
      }, 5000);
      await sleep(300);
    }
    $('#chatAgenda').value = '화면 테스트 안건';
    $('#chatAgenda').dispatchEvent(new window.Event('input', { bubbles: true }));
    $('#chatMeetingToggle').click();
    const startedWithChoice = await waitFor(async () => {
      const st2 = await (await fetch(base + '/api/state')).json();
      const mt2 = (st2.meetingsByRoom || {}).chat || {};
      return mt2.active === true && mt2.maxTurns === 30 && mt2.durationMinutes === 60
        && mt2.agenda === '화면 테스트 안건';
    }, 8000);
    ok(!!startedWithChoice, '회의 시작을 누르면 고른 30회 · 60분과 적은 안건으로 회의가 열림');
    await waitFor(() => $('#chatMeetingBar').classList.contains('live')
      && $('#chatMeetingToggle').disabled === false, 6000);
    ok($('#chatAgenda').value === '화면 테스트 안건' && $('#chatAgenda').disabled === true,
      '회의 중에는 진행 중인 회의 안건이 입력칸에 보임', $('#chatAgenda').value);

    // ① 수동 종료: 종료 버튼을 누르면 안건 입력칸이 비워짐
    $('#chatMeetingToggle').click();
    const clearedByStop = await waitFor(() => $('#chatAgenda').value === ''
      && !$('#chatMeetingBar').classList.contains('live'), 6000);
    ok(!!clearedByStop, '회의 종료 버튼을 누르면 안건 입력칸이 빈칸으로 초기화됨', JSON.stringify($('#chatAgenda').value));

    // ② 대기 중 폴링: 다음 회의 안건을 적어 두면 폴링이 돌아도 지워지지 않음
    $('#chatAgenda').value = '다음 회의 안건';
    $('#chatAgenda').dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(5600);
    ok($('#chatAgenda').value === '다음 회의 안건' && $('#chatAgenda').disabled === false,
      '대기 중에는 적어 둔 다음 안건이 폴링에 지워지지 않음', JSON.stringify($('#chatAgenda').value));

    // ③ 서버 쪽 자동 종료(턴/시간 만료) → 폴링만으로 안건 입력칸이 비워짐
    $('#chatMeetingToggle').click();
    const secondStarted = await waitFor(async () => {
      const s3 = await (await fetch(base + '/api/state')).json();
      return (((s3.meetingsByRoom || {}).chat || {}).active === true)
        && $('#chatMeetingBar').classList.contains('live')
        && $('#chatMeetingToggle').disabled === false;
    }, 6000);
    ok(!!secondStarted, '적어 둔 다음 안건으로 회의가 다시 시작됨');
    await apiPost('/api/meeting', { action: 'stop', room: 'chat' });
    const clearedByPoll = await waitFor(() => $('#chatAgenda').value === ''
      && !$('#chatMeetingBar').classList.contains('live'), 12000);
    ok(!!clearedByPoll, '회의가 서버에서 자동 종료되면 폴링만으로 안건 입력칸이 비워짐', JSON.stringify($('#chatAgenda').value));

    // 회의록 탭: 방금 연 회의가 카드로 남고, 누르면 발언이 펼쳐짐
    $('#tab-minutes').click();
    const minuteCard = await waitFor(() => $$('#minutesList .minute-card')
      .find((c) => /화면 테스트 안건/.test(c.textContent || '')), 8000);
    ok(!!minuteCard, '회의록 탭에 회의 카드가 그려짐');
    ok(/화면 테스트 안건/.test((minuteCard || {}).textContent || ''), '카드에 적어 둔 안건이 보임',
      ((minuteCard || {}).textContent || '').slice(0, 80));
    ok(/30 \/ ?30회/.test((minuteCard || {}).textContent || '') || /30회/.test((minuteCard || {}).textContent || ''),
      '카드에 최대 발언 수가 보임');
    minuteCard.querySelector('.minute-head').click();
    await sleep(200);
    ok($$('#minutesList .minute-card.open .minute-line').length > 0, '카드를 누르면 회의 발언이 펼쳐짐');
    const logApi = await (await fetch(base + '/api/meetings')).json();
    ok(logApi.ok === true && logApi.meetings.length >= 1, 'GET /api/meetings 로도 회의록이 남음');
    ok(logApi.meetings[0].room === 'chat' && logApi.meetings[0].status === 'ended',
      '서버 회의록에 방·종료 상태가 기록됨');

    $('#tab-directive').click();
    await sleep(250);
    ok(/30회/.test(($('#directiveMeetingHint') || {}).textContent || ''), '비서실 안내 문구도 지난 회의 값이 아니라 고른 30회로 바뀜',
      ($('#directiveMeetingHint') || {}).textContent);
    ok(/60분/.test(($('#directiveMeetingHint') || {}).textContent || ''), '비서실 안내 문구도 고른 60분을 보여 줌',
      ($('#directiveMeetingHint') || {}).textContent);

    ok(pageErrors.length === 0, '화면 스크립트 오류 없음', pageErrors.slice(0, 3).join(' | '));
  } finally {
    try { window.close(); } catch (_) { /* ignore */ }
  }
}

(async () => {
  console.log('AI 오피스 화면 테스트');
  const ctx = startServer(3355);
  try {
    staticSuite();
    await waitForServer(ctx.base, ctx.child, ctx.logs);
    let r = await fetch(ctx.base + '/');
    const html = await r.text();
    ok(r.status === 200 && html.includes('roomTabsExtra') && html.includes('app.js?v=20'), '서버가 새 화면을 내려줌');
    await domSuite(ctx.base);
  } catch (err) {
    failed += 1;
    console.error('\n테스트 중 오류:', err);
  } finally {
    const code = await stopServer(ctx.child);
    ok(code === 0, '서버가 깔끔하게 종료됨');
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
  console.log('\n결과: ' + passed + ' 통과, ' + failed + ' 실패');
  process.exit(failed ? 1 : 0);
})();
