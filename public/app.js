'use strict';

/* AI 오피스 프론트엔드 — 바닐라 JS, 빌드 없음
 * 화면 하나로 여러 방(비서실 지시 · 에이전트 채팅방 · 주제별 작업방)을 그립니다. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const Mentions = window.Mentions || null;

const STORAGE = {
  room: 'aiOffice.room',
  tab: 'aiOffice.tab',
  agent: 'aiOffice.agent',
  notify: 'aiOffice.notify',
  board: 'aiOffice.board',
  fold: 'aiOffice.fold'
};

const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_FILES = 10;
// 회의 최대 발언 수: 5회(1바퀴) ~ 30회(6바퀴) — 5명 기준 한 바퀴가 5회입니다.
const TURN_OPTIONS = [5, 10, 15, 20, 25, 30];
// 회의 제한 시간은 10·20·30·60분 중에서 고르고, 기본은 30분입니다.
const DURATION_OPTIONS = [10, 20, 30, 60];
const DEFAULT_DURATION = 30;
const BUILTIN_ROOMS = ['directive', 'chat'];
// 회의록은 방이 아니라 화면이에요. 탭 주소(?room=minutes)로도 열립니다.
const MINUTES_ROOM = 'minutes';

const S = {
  room: null,
  selected: localStorage.getItem(STORAGE.agent) || null,
  agents: [],
  rooms: [],
  office: null,
  meetings: {},
  meeting: null,
  msgs: {},
  sig: {},
  rendered: {},
  primed: {},
  // 경량 폴링(/api/pulse) 서명 기억 — 바뀜을 확인한 뒤에만 실제 내용을 받습니다.
  msgRev: {},
  stateRev: '',
  meetingsRev: '',
  pulseBusy: false,
  pulseFails: 0,
  pulseOff: false,
  seen: new Set(),
  sending: false,
  keyWarned: false,
  turnChoice: {},
  durationChoice: {},
  agendaDraft: {},
  meetingActive: {},
  fold: {},
  meetingsLog: [],
  meetingsLoadedAt: 0,
  agentSig: '',
  mentionSig: '',
  pending: {},
  drafts: {},
  notify: localStorage.getItem(STORAGE.notify) === '1',
  boardOpen: localStorage.getItem(STORAGE.board) === '1'
};

/* ------------------------------- utilities ------------------------------- */

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function josa(word, withBatchim, withoutBatchim) {
  const text = String(word || '').trim();
  if (!text) return withoutBatchim;
  const ch = text[text.length - 1];
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    return ((code - 0xac00) % 28 !== 0) ? withBatchim : withoutBatchim;
  }
  return withoutBatchim;
}

function hexToRgba(hex, alpha) {
  const h = String(hex || '#7c5cf0').replace('#', '');
  if (h.length !== 6) return 'rgba(124,92,240,' + alpha + ')';
  const n = parseInt(h, 16);
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
}

function messageTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + 'B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10 * 1024 ? 1 : 0) + 'KB';
  return (n / 1024 / 1024).toFixed(1) + 'MB';
}

function fileIcon(name, mimeType) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  const mime = String(mimeType || '').toLowerCase();
  if (mime === 'application/pdf' || ext === 'pdf') return '📕';
  if (['xls', 'xlsx', 'csv'].includes(ext) || mime.includes('spreadsheet')) return '📊';
  if (['doc', 'docx', 'hwp', 'hwpx', 'txt', 'md', 'rtf'].includes(ext) || mime.includes('word')) return '📝';
  if (['ppt', 'pptx'].includes(ext) || mime.includes('presentation')) return '📽️';
  if (['zip', '7z', 'tar', 'gz', 'rar'].includes(ext)) return '🗜️';
  if (mime.startsWith('audio/')) return '🎵';
  if (mime.startsWith('video/')) return '🎬';
  if (mime.startsWith('image/')) return '🖼️';
  return '📎';
}

function isImageType(mimeType) {
  const mime = String(mimeType || '').toLowerCase();
  return mime.startsWith('image/') && mime !== 'image/svg+xml';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('파일을 읽지 못했어요.'));
    reader.readAsDataURL(file);
  });
}

const CAPTURE_EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/bmp': 'bmp', 'image/heic': 'heic', 'image/heif': 'heif',
  'image/tiff': 'tiff', 'image/svg+xml': 'svg'
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

function timestampStamp(date) {
  const d = date || new Date();
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate())
    + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

function isGenericCaptureName(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return true;
  if (n === 'blob') return true;
  return /^(image|screenshot|capture|screen shot|스크린샷|캡처|clipboard)([ _-]?\(?\d*\)?)?\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?)$/.test(n);
}

function captureFileName(name, mimeType, taken) {
  const mime = String(mimeType || '').toLowerCase();
  let ext = CAPTURE_EXT[mime] || '';
  if (!ext) {
    const raw = String(name || '');
    const dot = raw.lastIndexOf('.');
    const fromName = dot > 0 ? raw.slice(dot + 1).toLowerCase() : '';
    ext = /^[a-z0-9]{1,6}$/.test(fromName) ? fromName : 'png';
  }
  const stamp = timestampStamp();
  let candidate = 'capture-' + stamp + '.' + ext;
  let seq = 2;
  while (taken && taken.has(candidate)) {
    candidate = 'capture-' + stamp + '-' + seq + '.' + ext;
    seq += 1;
  }
  if (taken) taken.add(candidate);
  return candidate;
}

/* -------------------------------- 방 도우미 -------------------------------- */

function panelKind(room) {
  if (room === 'directive') return 'directive';
  if (room === 'chat') return 'chat';
  return 'topic';
}

function roomOfKind(kind) {
  return kind === 'topic' ? (S.room || 'directive') : kind;
}

const UI = {};

function buildUI(kind) {
  const id = (suffix) => document.getElementById(kind + suffix);
  return {
    kind,
    panel: document.getElementById('panel-' + kind),
    chatEl: id('Chat'),
    form: id('Form'),
    input: id('Input'),
    send: id('Send'),
    count: id('Count'),
    chips: id('Chips'),
    mentions: id('Mentions'),
    mentionPop: id('MentionPop'),
    attach: id('Attach'),
    file: id('File'),
    agents: id('Agents'),
    seen: id('Seen'),
    board: id('Board'),
    boardToggle: id('BoardToggle'),
    boardPhase: id('BoardPhase'),
    boardSummary: id('BoardSummary'),
    boardBody: id('BoardBody'),
    boardMembers: id('BoardMembers'),
    boardSave: id('BoardSave'),
    meetingBar: id('MeetingBar'),
    meetingState: id('MeetingState'),
    meetingProgress: id('MeetingProgress'),
    meetingNext: id('MeetingNext'),
    meetingToggle: id('MeetingToggle'),
    meetingBody: id('MeetingBody'),
    meetingFold: id('MeetingFold'),
    agenda: id('Agenda'),
    turnPick: id('TurnPick'),
    turnLabel: id('TurnLabel'),
    maxTurns: id('MaxTurns'),
    duration: id('Duration'),
    hint: id('Hint'),
    turnHint: kind === 'directive' ? id('MeetingHint') : id('TurnHint'),
    link: id('Link'),
    title: id('Title'),
    sub: id('Sub')
  };
}

function ui(room) {
  const kind = panelKind(room);
  if (!UI[kind]) UI[kind] = buildUI(kind);
  return UI[kind];
}

function visibleAgents() {
  return S.agents.filter((a) => !a.hidden);
}

function roomById(id) {
  return S.rooms.find((r) => r.id === id) || null;
}

function activeRoom() {
  return roomById(S.room) || roomById('directive');
}

function pendingOf(room) {
  if (!Array.isArray(S.pending[room])) S.pending[room] = [];
  return S.pending[room];
}

function meetingOf(room) {
  const rec = roomById(room);
  if (rec && rec.meeting) return rec.meeting;
  if (S.meetings[room]) return S.meetings[room];
  if (room === 'chat' && S.meeting) return S.meeting;
  return { active: false, maxTurns: 5, durationMinutes: DEFAULT_DURATION, order: [], orderNames: [], turnCount: 0 };
}

// 회의 최대 발언 수는 5·10·15·20·25·30 중에서만 고를 수 있어요.
// 예전 회의의 4·8 같은 값이 남아 있어도 드롭다운이 빈칸이 되지 않게 가장 가까운 옵션으로 맞춥니다.
function snapTurns(value) {
  const n = Number(value) || 0;
  if (TURN_OPTIONS.indexOf(n) >= 0) return n;
  return TURN_OPTIONS.reduce((best, cur) => (Math.abs(cur - n) < Math.abs(best - n) ? cur : best), TURN_OPTIONS[0]);
}

// 화면에 보여 줄 발언 수 이름: 10 → '10회 (2바퀴)' (5명 기준 한 바퀴 5회)
function turnLabel(value) {
  const n = snapTurns(value);
  const rounds = Math.max(1, Math.round(n / TURN_OPTIONS[0]));
  return n + '회 (' + rounds + '바퀴)';
}

// 회의 시작 영역 접기/펼치기 상태 (처음에는 펼쳐 두고, 접으면 기억합니다)
function foldOf(kind) {
  if (typeof S.fold[kind] === 'boolean') return S.fold[kind];
  let saved = null;
  try { saved = localStorage.getItem(STORAGE.fold + '.' + kind); } catch (_) { saved = null; }
  S.fold[kind] = saved === null ? true : saved !== '0';
  return S.fold[kind];
}

function setFold(kind, open) {
  S.fold[kind] = !!open;
  try { localStorage.setItem(STORAGE.fold + '.' + kind, open ? '1' : '0'); } catch (_) { /* ignore */ }
}

// 회의가 대기 중일 때 화면에 보여 줄 턴 수: 사용자가 고른 값 → 드롭다운 값 → 기본 5
function chosenTurnsOf(room, u, meeting) {
  const choice = snapTurns(S.turnChoice[room]);
  if (S.turnChoice[room]) return choice;
  const fromSelect = u && u.maxTurns ? snapTurns(u.maxTurns.value) : 0;
  if (fromSelect) return fromSelect;
  return snapTurns(meeting && meeting.maxTurns ? meeting.maxTurns : TURN_OPTIONS[0]);
}

// 회의 제한 시간도 10·20·30·60분 중에서만 고를 수 있어요. (예전 10분 값은 그대로 살립니다)
function snapDuration(value) {
  const n = Number(value) || 0;
  if (DURATION_OPTIONS.indexOf(n) >= 0) return n;
  return DURATION_OPTIONS.reduce((best, cur) => (Math.abs(cur - n) < Math.abs(best - n) ? cur : best), DEFAULT_DURATION);
}

// 회의가 대기 중일 때 화면에 보여 줄 제한 시간: 사용자가 고른 값 → 드롭다운 값 → 기본 30분
function chosenDurationOf(room, u, meeting) {
  if (S.durationChoice[room]) return snapDuration(S.durationChoice[room]);
  const fromSelect = u && u.duration ? snapDuration(u.duration.value) : 0;
  if (fromSelect) return fromSelect;
  return snapDuration(meeting && meeting.durationMinutes ? meeting.durationMinutes : DEFAULT_DURATION);
}

function boardOf(room) {
  const rec = roomById(room);
  return rec && rec.board ? rec.board : null;
}

/* -------------------------------- toast/api -------------------------------- */

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => { el.hidden = true; }, 220);
  }, 2600);
}

async function api(path, options = {}) {
  const opts = Object.assign({ headers: {} }, options);
  opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  let res;
  try {
    res = await fetch(path, opts);
  } catch (_) {
    setServerPill(false, '서버 끊김');
    throw new Error('서버에 연결할 수 없어요. 터미널에서 node server.js 가 켜져 있는지 확인해 주세요.');
  }
  let data = null;
  try { data = await res.json(); } catch (_) { /* ignore */ }
  if (res.status === 401) {
    if (!S.keyWarned) {
      S.keyWarned = true;
      toast('접속 키가 필요해요. 주소 끝에 ?key=... 를 붙여 새로고침해 주세요.');
    }
    throw new Error('접속 키가 필요합니다.');
  }
  if (!res.ok || (data && data.ok === false)) {
    const msg = data && data.error && data.error.message ? data.error.message : '요청을 처리하지 못했어요. (' + res.status + ')';
    throw new Error(msg);
  }
  return data || {};
}

