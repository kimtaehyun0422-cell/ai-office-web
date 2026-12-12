'use strict';

/* AI 오피스 프론트엔드 — 바닐라 JS, 빌드 없음 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const Mentions = window.Mentions || null;

const STORAGE = { tab: 'aiOffice.tab', agent: 'aiOffice.agent' };

const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_FILES = 10;

const S = {
  tab: localStorage.getItem(STORAGE.tab) === 'chat' ? 'chat' : 'directive',
  selected: localStorage.getItem(STORAGE.agent) || null,
  agents: [],
  meeting: null,
  office: null,
  msgs: { directive: [], chat: [] },
  sig: { directive: '', chat: '' },
  rendered: { directive: false, chat: false },
  sending: false,
  keyWarned: false,
  turnChoice: null,
  agentSig: '',
  mentionSig: '',
  pending: { directive: [], chat: [] }
};

/* ------------------------------- utilities ------------------------------- */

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

/* ------------------------------ 첨부 도우미 ------------------------------ */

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

/* 캡처 이미지 이름 정리 (붙여넣기용) */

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

// 이름이 없거나 image.png 처럼 캡처마다 겹치기 쉬운 이름인지 확인합니다.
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

async function addFiles(room, fileList, options) {
  const opts = options || {};
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const taken = new Set((S.pending[room] || []).map((item) => item.name));
  for (const file of files) {
    if (S.pending[room].length >= MAX_FILES) {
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
      S.pending[room].push({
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
  if (updates[room]) updates[room]();
}

/* --------------------- 붙여넣기 · 끌어다 놓기 첨부 --------------------- */

// clipboardData / DataTransfer 에서 파일만 꺼냅니다. (글자는 그대로 두기 위해)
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

// 입력창(방 영역)에 이미지를 붙여넣으면(Ctrl+V / Cmd+V) 첨부 대기열에 넣습니다.
// 일반 글자 붙여넣기는 preventDefault 하지 않아 그대로 동작합니다.
function bindPaste(panelEl, room) {
  if (!panelEl) return;
  panelEl.addEventListener('paste', (event) => {
    const files = filesFromDataTransfer(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    addFiles(room, files, { renameCaptures: true });
  });
}

// 입력창이 아니라 채팅 기록을 눌러 둔 상태에서 Ctrl+V 해도 보고 있는 방으로 붙습니다.
function bindPasteAnywhere() {
  document.addEventListener('paste', (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('.panel')) return; // 방 안: bindPaste 가 이미 처리
    if (target.closest('dialog, input, textarea, [contenteditable="true"]')) return; // 설정 창 등
    const files = filesFromDataTransfer(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    addFiles(S.tab === 'chat' ? 'chat' : 'directive', files, { renameCaptures: true });
  });
}

const dropPanels = [];

function clearDropHighlight() {
  for (const entry of dropPanels) {
    entry.depth = 0;
    entry.el.classList.remove('dragging');
  }
}

// 방 영역에 파일을 끌어다 놓아도 같은 첨부 대기열에 들어갑니다.
function bindDrop(panelEl, room) {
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
      // 방 안의 다른 요소로 옮겨간 것뿐이라 하이라이트를 유지합니다.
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
    addFiles(room, files);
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
  const wrap = room === 'directive' ? $('#directiveChips') : $('#chatChips');
  if (!wrap) return;
  const list = S.pending[room] || [];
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
      S.pending[room] = S.pending[room].filter((x) => x.id !== item.id);
      renderChips(room);
      if (updates[room]) updates[room]();
    });
    chip.appendChild(remove);

    wrap.appendChild(chip);
  }
}

// 보낼 때 차례로 업로드하고 attachments 배열을 만듭니다. 이미 올라간 항목은 건너뜁니다.
async function uploadPending(room) {
  const uploaded = [];
  for (const item of S.pending[room].slice()) {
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

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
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
  pill.classList.toggle('ok', !!ok);
  pill.classList.toggle('bad', ok === false);
  const label = $('span', pill);
  const value = text || (ok ? '연결됨' : '연결 끊김');
  if (label) label.textContent = value;
  pill.title = '서버 ' + value;
  pill.setAttribute('aria-label', '서버 ' + value);
}

/* -------------------------------- state -------------------------------- */

function currentAgent() {
  return S.agents.find((a) => a.id === S.selected) || S.agents[0] || null;
}

function ensureSelected() {
  if (!S.agents.length) return;
  if (!S.selected || !S.agents.some((a) => a.id === S.selected)) {
    S.selected = S.agents[0].id;
    localStorage.setItem(STORAGE.agent, S.selected);
  }
}

async function loadState() {
  try {
    const data = await api('/api/state');
    S.agents = data.agents || [];
    S.meeting = data.meeting || null;
    S.office = data.office || null;
    ensureSelected();
    setServerPill(true, data.office && data.office.demo ? '데모 모드' : '서버 연결됨');
    renderAgentStrips();
    renderMentionBars();
    renderChrome();
    renderMeetingBar();
  } catch (err) {
    setServerPill(false, '서버 끊김');
  }
}

async function loadMessages(room) {
  try {
    const data = await api('/api/messages?room=' + room + '&limit=300');
    S.msgs[room] = data.messages || [];
    if (data.meeting) S.meeting = data.meeting;
    renderMessages(room);
    renderMeetingBar();
    setServerPill(true, S.office && S.office.demo ? '데모 모드' : '서버 연결됨');
  } catch (err) {
    setServerPill(false, '서버 끊김');
  }
}

/* ------------------------------- rendering ------------------------------- */

function renderChrome() {
  const agent = currentAgent();
  const agentName = agent ? agent.name : '에이전트';
  const sec = agent ? agent.heartbeatSec : 25;

  const sub = $('#directiveSub');
  sub.textContent = '지시를 보내면 ' + agentName + josa(agentName, '이', '가') + ' ' + sec + '초 안에 확인해요.';

  const seen = $('#directiveSeen');
  if (agent && agent.lastSeenTime) {
    seen.innerHTML = '';
    const dot = document.createElement('i');
    seen.appendChild(dot);
    seen.appendChild(document.createTextNode('마지막 확인 ' + agent.lastSeenTime));
    seen.classList.toggle('live', !!agent.online);
  } else {
    seen.innerHTML = '';
    seen.appendChild(document.createElement('i'));
    seen.appendChild(document.createTextNode('마지막 확인 --:--:--'));
    seen.classList.remove('live');
  }

  const input = $('#directiveInput');
  input.placeholder = agentName + '에게 지시할 내용을 입력하세요';

  const meeting = S.meeting || { maxTurns: 4, durationMinutes: 10, orderNames: [] };
  const names = (meeting.orderNames && meeting.orderNames.length ? meeting.orderNames : S.agents.map((a) => a.name));
  let meetingHint = '여러 에이전트가 번갈아 회의를 하려면 ‘에이전트 채팅방’ 탭을 열어 보세요.';
  if (names.length === 2) {
    meetingHint = names[0] + josa(names[0], '과', '와') + ' ' + names[1] + josa(names[1], '이', '가') + ' '
      + meeting.maxTurns + '턴 번갈아 회의 후 자동 종료 (약 ' + meeting.durationMinutes + '분 소요)';
  } else if (names.length > 2) {
    meetingHint = names.length + '명이 ' + meeting.maxTurns + '턴 번갈아 회의 후 자동 종료 (약 '
      + meeting.durationMinutes + '분 소요)';
  }
  $('#hintDirective').textContent = agentName + josa(agentName, '이', '가') + ' ' + sec + '초마다 새 지시를 확인하고 답변해요.';
  $('#hintMeeting').textContent = meetingHint;

  $('#chatSeen').innerHTML = '';
  $('#chatSeen').appendChild(document.createElement('i'));
  $('#chatSeen').appendChild(document.createTextNode('참석 ' + S.agents.length + '명'));
  $('#chatSeen').classList.toggle('live', S.agents.some((a) => a.online));

  if (updates.directive) updates.directive();
  if (updates.chat) updates.chat();
}

function renderAgentStrips() {
  const sig = S.agents.map((a) => [a.id, a.name, a.role, a.subtitle, a.emoji, a.color, a.online, a.lastSeen].join('~')).join('|')
    + '#' + S.selected;
  if (sig === S.agentSig) return;
  S.agentSig = sig;
  renderAgentStrip($('#directiveAgents'), true);
  renderAgentStrip($('#chatAgents'), false);
}

function renderAgentStrip(container, selectable) {
  if (!container) return;
  container.innerHTML = '';
  for (const agent of S.agents) {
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
    const dot = document.createElement('i');
    state.appendChild(dot);
    state.appendChild(document.createTextNode(agent.online ? '연결됨' : (agent.lastSeen ? '오프라인' : '대기 중')));

    card.append(avatar, meta, state);
    container.appendChild(card);
  }
}

function selectAgent(id) {
  if (!S.agents.some((a) => a.id === id)) return;
  S.selected = id;
  localStorage.setItem(STORAGE.agent, id);
  renderAgentStrip($('#directiveAgents'), true);
  renderChrome();
  renderMessages('directive', true);
  const el = $('#directiveChat');
  el.scrollTop = el.scrollHeight;
}

function renderMessages(room, force) {
  const container = room === 'directive' ? $('#directiveChat') : $('#chatChat');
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
      } else {
        who.textContent = '진행자';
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

    if (isUser) {
      line.append(stamp, bubble);
    } else {
      line.append(bubble, stamp);
    }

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

/* ----------------------------- 말풍선 하나 지우기 ----------------------------- */

// 말풍선 옆의 작은 ✕ 버튼. 한 번 누르면 '삭제?' 로 바뀌고, 한 번 더 누르면 지웁니다.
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
  icon.textContent = room === 'directive' ? '🗂' : '💬';
  const title = document.createElement('b');
  title.textContent = room === 'directive' ? '아직 지시가 없어요' : '아직 회의가 없어요';
  const desc = document.createElement('span');
  desc.textContent = room === 'directive'
    ? '아래에 지시를 입력하면 담당 에이전트가 확인하고 답변해요.'
    : '회의를 시작하면 에이전트들이 순서대로 발언해요.';
  wrap.append(icon, title, desc);
  return wrap;
}

function renderMeetingBar() {
  const meeting = S.meeting || {};
  const bar = $('#meetingBar');
  const state = $('#meetingState');
  const progress = $('#meetingProgress');
  const next = $('#meetingNext');
  const toggle = $('#meetingToggle');
  const select = $('#maxTurns');

  const active = !!meeting.active;
  bar.classList.toggle('live', active);
  state.textContent = active ? '회의 진행 중' : '회의 대기 중';
  progress.textContent = active
    ? (meeting.turnCount || 0) + ' / ' + (meeting.maxTurns || 0) + '턴'
    : '최대 ' + (meeting.maxTurns || 4) + '턴';

  if (active) {
    next.innerHTML = '';
    next.appendChild(document.createTextNode('다음 발언: '));
    const b = document.createElement('b');
    b.textContent = meeting.nextAgentName || '대기 중';
    next.appendChild(b);
    next.appendChild(document.createTextNode(' · ' + (meeting.durationMinutes || 10) + '분 후 자동 종료'));
  } else if (meeting.endedAt) {
    next.textContent = '최근 회의가 종료되었어요. 다시 시작할 수 있어요.';
  } else {
    next.textContent = '회의를 시작하면 에이전트들이 순서대로 발언해요.';
  }

  toggle.textContent = active ? '회의 종료' : '회의 시작';
  toggle.classList.toggle('stop', active);
  select.disabled = active;
  if (!active && S.turnChoice) select.value = String(S.turnChoice);
  else if (!active && meeting.maxTurns && !select.dataset.touched) select.value = String(meeting.maxTurns);

  if (S.office && S.office.demo) {
    $('#chatHint').textContent = '데모 모드로 실행 중이에요. 에이전트가 자동으로 답장하고 발언해요.';
  } else {
    $('#chatHint').textContent = '회의는 최대 ' + (meeting.maxTurns || 4) + '턴, '
      + (meeting.durationMinutes || 10) + '분이 지나면 자동으로 끝나요.';
  }
  $('#chatTurnHint').textContent = active && meeting.nextAgentName
    ? '지금은 ' + meeting.nextAgentName + josa(meeting.nextAgentName, '이', '가') + ' 발언할 차례예요.'
    : '에이전트는 자기 차례에만 발언해요. 진행자로 한마디 남길 수도 있어요.';
}

/* -------------------------------- @멘션 -------------------------------- */

const mentionState = {
  directive: { open: false, items: [], active: 0, start: 0, end: 0 },
  chat: { open: false, items: [], active: 0, start: 0, end: 0 }
};

function mentionInput(room) {
  return room === 'directive' ? $('#directiveInput') : $('#chatInput');
}

function mentionPop(room) {
  return room === 'directive' ? $('#directiveMentionPop') : $('#chatMentionPop');
}

// @ 뒤에 넣을 수 있는 후보: @all + 등록된 에이전트
function mentionItems() {
  const items = [{
    key: 'all', all: true, token: '@all', label: '@all', name: '전체',
    sub: '모든 에이전트 부르기', emoji: '👥', color: '#7c5cf0'
  }];
  for (const agent of S.agents) {
    items.push({
      key: agent.id, all: false, token: '@' + agent.name, label: '@' + agent.name,
      name: agent.name, sub: agent.role || 'AI 에이전트',
      emoji: agent.emoji || '🤖', color: agent.color || '#7c5cf0'
    });
  }
  return items;
}

function renderMentionBars() {
  const sig = S.agents.map((a) => [a.id, a.name, a.emoji, a.color, a.role].join('~')).join('|');
  if (sig === S.mentionSig) return;
  S.mentionSig = sig;
  for (const room of ['directive', 'chat']) {
    const bar = room === 'directive' ? $('#directiveMentions') : $('#chatMentions');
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
      btn.append(emoji, label);
      btn.addEventListener('mousedown', (e) => e.preventDefault()); // 입력창 포커스 유지
      btn.addEventListener('click', () => insertMentionAtCaret(room, item));
      bar.appendChild(btn);
    }
  }
}

function insertMentionAtCaret(room, item) {
  const inputEl = mentionInput(room);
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
  replaceWithMention(room, item, from, to);
}

function replaceWithMention(room, item, from, to) {
  const inputEl = mentionInput(room);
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
  closeMentionPop(room);
  if (updates[room]) updates[room]();
}

function closeMentionPop(room) {
  const st = mentionState[room];
  if (st) { st.open = false; st.items = []; st.active = 0; }
  const pop = mentionPop(room);
  if (pop) { pop.hidden = true; pop.innerHTML = ''; }
}

function positionMentionPop(room) {
  const pop = mentionPop(room);
  const inputEl = mentionInput(room);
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

function renderMentionPop(room) {
  const st = mentionState[room];
  const pop = mentionPop(room);
  if (!st || !pop) return;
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
    row.addEventListener('click', () => replaceWithMention(room, item, st.start, st.end));
    pop.appendChild(row);
  });
  const foot = document.createElement('div');
  foot.className = 'mention-foot';
  foot.textContent = '↑↓ 이동 · Enter 넣기 · Esc 닫기';
  pop.appendChild(foot);
  pop.hidden = false;
  positionMentionPop(room);
}

function updateMentionPop(room) {
  if (!Mentions) return;
  const inputEl = mentionInput(room);
  if (!inputEl) return;
  const q = Mentions.queryAt(inputEl.value, inputEl.selectionStart);
  if (!q) { closeMentionPop(room); return; }
  const needle = String(q.query || '').toLowerCase();
  const items = mentionItems().filter((item) => {
    if (!needle) return true;
    return item.name.toLowerCase().indexOf(needle) >= 0
      || String(item.key || '').toLowerCase().indexOf(needle) >= 0
      || (item.all && 'all 전체 모두 everyone'.indexOf(needle) >= 0);
  });
  if (!items.length) { closeMentionPop(room); return; }
  const st = mentionState[room];
  const sig = items.map((x) => x.key).join('|');
  const same = st.open && st.sig === sig;
  st.items = items;
  st.sig = sig;
  st.start = q.start;
  st.end = q.end;
  st.open = true;
  if (!same) st.active = 0;
  if (st.active >= items.length) st.active = 0;
  renderMentionPop(room);
}

// 입력창 키보드: 자동완성이 열려 있으면 먼저 그것을 다룹니다.
function handleMentionKey(room, e) {
  if (e.isComposing || e.keyCode === 229) return false;
  const st = mentionState[room];
  if (!st || !st.open || !st.items.length) return false;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    st.active = (st.active + 1) % st.items.length;
    renderMentionPop(room);
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    st.active = (st.active - 1 + st.items.length) % st.items.length;
    renderMentionPop(room);
    return true;
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    const item = st.items[st.active] || st.items[0];
    replaceWithMention(room, item, st.start, st.end);
    return true;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    closeMentionPop(room);
    return true;
  }
  return false;
}

