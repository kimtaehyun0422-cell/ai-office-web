/*
 * AI 오피스 — @멘션 도우미 (브라우저 + 서버 공용)
 * ------------------------------------------------------------
 * 화면(하이라이트·자동완성)과 서버(지시 전달)가 같은 규칙으로 멘션을 읽도록
 * 한 파일에 모았습니다. 의존성 없음.
 *
 * 규칙
 *  - `@all` `@전체` `@모두` → 모든 에이전트
 *  - `@이름` 또는 `@id` → 그 에이전트 (이름에 띄어쓰기가 있어도 됨: @메타 뮤즈)
 *  - 앞은 공백·문장부호·시작이어야 하고, 뒤에 영문/숫자가 붙으면 멘션이 아님
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else if (root) {
    root.Mentions = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ALL_KEYS = ['all', '전체', '모두', '다들', 'everyone'];
  const ALL_TOKEN = '@all';

  function lower(value) {
    return String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  }

  // 멘션으로 부를 수 있는 이름들: 이름 + id
  function agentKeys(agent) {
    if (!agent) return [];
    const keys = [];
    const name = String(agent.name || '').trim();
    const id = String(agent.id || '').trim();
    if (name) keys.push(name);
    if (id && lower(id) !== lower(name)) keys.push(id);
    return keys;
  }

  // 긴 이름부터 검사해야 '메타 뮤즈'가 '뮤즈'보다 먼저 잡힙니다.
  function buildIndex(agents) {
    const list = [];
    const seen = new Set();
    for (const agent of Array.isArray(agents) ? agents : []) {
      if (!agent || agent.id === undefined || agent.id === null) continue;
      for (const key of agentKeys(agent)) {
        const l = lower(key);
        if (!l || seen.has('a:' + l)) continue;
        seen.add('a:' + l);
        list.push({ key, lower: l, agentId: String(agent.id), all: false });
      }
    }
    for (const key of ALL_KEYS) {
      const l = lower(key);
      if (seen.has('all:' + l)) continue;
      seen.add('all:' + l);
      list.push({ key, lower: l, agentId: null, all: true });
    }
    list.sort((a, b) => b.lower.length - a.lower.length);
    return list;
  }

  // '@' 앞: 문장 시작이거나 공백·여는 괄호·문장부호. 바로 앞 멘션이 끝난 직후(@뮤즈@엑사원)도 허용.
  function isTokenStart(text, index, lastEnd) {
    if (index <= 0) return true;
    if (typeof lastEnd === 'number' && index === lastEnd) return true;
    const prev = text[index - 1];
    return /[\s\u00a0([{<"'`>·…—–\-,./|:]/.test(prev);
  }

  // '@이름' 뒤: 영문/숫자/밑줄이 붙어 있으면 멘션이 아님. 다음 멘션 시작(@)이나 한글 조사(@뮤즈야)는 허용.
  function isTokenEnd(text, index) {
    if (index >= text.length) return true;
    if (text[index] === '@') return true;
    return !/[A-Za-z0-9_]/.test(text[index]);
  }

  function mergeTokens(tokens) {
    const out = [];
    for (const t of tokens) {
      const last = out[out.length - 1];
      if (last && t.start < last.end) continue; // 겹치면 앞의 것을 우선
      out.push(t);
    }
    return out;
  }

  function scan(text, agents) {
    const src = String(text === undefined || text === null ? '' : text);
    const index = buildIndex(agents);
    const tokens = [];
    let i = 0;
    let lastEnd = -1;
    while (i < src.length) {
      if (src[i] === '@' && isTokenStart(src, i, lastEnd)) {
        let hit = null;
        for (const entry of index) {
          const end = i + 1 + entry.key.length;
          if (end > src.length) continue;
          if (src.slice(i + 1, end).toLowerCase() !== entry.lower) continue;
          if (!isTokenEnd(src, end)) continue;
          hit = entry;
          break;
        }
        if (hit) {
          const end = i + 1 + hit.key.length;
          tokens.push({
            start: i,
            end,
            text: src.slice(i, end),
            key: hit.key,
            agentId: hit.agentId,
            all: hit.all
          });
          lastEnd = end;
          i = end;
          continue;
        }
      }
      i += 1;
    }
    return mergeTokens(tokens);
  }

  // { all: true|false, ids: ['muse'], tokens: [...] }
  function parseMentions(text, agents) {
    const tokens = scan(text, agents);
    const ids = [];
    let all = false;
    for (const t of tokens) {
      if (t.all) { all = true; continue; }
      if (t.agentId && ids.indexOf(t.agentId) < 0) ids.push(t.agentId);
    }
    return { all, ids, tokens };
  }

  // 본문을 글자 조각과 멘션 조각으로 나눕니다. (화면 하이라이트용, 원문 그대로 보존)
  function splitSegments(text, agents) {
    const src = String(text === undefined || text === null ? '' : text);
    const tokens = scan(src, agents);
    const out = [];
    let cursor = 0;
    for (const t of tokens) {
      if (t.start > cursor) out.push({ type: 'text', text: src.slice(cursor, t.start) });
      out.push({ type: 'mention', text: t.text, agentId: t.agentId, all: t.all });
      cursor = t.end;
    }
    if (cursor < src.length) out.push({ type: 'text', text: src.slice(cursor) });
    return out;
  }

  // 커서 앞의 '@xxx' 를 찾습니다. (자동완성용)
  function queryAt(value, caret) {
    const src = String(value === undefined || value === null ? '' : value);
    const pos = typeof caret === 'number' && caret >= 0 ? Math.min(caret, src.length) : src.length;
    const before = src.slice(0, pos);
    const at = before.lastIndexOf('@');
    if (at < 0) return null;
    if (!isTokenStart(before, at)) return null;
    const query = before.slice(at + 1);
    if (/[\s@]/.test(query)) return null;
    if (query.length > 24) return null;
    return { start: at, end: pos, query };
  }

  // 커서 자리의 @xxx 를 멘션 토큰으로 바꿉니다.
  function applyMention(value, start, end, token) {
    const src = String(value === undefined || value === null ? '' : value);
    const s = Math.max(0, Math.min(Number(start) || 0, src.length));
    const e = Math.max(s, Math.min(Number(end) || s, src.length));
    let insert = String(token || '').trim();
    if (!insert) return { value: src, caret: s };
    if (insert[0] !== '@') insert = '@' + insert;
    const after = src.slice(e);
    const needSpace = !!after && !/^\s/.test(after) && !/^[.,!?)\]}>·…]/.test(after);
    const text = insert + (needSpace ? ' ' : '');
    return { value: src.slice(0, s) + text + after, caret: s + text.length };
  }

  return {
    ALL_KEYS,
    ALL_TOKEN,
    agentKeys,
    buildIndex,
    parseMentions,
    splitSegments,
    queryAt,
    applyMention
  };
});