function setServerPill(ok, text) {
  const pill = $('#serverPill');
  if (!pill) return;
  pill.classList.toggle('ok', !!ok);
  pill.classList.toggle('bad', ok === false);
  const label = $('span', pill);
  const value = text || (ok ? '연결됨' : '연결 끊김');
  if (label) label.textContent = value;
  pill.title = '서버 ' + value;
  pill.setAttribute('aria-label', '서버 ' + value);
}

/* ------------------------------- 첨부 처리 ------------------------------- */

async function addFiles(room, fileList, options) {
  const opts = options || {};
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const pending = pendingOf(room);
  const taken = new Set(pending.map((item) => item.name));
  for (const file of files) {
    if (pending.length >= MAX_FILES) {
      toast('한 번에 ' + MAX_FILES + '개까지 첨부할 수 있어요.');
      break;
    }
    if (!file.size) {
      toast('빈 파일은 첨부할 수 없어요.');
      continue;
    }
    const originalName = file.name || '';
    if (file.size > MAX_FILE_BYTES) {
      toast('"' + (originalName || '파일') + '" 은 30MB를 넘어 첨부할 수 없어요.');
      continue;
    }
    const name = (opts.renameCaptures && isGenericCaptureName(originalName))
      ? captureFileName(originalName, file.type, taken)
      : (originalName || 'file');
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const comma = dataUrl.indexOf(',');
      pending.push({
        id: Date.now() + '-' + Math.random().toString(16).slice(2, 8),
        name,
        mimeType: file.type || '',
        size: file.size,
        preview: isImageType(file.type) ? dataUrl : '',
        base64: comma >= 0 ? dataUrl.slice(comma + 1) : '',
        url: ''
      });
    } catch (err) {
      toast(err.message);
    }
  }
  renderChips(room);
  const u = ui(room);
  if (u && u.update) u.update();
}

function filesFromDataTransfer(dt) {
  if (!dt) return [];
  const out = [];
  const items = dt.items ? Array.from(dt.items) : [];
  for (const item of items) {
    if (!item || item.kind !== 'file') continue;
    let file = null;
    try {
      file = item.getAsFile ? item.getAsFile() : null;
    } catch (_) {
      file = null;
    }
    if (file) out.push(file);
  }
  if (!out.length && dt.files && dt.files.length) {
    out.push(...Array.from(dt.files));
  }
  return out;
}

function hasFileDrag(dt) {
  if (!dt || !dt.types) return false;
  return Array.from(dt.types).indexOf('Files') >= 0;
}