function bindMention(room) {
  const inputEl = mentionInput(room);
  if (!inputEl) return;
  inputEl.addEventListener('input', (e) => {
    if (e && e.isComposing) return;
    updateMentionPop(room);
  });
  inputEl.addEventListener('click', () => updateMentionPop(room));
  inputEl.addEventListener('keyup', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) >= 0) updateMentionPop(room);
  });
  inputEl.addEventListener('blur', () => setTimeout(() => closeMentionPop(room), 150));
}

// 말풍선 안의 @멘션을 눈에 띄게 표시합니다. (원문 글자는 그대로)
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

function bindComposer(inputEl, sendEl, counterEl, room) {
  const update = () => {
    const len = Array.from(inputEl.value).length;
    counterEl.textContent = String(len);
    const counter = counterEl.closest('.counter');
    counter.classList.toggle('near', len > 3600 && len <= 4000);
    counter.classList.toggle('over', len > 4000);
    const hasPending = (S.pending[room] || []).length > 0;
    sendEl.disabled = S.sending || (inputEl.value.trim().length === 0 && !hasPending) || len > 4000;
    const attachBtn = room === 'directive' ? $('#directiveAttach') : $('#chatAttach');
    if (attachBtn) attachBtn.disabled = S.sending;
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 150) + 'px';
  };

  inputEl.addEventListener('input', update);
  inputEl.addEventListener('keydown', (e) => {
    if (handleMentionKey(room, e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      inputEl.closest('form').requestSubmit();
    }
  });
  update();
  return update;
}