function bindPaste(panelEl, kind) {
  if (!panelEl) return;
  panelEl.addEventListener('paste', (event) => {
    const files = filesFromDataTransfer(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    addFiles(roomOfKind(kind), files, { renameCaptures: true });
  });
}

function bindPasteAnywhere() {
  document.addEventListener('paste', (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('.panel')) return;
    if (target.closest('dialog, input, textarea, [contenteditable="true"]')) return;
    const files = filesFromDataTransfer(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    addFiles(S.room, files, { renameCaptures: true });
  });
}

const dropPanels = [];

function clearDropHighlight() {
  for (const entry of dropPanels) {
    entry.depth = 0;
    entry.el.classList.remove('dragging');
  }
}

function bindDrop(panelEl, kind) {
  if (!panelEl) return;
  const entry = { el: panelEl, depth: 0 };
  dropPanels.push(entry);

  panelEl.addEventListener('dragenter', (e) => {
    if (!hasFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    entry.depth = Math.min(entry.depth + 1, 30);
    panelEl.classList.add('dragging');
  });

  panelEl.addEventListener('dragover', (e) => {
    if (!hasFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    entry.depth = Math.max(entry.depth, 1);
    panelEl.classList.add('dragging');
  });

  panelEl.addEventListener('dragleave', (e) => {
    const to = e.relatedTarget;
    if (to && panelEl.contains(to)) {
      entry.depth = 1;
      return;
    }
    entry.depth = Math.max(0, entry.depth - 1);
    if (to || !entry.depth) {
      entry.depth = 0;
      panelEl.classList.remove('dragging');
    }
  });

  panelEl.addEventListener('drop', (e) => {
    entry.depth = 0;
    panelEl.classList.remove('dragging');
    const files = filesFromDataTransfer(e.dataTransfer);
    if (!files.length) return;
    e.preventDefault();
    addFiles(roomOfKind(kind), files);
  });
}

function bindDropGuard() {
  document.addEventListener('dragover', (e) => {
    if (hasFileDrag(e.dataTransfer)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (hasFileDrag(e.dataTransfer)) e.preventDefault();
    clearDropHighlight();
  });
  document.addEventListener('dragend', clearDropHighlight);
  window.addEventListener('blur', clearDropHighlight);
}

function renderChips(room) {
  const u = ui(room);
  const wrap = u && u.chips;
  if (!wrap) return;
  const list = pendingOf(room);
  wrap.innerHTML = '';
  if (!list.length) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  for (const item of list) {
    const chip = document.createElement('div');
    chip.className = 'chip';

    if (item.preview) {
      const img = document.createElement('img');
      img.src = item.preview;
      img.alt = item.name;
      chip.appendChild(img);
    } else {
      const icon = document.createElement('span');
      icon.className = 'chip-icon';
      icon.textContent = fileIcon(item.name, item.mimeType);
      chip.appendChild(icon);
    }

    const nameEl = document.createElement('span');
    nameEl.className = 'chip-name';
    nameEl.textContent = item.name;
    nameEl.title = item.name + ' · ' + formatSize(item.size);
    chip.appendChild(nameEl);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'chip-x';
    remove.textContent = '×';
    remove.setAttribute('aria-label', item.name + ' 첨부 취소');
    remove.addEventListener('click', () => {
      S.pending[room] = pendingOf(room).filter((x) => x.id !== item.id);
      renderChips(room);
      if (u && u.update) u.update();
    });
    chip.appendChild(remove);

    wrap.appendChild(chip);
  }
}

async function uploadPending(room) {
  const uploaded = [];
  for (const item of pendingOf(room).slice()) {
    if (item.url) {
      uploaded.push({ name: item.name, url: item.url, mimeType: item.mimeType, size: item.size });
      continue;
    }
    const data = await api('/api/upload', {
      method: 'POST',
      body: JSON.stringify({ filename: item.name, mimeType: item.mimeType || '', dataBase64: item.base64 })
    });
    const file = data.file || {};
    if (!file.url) throw new Error('파일을 올리지 못했어요. 잠시 후 다시 시도해 주세요.');
    item.url = file.url;
    item.name = file.name || item.name;
    item.mimeType = file.mimeType || item.mimeType;
    item.size = Number(file.size) || item.size;
    uploaded.push({ name: item.name, url: item.url, mimeType: item.mimeType, size: item.size });
  }
  return uploaded;
}

function attachmentsBlock(list) {
  const wrap = document.createElement('div');
  wrap.className = 'attachments';
  for (const a of list) {
    const url = String(a.url || '');
    if (!url) continue;
    const name = String(a.name || 'file');
    const mimeType = String(a.mimeType || '');

    if (isImageType(mimeType)) {
      const link = document.createElement('a');
      link.className = 'att-img';
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener';
      link.title = name + ' · 새 탭에서 크게 보기';
      const img = document.createElement('img');
      img.src = url;
      img.alt = name;
      img.loading = 'lazy';
      link.appendChild(img);
      wrap.appendChild(link);
      continue;
    }

    const link = document.createElement('a');
    link.className = 'att-file';
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.title = name + ' 내려받기';

    const icon = document.createElement('span');
    icon.className = 'att-icon';
    icon.textContent = fileIcon(name, mimeType);

    const meta = document.createElement('span');
    meta.className = 'att-meta';
    const label = document.createElement('b');
    label.textContent = name;
    const sub = document.createElement('small');
    const ext = name.includes('.') ? name.split('.').pop().toUpperCase().slice(0, 6) : 'FILE';
    sub.textContent = ext + (a.size ? ' · ' + formatSize(a.size) : '') + ' · 내려받기';
    meta.append(label, sub);

    link.append(icon, meta);
    wrap.appendChild(link);
  }
  return wrap;
}

/* -------------------------------- state -------------------------------- */

function currentAgent() {
  const visible = visibleAgents();
  return visible.find((a) => a.id === S.selected) || visible[0] || null;
}

function ensureSelected() {
  const visible = visibleAgents();
  if (!visible.length) return;
  if (!S.selected || !visible.some((a) => a.id === S.selected)) {
    S.selected = visible[0].id;
    localStorage.setItem(STORAGE.agent, S.selected);
  }
}

function ensureRoom() {
  const wanted = new URLSearchParams(window.location.search).get('room');
  if (wanted && (roomById(wanted) || wanted === MINUTES_ROOM)) {
    S.room = wanted;
    return;
  }
  if (S.room && (roomById(S.room) || S.room === MINUTES_ROOM)) return;
  const saved = localStorage.getItem(STORAGE.room) || localStorage.getItem(STORAGE.tab);
  if (saved === MINUTES_ROOM) S.room = MINUTES_ROOM;
  else S.room = roomById(saved) ? saved : 'directive';
}

async function loadState() {
  try {
    const data = await api('/api/state');
    S.agents = data.agents || [];
    S.rooms = data.roomList || [];
    S.office = data.office || null;
    S.meetings = data.meetingsByRoom || {};
    S.meeting = data.meeting || meetingOf('chat');
    if (data.stateRev) S.stateRev = data.stateRev;
    if (data.meetingsRev) S.meetingsRev = data.meetingsRev;
    ensureSelected();
    ensureRoom();
    setServerPill(true, data.office && data.office.demo ? '데모 모드' : '서버 연결됨');
    renderRoomTabs();
    renderChrome();
    renderAgentStrips();
    renderMentionBars();
    renderBoard(S.room);
    renderMeetingBar(S.room);
    syncSettingsView();
    if (S.room === MINUTES_ROOM) loadMeetings();
  } catch (err) {
    setServerPill(false, '서버 끊김');
  }
}

async function loadMessages(room) {
  if (!room || room === MINUTES_ROOM) return;
  try {
    const data = await api('/api/messages?room=' + encodeURIComponent(room) + '&limit=300');
    const list = data.messages || [];
    const first = !S.primed[room];
    if (data.msgRev) S.msgRev[room] = String(data.msgRev);
    S.msgs[room] = list;
    if (data.meeting) {
      S.meetings[room] = data.meeting;
      const rec = roomById(room);
      if (rec) rec.meeting = data.meeting;
    }
    collectForNotifications(room, list, first);
    S.primed[room] = true;
    renderMessages(room);
    renderMeetingBar(room);
    renderBoard(room);
    setServerPill(true, S.office && S.office.demo ? '데모 모드' : '서버 연결됨');
  } catch (err) {
    setServerPill(false, '서버 끊김');
  }
}

/* ------------------------------- rendering ------------------------------- */

function renderRoomTabs() {
  for (const btn of $$('.tab[data-room]')) {
    const on = btn.dataset.room === S.room;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  const extra = $('#roomTabsExtra');
  if (!extra) return;
  extra.innerHTML = '';
  for (const room of S.rooms) {
    if (room.builtin) continue;
    const wrap = document.createElement('span');
    wrap.className = 'tab-wrap';
    wrap.dataset.room = room.id;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tab' + (room.id === S.room ? ' active' : '');
    btn.dataset.room = room.id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', room.id === S.room ? 'true' : 'false');
    btn.title = room.name;
    btn.innerHTML = '<span class="tab-emoji" aria-hidden="true">' + escapeHtml(room.emoji || '🗂') + '</span> '
      + escapeHtml(room.name);
    btn.addEventListener('click', () => setRoom(room.id));

    const menu = document.createElement('button');
    menu.type = 'button';
    menu.className = 'tab-menu';
    menu.textContent = '⋯';
    menu.title = '방 이름 바꾸기 · 삭제';
    menu.setAttribute('aria-label', room.name + ' 방 관리');
    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      openRoomDialog(room);
    });

    wrap.append(btn, menu);
    extra.appendChild(wrap);
  }
}

function renderChrome() {
  const room = activeRoom();
  const agent = currentAgent();
  const agentName = agent ? agent.name : '에이전트';
  const sec = agent ? agent.heartbeatSec : 25;
  renderTargetSelect();

  const du = ui('directive');
  if (du.sub) {
    du.sub.textContent = '지시를 보내면 ' + agentName + josa(agentName, '이', '가') + ' ' + sec + '초 안에 확인해요.';
  }
  if (du.input) du.input.placeholder = agentName + '에게 지시';
  if (du.seen) {
    du.seen.innerHTML = '';
    du.seen.appendChild(document.createElement('i'));
    du.seen.appendChild(document.createTextNode(agent && agent.lastSeenTime ? '마지막 확인 ' + agent.lastSeenTime : '마지막 확인 --:--:--'));
    du.seen.classList.toggle('live', !!(agent && agent.online));
  }

  const meeting = meetingOf('chat');
  const names = (meeting.orderNames && meeting.orderNames.length ? meeting.orderNames : visibleAgents().map((a) => a.name));
  // 지난 회의의 값이 아니라, 다음에 시작할 때 쓸 5~30회 중 고른 값을 알려 줍니다.
  const turnShown = meeting.active
    ? (meeting.maxTurns || TURN_OPTIONS[0])
    : (S.turnChoice.chat ? snapTurns(S.turnChoice.chat) : snapTurns(meeting.maxTurns || TURN_OPTIONS[0]));
  const durationLabel = meeting.active
    ? snapDuration(meeting.durationMinutes || DEFAULT_DURATION)
    : chosenDurationOf('chat', ui('chat'), meeting);
  const shownLabel = turnLabel(turnShown);
  let meetingHint = '여러 에이전트가 번갈아 회의를 하려면 ‘에이전트 채팅방’ 탭을 열어 보세요.';
  if (names.length === 2) {
    meetingHint = names[0] + josa(names[0], '과', '와') + ' ' + names[1] + josa(names[1], '이', '가') + ' '
      + shownLabel + ' 번갈아 회의 후 자동 종료 (최대 ' + durationLabel + '분)';
  } else if (names.length > 2) {
    meetingHint = names.length + '명이 ' + shownLabel + ' 번갈아 회의 후 자동 종료 (최대 '
      + durationLabel + '분)';
  }
  if (du.hint) du.hint.textContent = agentName + josa(agentName, '이', '가') + ' ' + sec + '초마다 새 지시를 확인하고 답변해요.';
  if (du.turnHint) du.turnHint.textContent = meetingHint;

  for (const kind of ['chat', 'topic']) {
    const u = ui(kind);
    const roomId = roomOfKind(kind);
    const rec = roomById(roomId);
    if (u.seen) {
      u.seen.innerHTML = '';
      u.seen.appendChild(document.createElement('i'));
      const count = visibleAgents().length;
      u.seen.appendChild(document.createTextNode('참석 ' + count + '명'));
      u.seen.classList.toggle('live', S.agents.some((a) => a.online && !a.hidden));
    }
    if (kind === 'topic' && rec) {
      if (u.title) u.title.textContent = (rec.emoji ? rec.emoji + ' ' : '') + rec.name;
      if (u.sub) u.sub.textContent = '주제별 작업방 · @이름 으로 직원을 부르고, 회의도 따로 열 수 있어요.';
      if (u.input) u.input.placeholder = '메시지를 입력하세요';
      if (u.hint) u.hint.textContent = '@이름 으로 부르면 그 직원이 답해요. 회의를 시작하면 순서대로 발언해요.';
      if (u.turnHint) u.turnHint.textContent = '방 이름·아이콘은 탭의 ⋯ 버튼에서 바꾸거나 지울 수 있어요.';
    }
  }
  if (du.input) {
    // 비서실 지시 방의 미리보기 상태를 유지합니다.
  }
  const cu = ui('chat');
  if (cu.input) cu.input.placeholder = '진행자로 한마디 남기기';

  for (const kind of ['directive', 'chat', 'topic']) {
    const u = ui(kind);
    if (u.update) u.update();
  }
}

function renderAgentStrips() {
  const sig = S.agents.map((a) => [a.id, a.name, a.role, a.subtitle, a.emoji, a.color, a.online, a.lastSeen, a.hidden].join('~')).join('|')
    + '#' + S.selected;
  if (sig === S.agentSig) return;
  S.agentSig = sig;
  renderAgentStrip('directive', true);
  renderAgentStrip('chat', false);
  renderAgentStrip('topic', false);
}

function renderAgentStrip(kind, selectable) {
  const u = ui(kind);
  const container = u && u.agents;
  if (!container) return;
  container.innerHTML = '';
  for (const agent of visibleAgents()) {
    const card = document.createElement(selectable ? 'button' : 'div');
    card.className = 'agent-card' + (selectable && agent.id === S.selected ? ' selected' : '');
    card.setAttribute('data-agent', agent.id);
    if (selectable) {
      card.type = 'button';
      card.setAttribute('aria-pressed', agent.id === S.selected ? 'true' : 'false');
      card.title = agent.name + '에게 지시하기';
      card.addEventListener('click', () => selectAgent(agent.id));
    } else {
      card.style.cursor = 'default';
    }

    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.style.background = hexToRgba(agent.color, 0.14);
    avatar.style.color = agent.color;
    avatar.textContent = agent.emoji || '🤖';

    const meta = document.createElement('span');
    meta.className = 'agent-meta';
    const name = document.createElement('b');
    name.textContent = agent.name;
    const small = document.createElement('small');
    small.textContent = agent.role + (agent.subtitle && agent.subtitle !== agent.role ? ' · ' + agent.subtitle : '');
    const seen = document.createElement('time');
    seen.className = 'agent-seen';
    seen.textContent = agent.lastSeenTime ? '마지막 확인 ' + agent.lastSeenTime : '아직 확인 전';
    seen.title = agent.lastSeenTime ? '마지막 확인 ' + agent.lastSeenTime : '아직 확인 기록이 없어요';
    meta.append(name, small, seen);

    const state = document.createElement('span');
    state.className = 'state-pill ' + (agent.online ? 'online' : (agent.lastSeen ? 'offline' : ''));
    state.appendChild(document.createElement('i'));
    state.appendChild(document.createTextNode(agent.online ? '연결됨' : (agent.lastSeen ? '오프라인' : '대기 중')));

    card.append(avatar, meta, state);
    container.appendChild(card);
  }
}

function selectAgent(id) {
  if (!S.agents.some((a) => a.id === id)) return;
  S.selected = id;
  localStorage.setItem(STORAGE.agent, id);
  const sel = $('#directiveTarget');
  if (sel) { sel.dataset.sig = ''; sel.value = id; }
  renderChrome();
  renderMessages('directive', true);
  const el = ui('directive').chatEl;
  if (el) el.scrollTop = el.scrollHeight;
}

// 지시할 직원 고르기: 방 머리줄의 작은 선택칸 (명패 줄을 없애도 대상을 바꿀 수 있게)
function renderTargetSelect() {
  const sel = $('#directiveTarget');
  if (!sel) return;
  const visible = visibleAgents();
  const sig = visible.map((a) => a.id + '~' + a.name + '~' + a.online).join('|') + '#' + S.selected;
  if (sel.dataset.sig === sig) return;
  sel.dataset.sig = sig;
  sel.innerHTML = '';
  for (const a of visible) {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = (a.emoji ? a.emoji + ' ' : '') + a.name + (a.online ? '' : ' · 오프라인');
    sel.appendChild(opt);
  }
  sel.value = S.selected || (visible[0] ? visible[0].id : '');
}

/* ------------------------------ 업무 분담판 ------------------------------ */

function isBoardOpen() {
  return !!S.boardOpen;
}

function setBoardOpen(open) {
  S.boardOpen = !!open;
  localStorage.setItem(STORAGE.board, S.boardOpen ? '1' : '0');
}

function renderBoard(room) {
  const u = ui(room);
  if (!u || !u.board) return;
  const board = boardOf(room);
  const open = isBoardOpen();
  u.boardBody.hidden = !open;
  u.boardToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  u.boardPhase.dataset.phase = board ? board.phase : 'idle';

  if (!board) {
    u.boardPhase.textContent = '대기';
    u.boardSummary.textContent = '직원 정보를 불러오는 중';
    u.boardMembers.innerHTML = '';
    return;
  }
  u.boardPhase.textContent = board.phaseLabel;
  u.boardSummary.textContent = board.summary;

  if (!open) {
    u.boardMembers.innerHTML = '';
    u.memberSig = '';
    return;
  }

  const members = Array.isArray(board.members) ? board.members : [];
  const sig = members.map((m) => [m.id, m.name, m.role, m.assignedRole, m.note, m.status, m.statusLabel, m.online].join('~')).join('|');
  if (u.memberSig === sig) return;
  // 사용자가 역할을 고치는 중이면 화면을 갈아엎지 않습니다.
  if (u.boardBody.contains(document.activeElement)) return;
  u.memberSig = sig;

  u.boardMembers.innerHTML = '';
  for (const m of members) {
    const row = document.createElement('div');
    row.className = 'board-member';
    row.dataset.agent = m.id;

    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.style.background = hexToRgba(m.color, 0.14);
    avatar.style.color = m.color;
    avatar.textContent = m.emoji || '🤖';

    const main = document.createElement('div');
    main.className = 'bm-main';
    const nameLine = document.createElement('div');
    nameLine.className = 'bm-name';
    const strong = document.createElement('b');
    strong.textContent = m.name;
    nameLine.appendChild(strong);
    if (m.isAuto) {
      const tag = document.createElement('span');
      tag.className = 'bm-tag';
      tag.textContent = '자동 응답';
      nameLine.appendChild(tag);
    }

    const role = document.createElement('input');
    role.className = 'bm-role';
    role.maxLength = 60;
    role.placeholder = m.role ? '담당 역할 (기본: ' + m.role + ')' : '담당 역할 (예: 일정 정리)';
    role.value = m.assignedRole || '';
    role.dataset.field = 'role';
    role.setAttribute('aria-label', m.name + ' 담당 역할');

    const note = document.createElement('input');
    note.className = 'bm-note';
    note.maxLength = 200;
    note.placeholder = '메모 (선택)';
    note.value = m.note || '';
    note.dataset.field = 'note';
    note.setAttribute('aria-label', m.name + ' 담당 메모');

    main.append(nameLine, role, note);

    const state = document.createElement('span');
    state.className = 'state-pill state-' + (m.status || 'idle') + (m.status === 'turn' ? ' online' : '');
    state.appendChild(document.createElement('i'));
    state.appendChild(document.createTextNode(m.statusLabel || '대기'));

    row.append(avatar, main, state);
    u.boardMembers.appendChild(row);
  }
}

async function saveBoard(room) {
  const u = ui(room);
  if (!u || !u.boardMembers) return;
  const assignments = [];
  for (const row of $$('.board-member', u.boardMembers)) {
    const id = row.dataset.agent;
    const role = $('[data-field="role"]', row);
    const note = $('[data-field="note"]', row);
    assignments.push({ id, role: role ? role.value : '', note: note ? note.value : '' });
  }
  if (!assignments.length) return;
  try {
    await api('/api/rooms/' + encodeURIComponent(room) + '/assignments', {
      method: 'PATCH',
      body: JSON.stringify({ assignments })
    });
    u.memberSig = '';
    toast('업무 분담을 저장했어요.');
    await loadState();
    renderBoard(room);
  } catch (err) {
    toast(err.message);
  }
}

/* ------------------------------ 메시지 그리기 ------------------------------ */

function renderMessages(room, force) {
  const u = ui(room);
  const container = u && u.chatEl;
  if (!container) return;
  const all = S.msgs[room] || [];
  const list = room === 'directive'
    ? all.filter((m) => m.system || m.target === S.selected || m.sender === S.selected)
    : all;

  const readCount = list.filter((m) => m.read).length;
  const lastId = list.length ? list[list.length - 1].id : 0;
  const sig = lastId + ':' + list.length + ':' + readCount + ':' + S.agents.map((a) => a.name).join('|')
    + (room === 'directive' ? '#' + S.selected : '');
  if (!force && S.sig[room] === sig && S.rendered[room]) return;
  S.sig[room] = sig;
  S.rendered[room] = true;

  const nearBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 90;
  const prevScroll = container.scrollTop;
  const prevCount = container.dataset.count ? Number(container.dataset.count) : 0;

  container.innerHTML = '';

  if (!list.length) {
    container.appendChild(emptyState(room));
    container.dataset.count = '0';
    return;
  }

  const frag = document.createDocumentFragment();
  let lastDay = null;

  for (const m of list) {
    if (m.dateLabel && m.dateLabel !== lastDay) {
      lastDay = m.dateLabel;
      const day = document.createElement('div');
      day.className = 'day';
      const span = document.createElement('span');
      span.textContent = m.dateLabel;
      day.appendChild(span);
      frag.appendChild(day);
    }

    if (m.system) {
      frag.appendChild(systemMessage(m));
      continue;
    }

    const isUser = !m.isAgent;
    const row = document.createElement('div');
    row.className = 'msg ' + (isUser ? 'user' : 'agent');

    const body = document.createElement('div');
    body.className = 'body';

    if (!isUser) {
      const agent = S.agents.find((a) => a.id === m.sender);
      const avatar = document.createElement('span');
      avatar.className = 'avatar';
      avatar.style.background = hexToRgba(agent ? agent.color : '#7c5cf0', 0.14);
      avatar.style.color = agent ? agent.color : '#7c5cf0';
      avatar.textContent = agent ? agent.emoji : '🤖';
      row.appendChild(avatar);

      const who = document.createElement('div');
      who.className = 'who';
      who.textContent = agent ? agent.name : (m.senderName || '에이전트');
      body.appendChild(who);
    } else {
      const who = document.createElement('div');
      who.className = 'who';
      const mentionNames = Array.isArray(m.mentionNames) ? m.mentionNames : [];
      if (room === 'directive') {
        if (m.mentionAll) who.textContent = '모든 에이전트에게';
        else if (mentionNames.length) who.textContent = mentionNames.join(', ') + '에게';
        else who.textContent = (m.targetName || '에이전트') + '에게';
      } else if (room === 'chat') {
        who.textContent = '진행자';
      } else {
        who.textContent = m.mentionAll ? '모든 에이전트에게'
          : (mentionNames.length ? mentionNames.join(', ') + '에게' : '나');
      }
      body.appendChild(who);
    }

    const line = document.createElement('div');
    line.className = 'line';

    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const attachments = Array.isArray(m.attachments) ? m.attachments : [];
    if (m.text) renderMentionText(bubble, m.text);
    if (attachments.length) {
      if (!m.text) bubble.classList.add('bare');
      bubble.appendChild(attachmentsBlock(attachments));
    }

    const stamp = document.createElement('div');
    stamp.className = 'stamp';
    const time = document.createElement('span');
    time.textContent = messageTime(m.createdAt);
    stamp.appendChild(time);

    if (isUser) {
      const read = document.createElement('em');
      if (room === 'directive') {
        read.className = m.read ? 'read' : '';
        read.textContent = m.read ? '확인됨' : '전송됨';
        stamp.appendChild(read);
      }
    }

    stamp.appendChild(deleteButton(m, room));

    if (isUser) line.append(stamp, bubble);
    else line.append(bubble, stamp);

    body.appendChild(line);
    row.appendChild(body);
    frag.appendChild(row);
  }

  container.appendChild(frag);
  container.dataset.count = String(list.length);

  if (nearBottom || prevCount === 0) {
    container.scrollTop = container.scrollHeight;
  } else {
    container.scrollTop = prevScroll;
  }
}

function systemMessage(m) {
  const row = document.createElement('div');
  row.className = 'msg system';
  const pill = document.createElement('div');
  pill.className = 'pill';
  pill.textContent = m.text;
  row.appendChild(pill);
  return row;
}

function deleteButton(m, room) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'msg-del';
  button.dataset.id = String(m.id);
  button.dataset.armed = '';
  button.textContent = '✕';
  button.title = '이 메시지 삭제';
  button.setAttribute('aria-label', '이 메시지 삭제');
  button.addEventListener('click', () => armDeleteMessage(button, m, room));
  return button;
}

function armDeleteMessage(button, message, room) {
  if (button.dataset.armed === '1') {
    clearTimeout(Number(button.dataset.timer) || 0);
    button.dataset.armed = '';
    deleteMessage(message, room, button);
    return;
  }
  button.dataset.armed = '1';
  button.classList.add('armed');
  button.textContent = '삭제?';
  button.title = '한 번 더 누르면 지워요';
  button.setAttribute('aria-label', '한 번 더 누르면 이 메시지를 지웁니다');
  clearTimeout(Number(button.dataset.timer) || 0);
  const timer = setTimeout(() => {
    button.dataset.timer = '';
    if (!button.isConnected || button.dataset.armed !== '1') return;
    button.dataset.armed = '';
    button.classList.remove('armed');
    button.textContent = '✕';
    button.title = '이 메시지 삭제';
    button.setAttribute('aria-label', '이 메시지 삭제');
  }, 3000);
  button.dataset.timer = String(timer);
}

async function deleteMessage(message, room, button) {
  button.disabled = true;
  button.classList.remove('armed');
  button.textContent = '…';
  try {
    await api('/api/messages/' + message.id, { method: 'DELETE' });
    S.msgs[room] = (S.msgs[room] || []).filter((m) => m.id !== message.id);
    S.sig[room] = '';
    renderMessages(room, true);
    toast('메시지를 지웠어요.');
  } catch (err) {
    button.disabled = false;
    button.textContent = '✕';
    toast(err.message);
    if (err.message && err.message.indexOf('없습니다') >= 0) loadMessages(room);
  }
}

function emptyState(room) {
  const wrap = document.createElement('div');
  wrap.className = 'empty';
  const icon = document.createElement('div');
  icon.className = 'empty-icon';
  const kind = panelKind(room);
  icon.textContent = kind === 'directive' ? '🗂' : (kind === 'chat' ? '💬' : '📋');
  const title = document.createElement('b');
  const desc = document.createElement('span');
  if (kind === 'directive') {
    title.textContent = '아직 지시가 없어요';
    desc.textContent = '아래에 지시를 입력하면 담당 에이전트가 확인하고 답변해요.';
  } else if (kind === 'chat') {
    title.textContent = '아직 회의가 없어요';
    desc.textContent = '회의를 시작하면 에이전트들이 순서대로 발언해요.';
  } else {
    title.textContent = '아직 대화가 없어요';
    desc.textContent = '이 방에 @이름 으로 말을 걸거나, 회의를 시작해 보세요.';
  }
  wrap.append(icon, title, desc);
  return wrap;
}

// 회의가 끝나면(진행 중 → 종료) 그 방에 적어 둔 회의 안건을 비웁니다.
function clearAgendaDraft(room) {
  S.agendaDraft[room] = '';
  // 작업방 입력칸은 지금 보고 있는 작업방 하나를 같이 쓰므로, 보고 있지 않은 방이면 값만 비웁니다.
  if (roomOfKind(panelKind(room)) !== room) return;
  const u = ui(room);
  if (u && u.agenda) u.agenda.value = '';
}

function renderMeetingBar(room) {
  const u = ui(room);
  if (!u || !u.meetingBar) return;
  const meeting = meetingOf(room);
  const active = !!meeting.active;

  // 회의가 진행 중(true)에서 막 끝난(false) 순간에만 안건을 비웁니다.
  // 대기 중 폴링에서는 사용자가 다음 회의 안건을 적고 있어도 지우지 않습니다.
  if (S.meetingActive[room] === true && !active) clearAgendaDraft(room);
  S.meetingActive[room] = active;

  // 회의 시작 영역을 접으면 채팅이 그만큼 넓어집니다. (상태 줄은 그대로 남김)
  const open = foldOf(room);
  if (u.meetingBody) u.meetingBody.hidden = !open;
  if (u.meetingFold) {
    u.meetingFold.textContent = open ? '접기' : '펼치기';
    u.meetingFold.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  // 드롭다운을 먼저 맞춰 둬야 대기 중 뱃지·안내 문구가 같은 값을 보여 줍니다.
  if (u.maxTurns) {
    u.maxTurns.disabled = active;
    const choice = S.turnChoice[room];
    if (!active && choice) u.maxTurns.value = String(snapTurns(choice));
    else if (!active && meeting.maxTurns && !u.maxTurns.dataset.touched) u.maxTurns.value = String(snapTurns(meeting.maxTurns));
  }
  if (u.duration) {
    u.duration.disabled = active;
    const picked = S.durationChoice[room];
    if (!active && picked) u.duration.value = String(snapDuration(picked));
    else if (!active && !u.duration.dataset.touched) u.duration.value = String(snapDuration(meeting.durationMinutes));
  }
  const shownTurns = active
    ? (meeting.maxTurns || chosenTurnsOf(room, u, meeting))
    : chosenTurnsOf(room, u, meeting);
  // 진행 중에는 실제로 돌고 있는 회의의 시간, 대기 중에는 다음에 시작할 때 쓸 시간을 보여 줍니다.
  const shownMinutes = active
    ? snapDuration(meeting.durationMinutes || DEFAULT_DURATION)
    : chosenDurationOf(room, u, meeting);

  if (u.turnLabel) u.turnLabel.textContent = turnLabel(shownTurns);
  if (u.turnPick) {
    u.turnPick.disabled = active;
    u.turnPick.setAttribute('aria-label', '최대 발언 수 ' + turnLabel(shownTurns) + ' · 눌러서 바꾸기');
  }
  if (u.agenda) {
    u.agenda.disabled = active;
    if (document.activeElement !== u.agenda) {
      const draft = S.agendaDraft[room];
      // 진행 중에만 서버에 적힌 회의 안건을 보여 주고, 대기 중에는 새로 적은 초안만 보여 줍니다.
      u.agenda.value = typeof draft === 'string' ? draft : (active ? (meeting.agenda || '') : '');
    }
  }

  u.meetingBar.classList.toggle('live', active);
  if (u.meetingState) u.meetingState.textContent = active ? '회의 진행 중' : '회의 대기 중';
  if (u.meetingProgress) {
    u.meetingProgress.textContent = active
      ? (meeting.turnCount || 0) + ' / ' + shownTurns + '회 · ' + shownMinutes + '분'
      : '최대 ' + shownTurns + '회 · ' + shownMinutes + '분';
  }

  if (u.meetingNext) {
    if (active) {
      u.meetingNext.innerHTML = '';
      u.meetingNext.appendChild(document.createTextNode('다음 발언: '));
      const b = document.createElement('b');
      b.textContent = meeting.nextAgentName || '대기 중';
      u.meetingNext.appendChild(b);
      u.meetingNext.appendChild(document.createTextNode(' · ' + shownMinutes + '분 후 자동 종료'));
      if (meeting.agenda) u.meetingNext.appendChild(document.createTextNode(' · 안건: ' + meeting.agenda));
    } else if (meeting.endedAt) {
      u.meetingNext.textContent = '최근 회의가 종료되었어요. 다시 시작할 수 있어요.';
    } else {
      u.meetingNext.textContent = '회의를 시작하면 에이전트들이 순서대로 발언해요.';
    }
  }

  if (u.meetingToggle) {
    u.meetingToggle.textContent = active ? '회의 종료' : '회의 시작';
    u.meetingToggle.classList.toggle('stop', active);
  }

  if (u.hint) {
    if (S.office && S.office.demo) {
      u.hint.textContent = '데모 모드로 실행 중이에요. 에이전트가 자동으로 답장하고 발언해요.';
    } else if (u.kind !== 'directive') {
      u.hint.textContent = '회의는 최대 ' + shownTurns + '회('
        + Math.max(1, Math.round(shownTurns / Math.max(1, visibleAgents().length))) + '바퀴), '
        + shownMinutes + '분이 지나면 자동으로 끝나요.';
    }
  }
  if (u.turnHint && u.kind !== 'directive') {
    u.turnHint.textContent = active && meeting.nextAgentName
      ? '지금은 ' + meeting.nextAgentName + josa(meeting.nextAgentName, '이', '가') + ' 발언할 차례예요.'
      : '에이전트는 자기 차례에만 발언해요. 진행자로 한마디 남길 수도 있어요.';
  }
}

/* -------------------------------- @멘션 -------------------------------- */

const mentionState = {};

function mentionStateOf(kind) {
  if (!mentionState[kind]) mentionState[kind] = { open: false, items: [], active: 0, start: 0, end: 0, sig: '' };
  return mentionState[kind];
}

function mentionInput(kind) {
  return ui(kind).input;
}

function mentionPop(kind) {
  return ui(kind).mentionPop;
}

function mentionItems() {
  const items = [{
    key: 'all', all: true, token: '@all', label: '@all', name: '전체',
    sub: '모든 에이전트 부르기', emoji: '👥', color: '#7c5cf0'
  }];
  for (const agent of visibleAgents()) {
    items.push({
      key: agent.id, all: false, token: '@' + agent.name, label: '@' + agent.name,
      name: agent.name, sub: agent.role || 'AI 에이전트',
      emoji: agent.emoji || '🤖', color: agent.color || '#7c5cf0', agent
    });
  }
  return items;
}

function renderMentionBars() {
  const sig = visibleAgents().map((a) => [a.id, a.name, a.emoji, a.color, a.role, a.online].join('~')).join('|');
  if (sig === S.mentionSig) return;
  S.mentionSig = sig;
  for (const kind of ['directive', 'chat', 'topic']) {
    const bar = ui(kind).mentions;
    if (!bar) continue;
    bar.innerHTML = '';
    for (const item of mentionItems()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mention-chip' + (item.all ? ' all' : '');
      btn.title = item.sub;
      btn.setAttribute('aria-label', item.label + ' ' + item.sub);
      const emoji = document.createElement('span');
      emoji.className = 'mention-chip-emoji';
      emoji.textContent = item.emoji;
      emoji.setAttribute('aria-hidden', 'true');
      const label = document.createElement('b');
      label.textContent = item.label;
      if (!item.all) label.style.color = item.color;
      // @all 은 '전체 호출'을 함께 써서 한눈에 알아보게 합니다. (좁은 화면에서는 @all 만)
      const full = document.createElement('span');
      full.className = 'mention-full';
      full.textContent = item.all ? '전체 호출' : '';
      // 부를 수 있는 직원이 지금 연결돼 있는지 점으로 보여 줍니다. (초록=연결, 회색=대기)
      const dot = document.createElement('i');
      dot.className = 'mention-dot';
      const online = item.all
        ? visibleAgents().some((a) => a.online)
        : !!(item.agent && item.agent.online);
      dot.classList.toggle('on', online);
      dot.title = item.all
        ? '연결된 직원 ' + visibleAgents().filter((a) => a.online).length + '명'
        : (online ? '연결됨' : '오프라인');
      btn.append(emoji, dot, label);
      if (item.all) btn.appendChild(full);
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => insertMentionAtCaret(kind, item));
      bar.appendChild(btn);
    }
  }
}

function insertMentionAtCaret(kind, item) {
  const inputEl = mentionInput(kind);
  if (!inputEl) return;
  const value = inputEl.value;
  const start = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : value.length;
  const end = typeof inputEl.selectionEnd === 'number' ? inputEl.selectionEnd : start;
  let from = start;
  let to = Math.max(start, end);
  if (start === end && Mentions) {
    const q = Mentions.queryAt(value, start);
    if (q) { from = q.start; to = q.end; }
  }
  replaceWithMention(kind, item, from, to);
}

function replaceWithMention(kind, item, from, to) {
  const inputEl = mentionInput(kind);
  if (!inputEl || !item) return;
  if (Mentions) {
    const res = Mentions.applyMention(inputEl.value, from, to, item.token);
    inputEl.value = res.value;
    inputEl.focus();
    try { inputEl.setSelectionRange(res.caret, res.caret); } catch (_) { /* ignore */ }
  } else {
    const token = item.token + ' ';
    const src = String(inputEl.value);
    inputEl.value = src.slice(0, from) + token + src.slice(to);
    inputEl.focus();
  }
  closeMentionPop(kind);
  const u = ui(kind);
  if (u.update) u.update();
}

function closeMentionPop(kind) {
  const st = mentionStateOf(kind);
  st.open = false;
  st.items = [];
  st.active = 0;
  const pop = mentionPop(kind);
  if (pop) { pop.hidden = true; pop.innerHTML = ''; }
}

function positionMentionPop(kind) {
  const pop = mentionPop(kind);
  const inputEl = mentionInput(kind);
  if (!pop || !inputEl) return;
  const rect = inputEl.getBoundingClientRect();
  const width = Math.min(Math.max(Math.round(rect.width), 240), 380);
  const left = Math.max(8, Math.min(Math.round(rect.left), window.innerWidth - width - 8));
  pop.style.width = width + 'px';
  pop.style.left = left + 'px';
  pop.style.bottom = 'auto';
  const height = pop.offsetHeight || 0;
  let top = rect.top - height - 8;
  if (top < 8) top = Math.min(rect.bottom + 8, window.innerHeight - height - 8);
  pop.style.top = Math.max(8, top) + 'px';
}

function renderMentionPop(kind) {
  const st = mentionStateOf(kind);
  const pop = mentionPop(kind);
  if (!pop) return;
  pop.innerHTML = '';
  st.items.forEach((item, index) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'mention-item' + (index === st.active ? ' active' : '');
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', index === st.active ? 'true' : 'false');

    const ava = document.createElement('span');
    ava.className = 'mention-ava';
    ava.style.background = hexToRgba(item.color, 0.14);
    ava.style.color = item.color;
    ava.textContent = item.emoji;

    const meta = document.createElement('span');
    meta.className = 'mention-meta';
    const label = document.createElement('b');
    label.textContent = item.label;
    const sub = document.createElement('small');
    sub.textContent = item.sub;
    meta.append(label, sub);

    row.append(ava, meta);
    row.addEventListener('mousedown', (e) => e.preventDefault());
    row.addEventListener('click', () => replaceWithMention(kind, item, st.start, st.end));
    pop.appendChild(row);
  });
  const foot = document.createElement('div');
  foot.className = 'mention-foot';
  foot.textContent = '↑↓ 이동 · Enter 넣기 · Esc 닫기';
  pop.appendChild(foot);
  pop.hidden = false;
  positionMentionPop(kind);
}

function updateMentionPop(kind) {
  if (!Mentions) return;
  const inputEl = mentionInput(kind);
  if (!inputEl) return;
  const q = Mentions.queryAt(inputEl.value, inputEl.selectionStart);
  if (!q) { closeMentionPop(kind); return; }
  const needle = String(q.query || '').toLowerCase();
  const items = mentionItems().filter((item) => {
    if (!needle) return true;
    return item.name.toLowerCase().indexOf(needle) >= 0
      || String(item.key || '').toLowerCase().indexOf(needle) >= 0
      || (item.all && 'all 전체 모두 everyone'.indexOf(needle) >= 0);
  });
  if (!items.length) { closeMentionPop(kind); return; }
  const st = mentionStateOf(kind);
  const sig = items.map((x) => x.key).join('|');
  const same = st.open && st.sig === sig;
  st.items = items;
  st.sig = sig;
  st.start = q.start;
  st.end = q.end;
  st.open = true;
  if (!same) st.active = 0;
  if (st.active >= items.length) st.active = 0;
  renderMentionPop(kind);
}

function handleMentionKey(kind, e) {
  if (e.isComposing || e.keyCode === 229) return false;
  const st = mentionStateOf(kind);
  if (!st.open || !st.items.length) return false;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    st.active = (st.active + 1) % st.items.length;
    renderMentionPop(kind);
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    st.active = (st.active - 1 + st.items.length) % st.items.length;
    renderMentionPop(kind);
    return true;
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    const item = st.items[st.active] || st.items[0];
    replaceWithMention(kind, item, st.start, st.end);
    return true;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    closeMentionPop(kind);
    return true;
  }
  return false;
}