const updates = {};

async function sendMessage(room) {
  if (S.sending) return;
  const form = room === 'directive' ? $('#directiveForm') : $('#chatForm');
  const inputEl = room === 'directive' ? $('#directiveInput') : $('#chatInput');
  const sendEl = room === 'directive' ? $('#directiveSend') : $('#chatSend');
  const text = inputEl.value.trim();
  const pending = S.pending[room] || [];
  if (!text && !pending.length) return;

  const agent = currentAgent();
  if (room === 'directive' && !agent) {
    toast('지시할 에이전트가 없어요. 에이전트 설정에서 추가해 주세요.');
    return;
  }

  S.sending = true;
  sendEl.disabled = true;
  form.classList.add('sending');

  // @이름 으로 한 명만 부른 지시라면, 보낸 뒤 그 에이전트의 방으로 보여 줍니다.
  let routedTo = null;
  if (room === 'directive' && Mentions) {
    const mentioned = Mentions.parseMentions(text, S.agents);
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
    if (room === 'directive') payload.target = agent.id;

    await api('/api/messages', { method: 'POST', body: JSON.stringify(payload) });
    inputEl.value = '';
    S.pending[room] = [];
    renderChips(room);
    if (updates[room]) updates[room]();
    inputEl.focus();
    await loadMessages(room);
    await loadState();
    if (routedTo && routedTo !== S.selected && S.agents.some((a) => a.id === routedTo)) {
      selectAgent(routedTo);
    }
    const chat = room === 'directive' ? $('#directiveChat') : $('#chatChat');
    chat.scrollTop = chat.scrollHeight;
    if (room === 'directive') {
      const mentionInfo = Mentions ? Mentions.parseMentions(text, S.agents) : null;
      const names = mentionInfo
        ? S.agents.filter((a) => mentionInfo.all || mentionInfo.ids.indexOf(a.id) >= 0).map((a) => a.name)
        : [];
      if (names.length > 1) {
        toast(names.join(', ') + '에게 보냈어요. 각자 카드를 눌러 답장을 볼 수 있어요.');
      } else if (names.length === 1) {
        toast(names[0] + josa(names[0], '이', '가') + (attachments.length ? ' 새 사진·파일과 지시를 확인하면 답장해요.' : ' 새 지시를 확인하면 답장해요.'));
      } else {
        toast(agent.name + josa(agent.name, '이', '가') + (attachments.length ? ' 새 사진·파일과 지시를 확인하면 답장해요.' : ' 새 지시를 확인하면 답장해요.'));
      }
    }
  } catch (err) {
    toast(err.message);
  } finally {
    S.sending = false;
    sendEl.textContent = '전송';
    form.classList.remove('sending');
    if (updates[room]) updates[room]();
  }
}

async function toggleMeeting() {
  const meeting = S.meeting || {};
  const toggle = $('#meetingToggle');
  toggle.disabled = true;
  try {
    if (meeting.active) {
      await api('/api/meeting', { method: 'POST', body: JSON.stringify({ action: 'stop' }) });
      toast('회의를 종료했어요.');
    } else {
      const maxTurns = Number($('#maxTurns').value) || 4;
      S.turnChoice = maxTurns;
      $('#maxTurns').dataset.touched = '1';
      await api('/api/meeting', {
        method: 'POST',
        body: JSON.stringify({ action: 'start', maxTurns, order: S.agents.map((a) => a.id) })
      });
      toast('회의를 시작했어요. 에이전트들이 순서대로 발언해요.');
    }
    await loadMessages('chat');
    await loadState();
  } catch (err) {
    toast(err.message);
  } finally {
    toggle.disabled = false;
  }
}

/* -------------------------------- settings -------------------------------- */

function bindAttach(room) {
  const btn = room === 'directive' ? $('#directiveAttach') : $('#chatAttach');
  const input = room === 'directive' ? $('#directiveFile') : $('#chatFile');
  if (!btn || !input) return;
  btn.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const files = input.files;
    await addFiles(room, files);
    input.value = '';
  });
  renderChips(room);
}