function bindMention(kind) {
  const inputEl = mentionInput(kind);
  if (!inputEl) return;
  inputEl.addEventListener('input', (e) => {
    if (e && e.isComposing) return;
    updateMentionPop(kind);
  });
  inputEl.addEventListener('click', () => updateMentionPop(kind));
  inputEl.addEventListener('keyup', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) >= 0) updateMentionPop(kind);
  });
  inputEl.addEventListener('blur', () => setTimeout(() => closeMentionPop(kind), 150));
}

function renderMentionText(el, text) {
  const src = String(text || '');
  if (!Mentions) {
    el.textContent = src;
    return;
  }
  const segments = Mentions.splitSegments(src, S.agents);
  for (const seg of segments) {
    if (seg.type === 'mention') {
      const span = document.createElement('span');
      span.className = 'mention' + (seg.all ? ' all' : '');
      span.textContent = seg.text;
      el.appendChild(span);
    } else if (seg.text) {
      el.appendChild(document.createTextNode(seg.text));
    }
  }
}

/* -------------------------------- actions -------------------------------- */

function bindComposer(kind) {
  const u = ui(kind);
  const inputEl = u.input;
  const sendEl = u.send;
  const counterEl = u.count;
  if (!inputEl || !sendEl || !counterEl) return;
  const roomOf = () => roomOfKind(kind);

  const update = () => {
    const len = Array.from(inputEl.value).length;
    counterEl.textContent = String(len);
    const counter = counterEl.closest('.counter');
    if (counter) {
      counter.classList.toggle('near', len > 3600 && len <= 4000);
      counter.classList.toggle('over', len > 4000);
    }
    const hasPending = pendingOf(roomOf()).length > 0;
    sendEl.disabled = S.sending || (inputEl.value.trim().length === 0 && !hasPending) || len > 4000;
    if (u.attach) u.attach.disabled = S.sending;
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 150) + 'px';
  };

  inputEl.addEventListener('input', update);
  inputEl.addEventListener('keydown', (e) => {
    if (handleMentionKey(kind, e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (inputEl.closest('form')) inputEl.closest('form').requestSubmit();
    }
  });
  u.update = update;
  update();
}

async function sendMessage(room) {
  if (S.sending) return;
  const kind = panelKind(room);
  const u = ui(room);
  const inputEl = u.input;
  const sendEl = u.send;
  const text = inputEl.value.trim();
  const pending = pendingOf(room);
  if (!text && !pending.length) return;

  const agent = currentAgent();
  if (kind === 'directive' && !agent) {
    toast('지시할 에이전트가 없어요. 설정에서 다시 보이게 하거나 추가해 주세요.');
    return;
  }

  S.sending = true;
  sendEl.disabled = true;
  if (u.form) u.form.classList.add('sending');

  let routedTo = null;
  if (kind === 'directive' && Mentions) {
    const mentioned = Mentions.parseMentions(text, visibleAgents());
    if (!mentioned.all && mentioned.ids.length === 1) routedTo = mentioned.ids[0];
  }

  try {
    let attachments = [];
    if (pending.length) {
      sendEl.textContent = '올리는 중';
      attachments = await uploadPending(room);
    }

    const payload = { room, text, sender: 'user', isAgent: false };
    if (attachments.length) payload.attachments = attachments;
    if (kind === 'directive') payload.target = agent.id;

    await api('/api/messages', { method: 'POST', body: JSON.stringify(payload) });
    inputEl.value = '';
    S.pending[room] = [];
    renderChips(room);
    if (u.update) u.update();
    inputEl.focus();
    await loadMessages(room);
    await loadState();
    if (routedTo && routedTo !== S.selected && S.agents.some((a) => a.id === routedTo)) {
      selectAgent(routedTo);
    }
    const chat = u.chatEl;
    if (chat) chat.scrollTop = chat.scrollHeight;
    if (kind === 'directive') {
      const mentionInfo = Mentions ? Mentions.parseMentions(text, visibleAgents()) : null;
      const names = mentionInfo
        ? visibleAgents().filter((a) => mentionInfo.all || mentionInfo.ids.indexOf(a.id) >= 0).map((a) => a.name)
        : [];
      if (names.length > 1) {
        toast(names.join(', ') + '에게 보냈어요. 각자 카드를 눌러 답장을 볼 수 있어요.');
      } else if (names.length === 1) {
        toast(names[0] + josa(names[0], '이', '가') + (attachments.length ? ' 새 사진·파일과 지시를 확인하면 답장해요.' : ' 새 지시를 확인하면 답장해요.'));
      } else if (agent) {
        toast(agent.name + josa(agent.name, '이', '가') + (attachments.length ? ' 새 사진·파일과 지시를 확인하면 답장해요.' : ' 새 지시를 확인하면 답장해요.'));
      }
    }
  } catch (err) {
    toast(err.message);
  } finally {
    S.sending = false;
    sendEl.textContent = kind === 'directive' ? '지시' : '보내기';
    if (u.form) u.form.classList.remove('sending');
    if (u.update) u.update();
  }
}