function openSettings() {
  renderAgentEditor();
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

function renderAgentEditor() {
  const wrap = $('#agentEditor');
  wrap.innerHTML = '';

  for (const agent of S.agents) {
    const row = document.createElement('div');
    row.className = 'agent-row';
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
    hbInput.value = String(agent.heartbeatSec);
    hbInput.dataset.field = 'heartbeatSec';
    hbLabel.appendChild(hbInput);

    const hint = document.createElement('div');
    hint.className = 'agent-id';
    hint.textContent = 'id: ' + agent.id + ' · '
      + (agent.online ? '연결됨' : (agent.lastSeen ? '오프라인' : '아직 연결 안 됨'))
      + (agent.lastSeenTime ? ' · 마지막 확인 ' + agent.lastSeenTime : '');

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
            heartbeatSec: Number(hbInput.value)
          })
        });
        toast('에이전트 정보를 저장했어요.');
        await loadState();
        renderAgentEditor();
        await loadMessages('directive');
      } catch (err) {
        toast(err.message);
      } finally {
        saveBtn.disabled = false;
      }
    });
    actions.appendChild(saveBtn);

    if (S.agents.length > 1) {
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

  $('#addAgentBtn').hidden = S.agents.length >= 5;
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
  $('#guideUrl').textContent = text;
  $('#guideOpen').href = text;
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
    const range = document.createRange();
    range.selectNodeContents($('#guideUrl'));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    toast('주소를 선택했어요. Ctrl+C 로 복사해 주세요.');
  }
}