async function toggleMeeting(room) {
  const u = ui(room);
  const meeting = meetingOf(room);
  if (u.meetingToggle) u.meetingToggle.disabled = true;
  try {
    if (meeting.active) {
      await api('/api/meeting', { method: 'POST', body: JSON.stringify({ action: 'stop', room }) });
      S.meetingActive[room] = false;
      clearAgendaDraft(room);
      toast('회의를 종료했어요.');
    } else {
      const maxTurns = snapTurns((u.maxTurns && Number(u.maxTurns.value)) || 5);
      const durationMinutes = snapDuration((u.duration && Number(u.duration.value)) || DEFAULT_DURATION);
      const agenda = u.agenda ? String(u.agenda.value || '').trim().slice(0, 200) : '';
      S.turnChoice[room] = maxTurns;
      S.durationChoice[room] = durationMinutes;
      S.agendaDraft[room] = agenda;
      if (u.maxTurns) u.maxTurns.dataset.touched = '1';
      if (u.duration) u.duration.dataset.touched = '1';
      // 순서는 서버 기본값(제미나이 → 그록 → 피클AI → 엔비디아 → 엑사원)을 그대로 씁니다.
      await api('/api/meeting', {
        method: 'POST',
        body: JSON.stringify({ action: 'start', room, maxTurns, durationMinutes, agenda })
      });
      toast('회의를 시작했어요. 최대 ' + turnLabel(maxTurns) + ' · ' + durationMinutes + '분이에요.');
    }
    await loadMessages(room);
    await loadState();
    if (S.room === MINUTES_ROOM) loadMeetings();
  } catch (err) {
    toast(err.message);
  } finally {
    if (u.meetingToggle) u.meetingToggle.disabled = false;
  }
}

/* -------------------------------- 회의록 -------------------------------- */

async function loadMeetings(force) {
  const now = Date.now();
  if (!force && now - S.meetingsLoadedAt < 2500) return;
  S.meetingsLoadedAt = now;
  try {
    const data = await api('/api/meetings?limit=40');
    S.meetingsLog = Array.isArray(data.meetings) ? data.meetings : [];
    if (data.meetingsRev) S.meetingsRev = String(data.meetingsRev);
    renderMinutes();
  } catch (err) {
    const list = $('#minutesList');
    if (list && !S.meetingsLog.length) {
      list.innerHTML = '';
      const err0 = document.createElement('div');
      err0.className = 'minutes-empty';
      err0.textContent = '회의록을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.';
      list.appendChild(err0);
    }
  }
}

function minuteStamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function renderMinutes() {
  const list = $('#minutesList');
  if (!list) return;
  const count = $('#minutesCount');
  if (count) {
    count.innerHTML = '';
    count.appendChild(document.createElement('i'));
    count.appendChild(document.createTextNode('기록 ' + S.meetingsLog.length + '건'));
    count.classList.toggle('live', S.meetingsLog.some((m) => m.status === 'active'));
  }
  const sub = $('#minutesSub');
  if (sub) {
    const active = S.meetingsLog.filter((m) => m.status === 'active').length;
    sub.textContent = active
      ? '지금 진행 중인 회의 ' + active + '개 · 끝난 회의는 발언까지 여기 남아요.'
      : '진행·종료된 회의가 여기에 카드로 쌓여요.';
  }
  // 내용이 그대로면 다시 그리지 않습니다. (6초마다 다시 그리면 스크롤이 맨 위로 튀고 펼친 카드가 접힙니다)
  const sig = S.meetingsLog
    .map((m) => [m.id, m.status, m.turnCount || 0, (m.minutes && m.minutes.length) || 0, m.reason ? 1 : 0].join(':'))
    .join('|');
  if (list.dataset.sig === sig) return;
  const prevScroll = list.scrollTop;
  const openIds = new Set(Array.from(list.querySelectorAll('.minute-card.open')).map((c) => c.dataset.id));
  list.innerHTML = '';
  if (!S.meetingsLog.length) {
    const empty = document.createElement('div');
    empty.className = 'minutes-empty';
    const icon = document.createElement('span');
    icon.className = 'minutes-empty-icon';
    icon.textContent = '📚';
    const title = document.createElement('b');
    title.textContent = '아직 회의록이 없습니다';
    const desc = document.createElement('span');
    desc.textContent = '에이전트 채팅방이나 작업방에서 회의를 시작하면 여기에 기록이 남습니다.';
    empty.append(icon, title, desc);
    list.appendChild(empty);
    list.dataset.sig = sig;
    list.scrollTop = 0;
    return;
  }

  for (const item of S.meetingsLog) {
    const card = document.createElement('article');
    card.className = 'minute-card' + (item.status === 'active' ? ' live' : '');
    card.dataset.id = item.id;

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'minute-head';
    head.setAttribute('aria-expanded', 'false');

    const top = document.createElement('div');
    top.className = 'minute-top';
    const room = document.createElement('span');
    room.className = 'minute-room';
    room.textContent = (item.roomName || item.room) + ' · ' + minuteStamp(item.startedAt);
    const status = document.createElement('span');
    status.className = 'minute-status ' + (item.status === 'active' ? 'on' : 'done');
    status.textContent = item.status === 'active' ? '진행 중' : '종료';
    top.append(room, status);

    const title = document.createElement('h3');
    title.className = 'minute-title';
    title.textContent = item.agenda || '안건 없이 연 회의';

    const meta = document.createElement('div');
    meta.className = 'minute-meta';
    meta.textContent = item.turnCount + ' / ' + item.maxTurns + '회 · ' + item.durationMinutes + '분'
      + (item.orderNames && item.orderNames.length ? ' · ' + item.orderNames.join(', ') : '');

    head.append(top, title, meta);
    card.appendChild(head);

    const body = document.createElement('div');
    body.className = 'minute-body';
    body.hidden = true;
    const minutes = Array.isArray(item.minutes) ? item.minutes : [];
    if (!minutes.length) {
      const none = document.createElement('p');
      none.className = 'minute-none';
      none.textContent = item.status === 'active' ? '회의가 끝나면 발언이 여기에 정리돼요.' : '남은 발언이 없어요.';
      body.appendChild(none);
    } else {
      for (const m of minutes) {
        const row = document.createElement('div');
        row.className = 'minute-line' + (m.system ? ' sys' : '');
        const who = document.createElement('b');
        who.textContent = m.senderName || (m.system ? '시스템' : '직원');
        const text = document.createElement('p');
        text.textContent = m.text || '';
        row.append(who, text);
        body.appendChild(row);
      }
    }
    if (item.reason) {
      const reason = document.createElement('p');
      reason.className = 'minute-reason';
      reason.textContent = item.reason;
      body.appendChild(reason);
    }
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'minute-jump';
    jump.textContent = (item.roomName || '방') + ' 대화로 가기 →';
    jump.addEventListener('click', () => {
      if (roomById(item.room)) setRoom(item.room);
      else toast('지워진 방의 회의록이에요.');
    });
    body.appendChild(jump);
    card.appendChild(body);

    head.addEventListener('click', () => {
      const open = body.hidden;
      body.hidden = !open;
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      card.classList.toggle('open', open);
    });

    list.appendChild(card);
  }

  list.dataset.sig = sig;
  // 다시 그린 뒤에도 펼쳐 둔 카드와 보던 위치를 그대로 돌려놓습니다.
  if (openIds.size) {
    for (const card of list.querySelectorAll('.minute-card')) {
      if (!openIds.has(card.dataset.id)) continue;
      const body = card.querySelector('.minute-body');
      const head = card.querySelector('.minute-head');
      if (body) body.hidden = false;
      if (head) head.setAttribute('aria-expanded', 'true');
      card.classList.add('open');
    }
  }
  if (prevScroll > 0) list.scrollTop = prevScroll;
}

/* -------------------------------- 방 이동 -------------------------------- */

function setRoom(roomId, silent) {
  const isMinutes = roomId === MINUTES_ROOM;
  if (!isMinutes && !roomById(roomId)) roomId = 'directive';
  const prev = S.room;
  if (prev && prev !== MINUTES_ROOM) {
    const prevUi = ui(prev);
    if (prevUi && prevUi.input) S.drafts[prev] = prevUi.input.value;
  }
  S.room = roomId;
  localStorage.setItem(STORAGE.room, roomId);
  localStorage.setItem(STORAGE.tab, roomId);

  $('#panel-directive').hidden = roomId !== 'directive';
  $('#panel-chat').hidden = roomId !== 'chat';
  $('#panel-topic').hidden = isMinutes || BUILTIN_ROOMS.indexOf(roomId) >= 0;
  const minutesPanel = $('#panel-minutes');
  if (minutesPanel) minutesPanel.hidden = !isMinutes;

  renderRoomTabs();
  renderChrome();
  if (isMinutes) {
    renderMinutes();
    loadMeetings(true);
  } else {
    renderBoard(roomId);
    renderMeetingBar(roomId);
    renderMessages(roomId, true);
  }
  for (const kind of ['directive', 'chat', 'topic']) closeMentionPop(kind);

  if (!isMinutes) {
    const u = ui(roomId);
    if (u && u.chatEl) u.chatEl.scrollTop = u.chatEl.scrollHeight;
    if (u && u.update) u.update();
    if (u && u.input) {
      // 방을 바꾸면 그 방에 쓰던 내용을 되살립니다. (다른 방으로 새지 않음)
      u.input.value = S.drafts[roomId] || '';
      if (u.update) u.update();
    }
  }

  try {
    if (!silent) {
      const url = new URL(window.location.href);
      url.searchParams.set('room', roomId);
      window.history.replaceState(null, '', url.toString());
    }
  } catch (_) { /* ignore */ }

  if (!silent) {
    if (isMinutes) {
      loadState();
    } else {
      loadMessages(roomId);
      loadState();
    }
  }
}

async function copyRoomLink(room) {
  let url;
  try {
    const u = new URL(window.location.href);
    u.searchParams.set('room', room);
    url = u.toString();
  } catch (_) {
    url = window.location.origin + '/?room=' + encodeURIComponent(room);
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('방 링크를 복사했어요. 붙여넣으면 이 방으로 바로 열려요.');
  } catch (_) {
    try {
      const area = document.createElement('textarea');
      area.value = url;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      toast('방 링크를 복사했어요.');
    } catch (_) {
      toast('링크: ' + url);
    }
  }
}

/* -------------------------------- 방 만들기 -------------------------------- */

const roomDialogState = { mode: 'create', id: null };

function openRoomDialog(room) {
  const dialog = $('#roomDialog');
  if (!dialog) return;
  roomDialogState.mode = room ? 'edit' : 'create';
  roomDialogState.id = room ? room.id : null;
  $('#roomDialogTitle').textContent = room ? '방 관리' : '새 작업방';
  $('#roomDialogDesc').textContent = room
    ? '이름·아이콘을 바꾸거나 방을 지울 수 있어요.'
    : '주제별로 대화·회의를 따로 모아요.';
  $('#roomNameInput').value = room ? room.name : '';
  $('#roomEmojiInput').value = room ? (room.emoji || '🗂') : '🗂';
  $('#roomSaveBtn').textContent = room ? '저장' : '만들기';
  $('#roomDeleteBtn').hidden = !room;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  setTimeout(() => $('#roomNameInput').focus(), 30);
}

function closeRoomDialog() {
  const dialog = $('#roomDialog');
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

async function submitRoomForm(event) {
  if (event) event.preventDefault();
  const name = $('#roomNameInput').value.trim();
  const emoji = $('#roomEmojiInput').value.trim();
  if (!name) {
    toast('방 이름을 입력해 주세요.');
    return;
  }
  try {
    if (roomDialogState.mode === 'create') {
      const data = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ name, emoji }) });
      closeRoomDialog();
      await loadState();
      if (data.room && data.room.id) setRoom(data.room.id);
      toast('‘' + name + '’ 작업방을 만들었어요.');
    } else {
      await api('/api/rooms/' + encodeURIComponent(roomDialogState.id), {
        method: 'PATCH',
        body: JSON.stringify({ name, emoji })
      });
      closeRoomDialog();
      await loadState();
      toast('방 이름을 바꿨어요.');
    }
  } catch (err) {
    toast(err.message);
  }
}

async function deleteCurrentRoom() {
  const id = roomDialogState.id;
  if (!id) return;
  const room = roomById(id);
  if (!room) return;
  if (!window.confirm('‘' + room.name + '’ 방을 지울까요?\n이 방의 메시지 ' + (room.count || 0) + '건도 함께 지워져요. (되돌릴 수 없어요)')) return;
  try {
    await api('/api/rooms/' + encodeURIComponent(id), { method: 'DELETE', headers: {} });
    closeRoomDialog();
    if (S.room === id) setRoom('directive', true);
    S.msgs[id] = undefined;
    S.primed[id] = false;
    await loadState();
    await loadMessages(S.room);
    toast('방을 지웠어요.');
  } catch (err) {
    toast(err.message);
  }
}

/* -------------------------------- 설정 -------------------------------- */

function openSettings() {
  renderAgentEditor();
  syncSettingsView();
  const dialog = $('#settingsDialog');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  updateGuideUrl();
}

function closeSettings() {
  const dialog = $('#settingsDialog');
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

function syncSettingsView() {
  if (!S.office) return;
  const nickInput = $('#nicknameInput');
  if (nickInput && document.activeElement !== nickInput) {
    nickInput.value = S.office.userNickname && S.office.userNickname !== '사용자' ? S.office.userNickname : '';
  }
  const toggle = $('#notifyToggle');
  if (toggle) toggle.checked = !!S.notify;
  updateNotifyState();
  renderApiAgents();
}

function renderApiAgents() {
  const wrap = $('#apiAgents');
  if (!wrap || !S.office) return;
  const list = Array.isArray(S.office.autoAgents) ? S.office.autoAgents : [];
  wrap.innerHTML = '';
  if (!list.length) return;
  const title = document.createElement('p');
  title.className = 'api-agents-title';
  title.textContent = '서버가 운영하는 AI 직원 (API 키로 켜고 끔)';
  wrap.appendChild(title);
  for (const auto of list) {
    const row = document.createElement('div');
    row.className = 'api-agent-row';
    const dot = document.createElement('i');
    dot.className = 'dot' + (auto.enabled ? ' on' : '');
    const name = document.createElement('b');
    name.textContent = auto.name;
    const state = document.createElement('span');
    state.className = 'api-agent-state';
    state.textContent = auto.enabled
      ? '연결됨 · ' + auto.model
      : '키 미설정';
    row.append(dot, name, state);
    wrap.appendChild(row);
  }
}

function renderAgentEditor() {
  const wrap = $('#agentEditor');
  if (!wrap) return;
  wrap.innerHTML = '';

  for (const agent of S.agents) {
    const row = document.createElement('div');
    row.className = 'agent-row' + (agent.hidden ? ' hidden-agent' : '');
    row.dataset.id = agent.id;

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.style.background = hexToRgba(agent.color, 0.14);
    avatar.style.color = agent.color;
    avatar.textContent = agent.emoji || '🤖';

    const fields = document.createElement('div');
    fields.className = 'agent-fields';

    const nameLabel = document.createElement('label');
    nameLabel.textContent = '이름';
    const nameInput = document.createElement('input');
    nameInput.value = agent.name;
    nameInput.maxLength = 40;
    nameInput.dataset.field = 'name';
    nameLabel.appendChild(nameInput);

    const roleLabel = document.createElement('label');
    roleLabel.textContent = '역할';
    const roleInput = document.createElement('input');
    roleInput.value = agent.role;
    roleInput.maxLength = 60;
    roleInput.dataset.field = 'role';
    roleLabel.appendChild(roleInput);

    const hbLabel = document.createElement('label');
    hbLabel.textContent = '확인 주기(초)';
    const hbInput = document.createElement('input');
    hbInput.type = 'number';
    hbInput.min = '5';
    hbInput.max = '3600';
    hbInput.value = String(agent.heartbeatSec || 25);
    hbInput.dataset.field = 'heartbeatSec';
    hbLabel.appendChild(hbInput);

    const hint = document.createElement('div');
    hint.className = 'agent-id';
    hint.textContent = 'id: ' + agent.id + ' · '
      + (agent.hidden ? '숨김 (목록에 안 보임)' : (agent.online ? '연결됨' : (agent.lastSeen ? '오프라인' : '아직 연결 안 됨')))
      + (agent.isAuto ? ' · 서버 자동 응답' : '');

    fields.append(nameLabel, roleLabel, hbLabel, hint);

    const actions = document.createElement('div');
    actions.className = 'agent-row-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'mini-btn save';
    saveBtn.textContent = '저장';
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      try {
        await api('/api/agents', {
          method: 'PUT',
          body: JSON.stringify({
            id: agent.id,
            name: nameInput.value.trim(),
            role: roleInput.value.trim(),
            heartbeatSec: Number(hbInput.value) || agent.heartbeatSec
          })
        });
        toast('에이전트 정보를 저장했어요.');
        await loadState();
        renderAgentEditor();
        await loadMessages(S.room);
      } catch (err) {
        toast(err.message);
      } finally {
        saveBtn.disabled = false;
      }
    });
    actions.appendChild(saveBtn);

    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'mini-btn' + (agent.hidden ? '' : ' danger');
    hideBtn.textContent = agent.hidden ? '다시 보이기' : '숨기기';
    hideBtn.title = agent.hidden ? '목록·멘션에 다시 보이게 합니다' : '목록·멘션·@all 에서 뺍니다';
    hideBtn.addEventListener('click', async () => {
      hideBtn.disabled = true;
      try {
        await api('/api/agents', {
          method: 'PUT',
          body: JSON.stringify({ id: agent.id, hidden: !agent.hidden })
        });
        await loadState();
        renderAgentEditor();
        renderAll();
        toast(agent.hidden ? agent.name + '을(를) 다시 보이게 했어요.' : agent.name + '을(를) 숨겼어요. 설정에서 다시 켤 수 있어요.');
      } catch (err) {
        toast(err.message);
      } finally {
        hideBtn.disabled = false;
      }
    });
    actions.appendChild(hideBtn);

    if (S.agents.length > 1 && !agent.isAuto) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn danger';
      delBtn.textContent = '삭제';
      delBtn.addEventListener('click', async () => {
        if (!window.confirm(agent.name + ' 에이전트를 삭제할까요? 대화 기록은 남아 있어요.')) return;
        try {
          await api('/api/agents?id=' + encodeURIComponent(agent.id), { method: 'DELETE', headers: {} });
          toast('에이전트를 삭제했어요.');
          await loadState();
          ensureSelected();
          renderAgentEditor();
          renderAll();
        } catch (err) {
          toast(err.message);
        }
      });
      actions.appendChild(delBtn);
    }

    row.append(avatar, fields, actions);
    wrap.appendChild(row);
  }

  const addBtn = $('#addAgentBtn');
  if (addBtn) addBtn.hidden = S.agents.length >= 8;
}

async function saveNickname() {
  const input = $('#nicknameInput');
  if (!input) return;
  const value = input.value.trim();
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ userNickname: value }) });
    await loadState();
    toast(value ? '이제 AI가 나를 ‘' + value + '’이라고 불러요.' : '호칭을 기본값(사용자)으로 되돌렸어요.');
    input.value = value;
  } catch (err) {
    toast(err.message);
  }
}

/* ------------------------------ 알림 ------------------------------ */

function notifyApi() {
  // window.Notification 이 없는 브라우저(구형·일부 웹뷰)에서도 안전하게 동작합니다.
  if (typeof window === 'undefined') return null;
  const N = window.Notification;
  return typeof N === 'function' ? N : null;
}

function updateNotifyState() {
  const el = $('#notifyState');
  if (!el) return;
  const N = notifyApi();
  if (!N) {
    el.textContent = '이 브라우저는 알림을 지원하지 않아요';
    el.dataset.state = 'unsupported';
    return;
  }
  const perm = N.permission;
  el.textContent = perm === 'granted' ? '권한: 허용됨' : (perm === 'denied' ? '권한: 차단됨 (브라우저 설정에서 허용)' : '권한: 아직 요청 안 함');
  el.dataset.state = perm;
}

async function requestNotifyPermission() {
  const N = notifyApi();
  if (!N) {
    toast('이 브라우저는 알림을 지원하지 않아요.');
    return false;
  }
  try {
    const result = await N.requestPermission();
    updateNotifyState();
    if (result === 'granted') {
      toast('알림을 허용했어요. 이제 답장이 오면 알려드릴게요.');
      return true;
    }
    toast(result === 'denied' ? '알림이 차단되어 있어요. 브라우저 설정에서 허용해 주세요.' : '알림 권한 요청을 취소했어요.');
    return false;
  } catch (_) {
    toast('알림 권한을 요청하지 못했어요.');
    return false;
  }
}

function setNotify(on) {
  S.notify = !!on;
  localStorage.setItem(STORAGE.notify, S.notify ? '1' : '0');
  const toggle = $('#notifyToggle');
  if (toggle) toggle.checked = S.notify;
  updateNotifyState();
}

function collectForNotifications(room, list, first) {
  for (const m of list) {
    if (S.seen.has(m.id)) continue;
    S.seen.add(m.id);
    if (first) continue;
    if (!m.isAgent || m.system) continue;
    notifyMessage(room, m);
  }
}

function notifyMessage(room, m) {
  if (!S.notify) return;
  const N = notifyApi();
  if (!N || N.permission !== 'granted') return;
  const background = document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus());
  if (!background && S.room === room) return;
  try {
    const roomName = (roomById(room) || {}).name || 'AI 오피스';
    const n = new N((m.senderName || 'AI') + ' · ' + roomName, {
      body: String(m.text || '').slice(0, 140) || '새 답장이 도착했어요.',
      tag: 'ai-office-' + m.id,
      silent: false
    });
    n.onclick = () => {
      try { window.focus(); } catch (_) { /* ignore */ }
      setRoom(room);
      n.close();
    };
  } catch (_) { /* 알림 실패는 조용히 넘어갑니다 */ }
}

/* -------------------------------- 백업/복구 -------------------------------- */

async function downloadBackup() {
  try {
    const res = await fetch('/api/backup');
    if (!res.ok) throw new Error('백업을 만들지 못했어요. (' + res.status + ')');
    const blob = await res.blob();
    let name = 'ai-office-backup.json';
    const disposition = res.headers.get('content-disposition') || '';
    const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition) || /filename="([^"]+)"/i.exec(disposition);
    if (match && match[1]) name = decodeURIComponent(match[1]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('백업 파일을 내려받았어요. (' + name + ')');
  } catch (err) {
    toast(err.message);
  }
}

async function restoreFromFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const storeData = data.store || data.data || data;
    const count = Array.isArray(storeData.messages) ? storeData.messages.length : 0;
    const rooms = Array.isArray(storeData.roomList || storeData.rooms) ? (storeData.roomList || storeData.rooms).length : 0;
    if (!window.confirm('지금 대화를 백업 파일 상태로 되돌릴까요?\n\n· 메시지 ' + count + '건\n· 방 ' + rooms + '개\n\n지금 있는 대화는 사라집니다.')) {
      return;
    }
    const result = await api('/api/backup/restore', { method: 'POST', body: JSON.stringify(data) });
    S.msgs = {};
    S.sig = {};
    S.rendered = {};
    S.primed = {};
    S.seen = new Set();
    await loadState();
    if (!roomById(S.room)) setRoom('directive', true);
    await loadMessages(S.room);
    toast('백업을 복구했어요. 메시지 ' + (result.messages || count) + '건을 되살렸어요.');
  } catch (err) {
    toast(err && err.message ? err.message : '백업 파일을 읽지 못했어요.');
  }
}

/* -------------------------------- 기타 -------------------------------- */

function bindAttach(kind) {
  const u = ui(kind);
  if (!u.attach || !u.file) return;
  u.attach.addEventListener('click', () => u.file.click());
  u.file.addEventListener('change', async () => {
    await addFiles(roomOfKind(kind), u.file.files);
    u.file.value = '';
  });
  renderChips(roomOfKind(kind));
}

async function addAgent(form) {
  const fd = new FormData(form);
  const name = String(fd.get('name') || '').trim();
  const role = String(fd.get('role') || '').trim();
  if (!name) {
    toast('이름을 입력해 주세요.');
    return;
  }
  try {
    await api('/api/agents', {
      method: 'POST',
      body: JSON.stringify({
        name,
        role: role || 'AI 에이전트',
        emoji: String(fd.get('emoji') || '').trim() || '🤖',
        heartbeatSec: Number(fd.get('heartbeatSec')) || 25
      })
    });
    form.reset();
    form.hidden = true;
    toast(name + ' 에이전트를 추가했어요.');
    await loadState();
    renderAgentEditor();
    renderAll();
  } catch (err) {
    toast(err.message);
  }
}

function updateGuideUrl() {
  const url = new URL('/agent-guide', window.location.origin);
  if (window.location.search) {
    const key = new URLSearchParams(window.location.search).get('key');
    if (key) url.searchParams.set('key', key);
  }
  const text = url.toString();
  const el = $('#guideUrl');
  if (el) el.textContent = text;
  const open = $('#guideOpen');
  if (open) open.href = text;
  return text;
}