async function clearRoom(room) {
  const label = room === 'directive' ? '비서실 대화' : '회의방 대화';
  if (!window.confirm(label + '를 모두 지울까요? 되돌릴 수 없어요.')) return;
  try {
    await api('/api/messages?room=' + room, { method: 'DELETE' });
    toast(label + '를 비웠어요.');
    await loadMessages(room);
  } catch (err) {
    toast(err.message);
  }
}

/* --------------------------------- tabs --------------------------------- */

function setTab(tab, silent) {
  S.tab = tab === 'chat' ? 'chat' : 'directive';
  localStorage.setItem(STORAGE.tab, S.tab);

  $$('.tab').forEach((btn) => {
    const on = btn.dataset.tab === S.tab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('#panel-directive').hidden = S.tab !== 'directive';
  $('#panel-chat').hidden = S.tab !== 'chat';
  closeMentionPop('directive');
  closeMentionPop('chat');

  const container = S.tab === 'directive' ? $('#directiveChat') : $('#chatChat');
  if (container) container.scrollTop = container.scrollHeight;

  if (!silent) {
    loadMessages(S.tab);
    loadState();
  }
  if (S.tab === 'chat') renderMeetingBar();
}

/* --------------------------------- init --------------------------------- */

function renderAll() {
  renderAgentStrips();
  renderMentionBars();
  renderChrome();
  renderMeetingBar();
  renderMessages('directive', true);
  renderMessages('chat', true);
}

function startPolling() {
  setInterval(() => {
    if (document.hidden) return;
    loadMessages(S.tab);
  }, 2000);
  setInterval(() => {
    if (document.hidden) return;
    loadState();
  }, 5000);
}

function init() {
  $('#tab-directive').addEventListener('click', () => setTab('directive'));
  $('#tab-chat').addEventListener('click', () => setTab('chat'));

  updates.directive = bindComposer($('#directiveInput'), $('#directiveSend'), $('#directiveCount'), 'directive');
  updates.chat = bindComposer($('#chatInput'), $('#chatSend'), $('#chatCount'), 'chat');

  $('#directiveForm').addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage('directive');
  });
  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage('chat');
  });

  bindAttach('directive');
  bindAttach('chat');

  if (Mentions) {
    bindMention('directive');
    bindMention('chat');
    const repos = () => {
      for (const room of ['directive', 'chat']) {
        if (mentionState[room].open) positionMentionPop(room);
      }
    };
    window.addEventListener('resize', repos);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', repos);
  }

  bindPaste($('#panel-directive'), 'directive');
  bindPaste($('#panel-chat'), 'chat');
  bindPasteAnywhere();
  bindDrop($('#panel-directive'), 'directive');
  bindDrop($('#panel-chat'), 'chat');
  bindDropGuard();

  $('#meetingToggle').addEventListener('click', toggleMeeting);
  $('#maxTurns').addEventListener('change', (e) => {
    S.turnChoice = Number(e.currentTarget.value) || 4;
    e.currentTarget.dataset.touched = '1';
  });

  $('#settingsBtn').addEventListener('click', openSettings);
  $('#settingsClose').addEventListener('click', closeSettings);
  $('#settingsDialog').addEventListener('click', (e) => {
    if (e.target === $('#settingsDialog')) closeSettings();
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

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      loadState();
      loadMessages(S.tab);
    }
  });

  setTab(S.tab, true);
  loadState().then(() => {
    renderAgentStrips();
    renderChrome();
    loadMessages('directive');
    loadMessages('chat');
  });
  startPolling();
}

document.addEventListener('DOMContentLoaded', init);