async function copyGuide() {
  const text = updateGuideUrl();
  try {
    await navigator.clipboard.writeText(text);
    toast('연결 주소를 복사했어요.');
    return;
  } catch (_) { /* fallback */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    toast('연결 주소를 복사했어요.');
  } catch (_) {
    toast('주소: ' + text);
  }
}

async function clearRoom(room) {
  const rec = roomById(room);
  const label = rec ? '‘' + rec.name + '’ 대화' : '대화';
  if (!window.confirm(label + '를 모두 지울까요? 되돌릴 수 없어요.')) return;
  try {
    await api('/api/messages?room=' + encodeURIComponent(room), { method: 'DELETE' });
    toast(label + '를 비웠어요.');
    await loadMessages(room);
    await loadState();
  } catch (err) {
    toast(err.message);
  }
}

function renderAll() {
  renderAgentStrips();
  renderMentionBars();
  renderChrome();
  if (S.room === MINUTES_ROOM) {
    renderMinutes();
    return;
  }
  renderBoard(S.room);
  renderMeetingBar(S.room);
  renderMessages(S.room, true);
}

/* ------------------------------ 회의 최대 발언 수 고르기 ------------------------------ */

const turnDialogState = { kind: null };

function openTurnDialog(kind) {
  const u = ui(kind);
  if (!u.maxTurns || u.maxTurns.disabled) return;
  turnDialogState.kind = kind;
  renderTurnOptions(kind);
  const dialog = $('#turnDialog');
  if (!dialog) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function closeTurnDialog() {
  const dialog = $('#turnDialog');
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

function renderTurnOptions(kind) {
  const wrap = $('#turnOptions');
  const u = ui(kind);
  if (!wrap || !u.maxTurns) return;
  const current = snapTurns(u.maxTurns.value);
  wrap.innerHTML = '';
  for (const n of TURN_OPTIONS) {
    const label = document.createElement('label');
    label.className = 'turn-option' + (n === current ? ' on' : '');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'maxTurns';
    input.value = String(n);
    input.checked = n === current;
    const text = document.createElement('span');
    text.textContent = turnLabel(n);
    input.addEventListener('change', () => {
      if (!input.checked) return;
      u.maxTurns.value = String(n);
      u.maxTurns.dataset.touched = '1';
      u.maxTurns.dispatchEvent(new Event('change', { bubbles: true }));
      closeTurnDialog();
    });
    label.append(input, text);
    wrap.appendChild(label);
  }
}

/* ------------------------------ 경량 폴링 ------------------------------ */
/*
 * 예전에는 2초마다 방의 말풍선 300개(약 250KB)를 통째로 받아서, 화면을 켜 두기만 해도
 * Render 무료 대역폭(월 5GB)을 시간당 수백 MB씩 썼습니다.
 * 지금은 3초마다 /api/pulse(200바이트 안팎)로 "바뀌었나"만 확인하고,
 * 메시지·설정·회의록이 실제로 바뀐 때만 본문을 받습니다. (탭이 가려져 있으면 쉼)
 */

const PULSE_MS = 3000;
const PULSE_FAIL_LIMIT = 5;

async function pollPulse() {
  if (document.hidden) return;
  if (S.pulseOff || S.pulseBusy) return;
  S.pulseBusy = true;
  // 회의록 화면에서는 표시 중인 방이 없으니 chat 방 신호로 서버 상태를 봅니다.
  const watchRoom = S.room === MINUTES_ROOM ? 'chat' : (S.room || 'directive');
  try {
    const data = await api('/api/pulse?room=' + encodeURIComponent(watchRoom));
    S.pulseFails = 0;
    const room = data.room || watchRoom;
    const msgRev = String(data.msgRev || '');
    if (msgRev && S.msgRev[room] !== msgRev) {
      S.msgRev[room] = msgRev;
      if (S.room !== MINUTES_ROOM && room === S.room) await loadMessages(room);
    }
    if (data.stateRev && data.stateRev !== S.stateRev) {
      S.stateRev = data.stateRev;
      await loadState();
    }
    if (data.meetingsRev && String(data.meetingsRev) !== S.meetingsRev) {
      S.meetingsRev = String(data.meetingsRev);
      if (S.room === MINUTES_ROOM) await loadMeetings(true);
    }
  } catch (err) {
    S.pulseFails = (S.pulseFails || 0) + 1;
    // 서버가 예전 버전(/api/pulse 없음)이거나 계속 실패하면 예전 폴링으로 돌아갑니다.
    if (S.pulseFails >= PULSE_FAIL_LIMIT) fallBackToLegacyPolling();
  } finally {
    S.pulseBusy = false;
  }
}

function fallBackToLegacyPolling() {
  if (S.pulseOff) return;
  S.pulseOff = true;
  if (S.pulseTimer) clearInterval(S.pulseTimer);
  setInterval(() => {
    if (document.hidden) return;
    loadMessages(S.room);
  }, 2000);
  setInterval(() => {
    if (document.hidden) return;
    loadState();
  }, 5000);
  setInterval(() => {
    if (document.hidden || S.room !== MINUTES_ROOM) return;
    loadMeetings();
  }, 6000);
}

function startPolling() {
  S.pulseTimer = setInterval(pollPulse, PULSE_MS);
}

function init() {
  $('#tab-directive').addEventListener('click', () => setRoom('directive'));
  $('#tab-chat').addEventListener('click', () => setRoom('chat'));
  $('#tab-minutes').addEventListener('click', () => setRoom(MINUTES_ROOM));
  $('#newRoomBtn').addEventListener('click', () => openRoomDialog(null));

  const targetSel = $('#directiveTarget');
  if (targetSel) {
    targetSel.addEventListener('change', (e) => selectAgent(e.currentTarget.value));
  }
  const minutesRefresh = $('#minutesRefresh');
  if (minutesRefresh) minutesRefresh.addEventListener('click', () => loadMeetings(true));
  const turnClose = $('#turnDialogClose');
  if (turnClose) turnClose.addEventListener('click', closeTurnDialog);
  const turnDialog = $('#turnDialog');
  if (turnDialog) {
    turnDialog.addEventListener('click', (e) => {
      if (e.target === turnDialog) closeTurnDialog();
    });
  }

  for (const kind of ['directive', 'chat', 'topic']) {
    const u = ui(kind);
    bindComposer(kind);
    bindAttach(kind);
    if (Mentions) bindMention(kind);
    if (u.form) {
      u.form.addEventListener('submit', (e) => {
        e.preventDefault();
        sendMessage(roomOfKind(kind));
      });
    }
    if (u.meetingToggle) u.meetingToggle.addEventListener('click', () => toggleMeeting(roomOfKind(kind)));
    if (u.turnPick) u.turnPick.addEventListener('click', () => openTurnDialog(kind));
    if (u.meetingFold) {
      u.meetingFold.addEventListener('click', () => {
        const room = roomOfKind(kind);
        setFold(room, !foldOf(room));
        renderMeetingBar(room);
      });
    }
    if (u.agenda) {
      u.agenda.addEventListener('input', (e) => {
        S.agendaDraft[roomOfKind(kind)] = e.currentTarget.value;
      });
    }
    if (u.maxTurns) {
      u.maxTurns.addEventListener('change', (e) => {
        const room = roomOfKind(kind);
        S.turnChoice[room] = snapTurns(e.currentTarget.value);
        e.currentTarget.dataset.touched = '1';
        // 대기 중에도 뱃지(최대 N턴)와 안내 문구가 바로 바뀌도록 다시 그립니다.
        renderMeetingBar(room);
        renderChrome();
      });
    }
    if (u.duration) {
      u.duration.addEventListener('change', (e) => {
        const room = roomOfKind(kind);
        S.durationChoice[room] = snapDuration(e.currentTarget.value);
        e.currentTarget.dataset.touched = '1';
        // 대기 중에도 뱃지(최대 N분)와 안내 문구가 바로 바뀌도록 다시 그립니다.
        renderMeetingBar(room);
        renderChrome();
      });
    }
    if (u.boardToggle) {
      u.boardToggle.addEventListener('click', () => {
        setBoardOpen(!S.boardOpen);
        ui(u.kind).memberSig = '';
        renderBoard(roomOfKind(kind));
      });
    }
    if (u.boardSave) u.boardSave.addEventListener('click', () => saveBoard(roomOfKind(kind)));
    if (u.link) u.link.addEventListener('click', () => copyRoomLink(roomOfKind(kind)));
    if (u.panel) {
      bindPaste(u.panel, kind);
      bindDrop(u.panel, kind);
    }
  }
  bindPasteAnywhere();
  bindDropGuard();

  window.addEventListener('resize', () => {
    for (const kind of ['directive', 'chat', 'topic']) {
      if (mentionStateOf(kind).open) positionMentionPop(kind);
    }
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      for (const kind of ['directive', 'chat', 'topic']) {
        if (mentionStateOf(kind).open) positionMentionPop(kind);
      }
    });
  }

  $('#settingsBtn').addEventListener('click', openSettings);
  $('#settingsClose').addEventListener('click', closeSettings);
  $('#settingsDialog').addEventListener('click', (e) => {
    if (e.target === $('#settingsDialog')) closeSettings();
  });

  $('#nicknameSave').addEventListener('click', saveNickname);
  $('#nicknameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveNickname(); }
  });

  const notifyToggle = $('#notifyToggle');
  notifyToggle.addEventListener('change', async (e) => {
    const on = !!e.currentTarget.checked;
    setNotify(on);
    if (on && notifyApi() && notifyApi().permission !== 'granted') {
      const granted = await requestNotifyPermission();
      if (!granted) setNotify(false);
    }
  });
  $('#notifyPermission').addEventListener('click', requestNotifyPermission);

  $('#backupBtn').addEventListener('click', downloadBackup);
  $('#restoreBtn').addEventListener('click', () => $('#restoreFile').click());
  $('#backupBtn2').addEventListener('click', downloadBackup);
  $('#restoreBtn2').addEventListener('click', () => $('#restoreFile').click());
  $('#restoreFile').addEventListener('change', async (e) => {
    const file = e.currentTarget.files && e.currentTarget.files[0];
    e.currentTarget.value = '';
    await restoreFromFile(file);
  });

  $('#copyGuideBtn').addEventListener('click', copyGuide);
  $('#clearDirectiveBtn').addEventListener('click', () => clearRoom('directive'));
  $('#clearChatBtn').addEventListener('click', () => clearRoom('chat'));

  $('#addAgentBtn').addEventListener('click', () => {
    $('#addAgentForm').hidden = false;
    $('#addAgentForm').querySelector('input[name="name"]').focus();
  });
  $('#addAgentCancel').addEventListener('click', () => {
    $('#addAgentForm').reset();
    $('#addAgentForm').hidden = true;
  });
  $('#addAgentForm').addEventListener('submit', (e) => {
    e.preventDefault();
    addAgent(e.currentTarget);
  });

  $('#roomForm').addEventListener('submit', submitRoomForm);
  $('#roomCancelBtn').addEventListener('click', closeRoomDialog);
  $('#roomDialogClose').addEventListener('click', closeRoomDialog);
  $('#roomDeleteBtn').addEventListener('click', deleteCurrentRoom);
  $('#roomDialog').addEventListener('click', (e) => {
    if (e.target === $('#roomDialog')) closeRoomDialog();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      loadState();
      loadMessages(S.room);
    }
  });

  if (!localStorage.getItem(STORAGE.board)) {
    // 처음에는 한 줄 요약만 보여 주고, 누르면 펼칩니다.
    S.boardOpen = false;
    localStorage.setItem(STORAGE.board, '0');
  }

  // 주소에 ?room=minutes 나 ?room=r_xxxx 가 있으면 그대로 그 화면으로 엽니다.
  const wantedRoom = new URLSearchParams(window.location.search).get('room');
  if (wantedRoom === MINUTES_ROOM) S.room = MINUTES_ROOM;
  setRoom(S.room || 'directive', true);
  loadState().then(() => {
    ensureRoom();
    setRoom(S.room || 'directive', true);
    renderRoomTabs();
    renderChrome();
    renderAgentStrips();
    renderMentionBars();
    if (S.room === MINUTES_ROOM) {
      renderMinutes();
      loadMeetings(true);
      return;
    }
    renderBoard(S.room);
    renderMeetingBar(S.room);
    loadMessages(S.room);
  });
  if (S.room !== MINUTES_ROOM) loadMessages(S.room || 'directive');
  else loadMeetings(true);
  startPolling();
}

document.addEventListener('DOMContentLoaded', init);
