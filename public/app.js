'use strict';
const $ = (id) => document.getElementById(id);
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e[k] = v;
    else e.setAttribute(k, v);
  }
  kids.flat().forEach((c) => c != null && e.append(c));
  return e;
}
const S = { me: null, users: [], online: [], prefs: null, convs: new Map(), msgs: new Map(), reads: {}, active: null, replyTo: null, editing: null, effect: null, themes: [], effects: [] };
let ws = null, retry = 0, authMode = 'login';

const THEME_COLORS = { default: '#7c5cff,#3a2f86', sunset: '#ff7a45,#e0407a', ocean: '#1fa2ff,#126ad6', forest: '#2ecc71,#178a52', rose: '#ff5c93,#c2306a', midnight: '#4b6cff,#2a2fa8', candy: '#ff6ad5,#8a5cff', mono: '#5a5f6b,#3a3e47' };
const FX = { confetti: ['🎉', '🎊', '✨', '🥳'], hearts: ['❤️', '💖', '💕', '💗'], fire: ['🔥'], snow: ['❄️', '❅'], balloons: ['🎈'] };
const FX_DIR = { confetti: 'fall', snow: 'fall', hearts: 'rise', fire: 'rise', balloons: 'rise' };
const EMOJIS = [...new Intl.Segmenter().segment('😀😁😂🤣😊😍😘😎🤔😮😢😭😡🥳🤯🙄😴🤗👍👎👏🙌🙏💪👀🔥✨🎉💯❤️🧡💛💚💙💜🖤💔😈💀🤡👻🍕🍔🍟🍺☕🎂⚽🎮🎵🚀🌈⭐🌙☀️🌹🐶🐱🦄')].map((s) => s.segment);

// ---------- small helpers ----------
const send = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtDay = (ts) => new Date(ts).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const fmtList = (ts) => (new Date(ts).toDateString() === new Date().toDateString() ? fmtTime(ts) : new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
const fmtDur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
let toastT;
function toast(msg, ms = 3000) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), ms);
}
function avatar(name, group) {
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const a = el('div', { class: 'avatar', text: group ? '👥' : name.slice(0, 1).toUpperCase() });
  a.style.background = `linear-gradient(135deg,hsl(${h} 60% 45%),hsl(${(h + 40) % 360} 60% 30%))`;
  return a;
}
const convName = (c) => (c.type === 'dm' ? c.members.find((m) => m !== S.me) || 'Chat' : c.name);
const isOnline = (n) => S.online.includes(n);

// ---------- modal / popover ----------
function modal(title, ...content) {
  $('mcard').replaceChildren(el('h3', { text: title }), ...content);
  $('modal').classList.remove('hidden');
}
const closeModal = () => $('modal').classList.add('hidden');
$('modal').onclick = (e) => { if (e.target === $('modal')) closeModal(); };
function closePop() { const p = $('pop'); if (p) p.remove(); }
function popover(anchor, nodes) {
  closePop();
  const p = el('div', { class: 'pop', id: 'pop' }, nodes);
  document.body.append(p);
  const r = anchor.getBoundingClientRect();
  let top = r.top - p.offsetHeight - 6; if (top < 8) top = r.bottom + 6;
  p.style.top = top + 'px';
  p.style.left = Math.max(8, Math.min(r.left, innerWidth - p.offsetWidth - 8)) + 'px';
  setTimeout(() => document.addEventListener('click', closePop, { once: true }), 0);
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closePop(); closeModal();
  if (S.replyTo || S.editing) { S.replyTo = null; S.editing = null; $('text').value = ''; setReply(); }
});

// ---------- auth ----------
function setAuthMode(m) {
  authMode = m;
  const reg = m === 'register';
  $('code').classList.toggle('hidden', !reg); $('code').required = reg;
  $('password').autocomplete = reg ? 'new-password' : 'current-password';
  $('authBtn').textContent = reg ? 'Create account' : 'Log in';
  $('authSub').textContent = reg ? 'Enter the invite code your friend gave you.' : 'Invite only. Log in to continue.';
  $('toggle').textContent = reg ? 'Already have an account? Log in' : 'First time? Create an account';
  $('err').textContent = '';
}
$('toggle').onclick = () => setAuthMode(authMode === 'login' ? 'register' : 'login');
$('authForm').onsubmit = async (e) => {
  e.preventDefault(); $('err').textContent = '';
  const r = await fetch('/api/' + authMode, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: $('username').value, password: $('password').value, code: $('code').value }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { $('err').textContent = j.error || 'Something went wrong.'; return; }
  $('password').value = ''; $('code').value = '';
  start();
};
function showAuth() { $('app').classList.add('hidden'); $('auth').classList.remove('hidden'); }
$('logout').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' });
  if (ws) { ws.onclose = null; ws.close(); }
  if (call) endCallLocal();
  Object.assign(S, { convs: new Map(), msgs: new Map(), reads: {}, active: null, replyTo: null, editing: null, effect: null });
  $('chat').classList.add('hidden'); $('empty').classList.remove('hidden'); $('app').classList.remove('show-chat');
  document.title = 'Private Room';
  showAuth();
};

// ---------- connection ----------
function start() {
  $('auth').classList.add('hidden'); $('app').classList.remove('hidden');
  connect();
}
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => { retry = 0; $('status').classList.add('hidden'); };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onclose = async () => {
    if (call) endCallLocal();
    const r = await fetch('/api/me').catch(() => null);
    if (r && r.status === 401) { showAuth(); return; }
    $('status').classList.remove('hidden');
    setTimeout(connect, Math.min(1000 * 2 ** retry++, 10000));
  };
}

function handle(m) {
  switch (m.t) {
    case 'init':
      Object.assign(S, { me: m.me, users: m.users, online: m.online, prefs: m.prefs, themes: m.themes, effects: m.effects });
      S.convs = new Map(m.convs.map((c) => [c.id, c]));
      $('meName').textContent = '@' + S.me;
      renderList();
      if (S.active && S.convs.has(S.active)) openConv(S.active);
      else if (!S.active && innerWidth > 700 && S.convs.has('general')) openConv('general');
      break;
    case 'users': S.users = m.users; break;
    case 'presence': S.online = m.online; renderList(); if (S.active) renderHeader(); break;
    case 'prefs': S.prefs = m.prefs; updateSeen(); break;
    case 'conv':
      S.convs.set(m.conv.id, m.conv); renderList();
      if (m.conv.id === S.active) renderHeader();
      break;
    case 'removed':
      S.convs.delete(m.conv); S.msgs.delete(m.conv);
      if (S.active === m.conv) { S.active = null; $('chat').classList.add('hidden'); $('empty').classList.remove('hidden'); $('app').classList.remove('show-chat'); }
      renderList(); break;
    case 'goto': if (S.convs.has(m.conv)) openConv(m.conv); break;
    case 'history':
      S.msgs.set(m.conv, m.messages); S.reads[m.conv] = m.reads;
      if (m.conv === S.active) renderLog();
      break;
    case 'reads': S.reads[m.conv] = m.reads; if (m.conv === S.active) updateSeen(); break;
    case 'msg': onMsg(m.msg, m.preview); break;
    case 'upd': onUpd(m.msg); break;
    case 'error': toast(m.error); if (call && !call.id) endCallLocal(); break;
    case 'call': onCall(m); break;
  }
}

// ---------- conversation list ----------
function totalUnread() { let n = 0; S.convs.forEach((c) => (n += c.unread || 0)); return n; }
function renderList() {
  const list = [...S.convs.values()].sort((a, b) => (b.pinned - a.pinned) || ((b.last ? b.last.ts : b.created || 0) - (a.last ? a.last.ts : a.created || 0)));
  $('convList').replaceChildren(...list.map((c) => {
    const nm = convName(c);
    const av = avatar(nm, c.type === 'group');
    if (c.type === 'dm' && isOnline(nm)) av.append(el('span', { class: 'dot' }));
    const pv = c.last ? (c.last.user === S.me && c.last.preview ? 'You: ' : c.type === 'group' && c.last.user ? c.last.user + ': ' : '') + c.last.preview : 'No messages yet';
    return el('div', { class: 'conv' + (c.id === S.active ? ' active' : '') + (c.unread ? ' unread' : ''), onclick: () => openConv(c.id) },
      av,
      el('div', { class: 'mid' }, el('div', { class: 'nm', text: nm }), el('div', { class: 'pv', text: pv })),
      el('div', { class: 'rt' }, el('span', { text: c.last ? fmtList(c.last.ts) : '' }), c.unread ? el('span', { class: 'badge', text: String(c.unread) }) : c.pinned ? el('span', { text: '📌' }) : null));
  }));
  const n = totalUnread();
  document.title = (n ? `(${n}) ` : '') + 'Private Room';
}

function openConv(id) {
  const c = S.convs.get(id); if (!c) return;
  S.active = id; S.replyTo = null; S.editing = null; $('text').value = ''; setReply();
  c.unread = 0;
  $('app').classList.add('show-chat');
  $('empty').classList.add('hidden'); $('chat').classList.remove('hidden');
  S.msgs.delete(id); $('log').replaceChildren();
  renderHeader(); renderList();
  send({ t: 'open', conv: id });
  if (innerWidth > 700) $('text').focus();
}
function renderHeader() {
  const c = S.convs.get(S.active); if (!c) return;
  const nm = convName(c);
  $('chat').dataset.theme = c.theme;
  $('chatTitle').textContent = nm;
  $('chatSub').textContent = c.type === 'dm' ? (isOnline(nm) ? '● Active now' : 'Offline') : `${c.members.length} members · ${c.members.filter(isOnline).length} online`;
  $('chatAvatar').replaceWith(Object.assign(avatar(nm, c.type === 'group'), { id: 'chatAvatar' }));
  $('btnVoice').classList.toggle('hidden', c.type !== 'dm');
  $('btnVideo').classList.toggle('hidden', c.type !== 'dm');
  $('btnPin').classList.toggle('on', !!c.pinned);
  $('btnPoll').classList.toggle('hidden', false);
}

// ---------- messages ----------
function renderLog() {
  const log = $('log'); log.replaceChildren();
  let prev = null;
  for (const m of S.msgs.get(S.active) || []) { addNode(m, prev); prev = m; }
  updateSeen();
  log.scrollTop = log.scrollHeight;
}
function addNode(m, prev) {
  const log = $('log');
  if (!prev || new Date(prev.ts).toDateString() !== new Date(m.ts).toDateString()) log.append(el('div', { class: 'day', text: fmtDay(m.ts) }));
  const n = msgNode(m); log.append(n); return n;
}
function onMsg(msg, preview) {
  const c = S.convs.get(msg.conv); if (!c) return;
  c.last = { ts: msg.ts, user: msg.user, preview };
  const arr = S.msgs.get(msg.conv);
  const isActive = msg.conv === S.active;
  const visible = isActive && document.visibilityState === 'visible';
  if (arr) arr.push(msg);
  if (isActive && arr) {
    const log = $('log');
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 140;
    const n = addNode(msg, arr[arr.length - 2]);
    updateSeen();
    if (near || msg.user === S.me) log.scrollTop = log.scrollHeight;
    if (msg.effect) { playEffect(msg.effect); const b = n.querySelector('.bubble'); if (b) b.classList.add('fx-pop'); }
  }
  if (msg.user !== S.me && msg.kind !== 'system') {
    if (visible) send({ t: 'read', conv: msg.conv }); else c.unread = (c.unread || 0) + 1;
  }
  renderList();
}
function onUpd(msg) {
  const arr = S.msgs.get(msg.conv);
  if (arr) { const i = arr.findIndex((x) => x.id === msg.id); if (i >= 0) arr[i] = msg; }
  if (msg.conv === S.active) {
    const row = $('log').querySelector(`[data-id="${msg.id}"]`);
    if (row) row.replaceWith(msgNode(msg));
    updateSeen();
  }
}
document.addEventListener('visibilitychange', () => {
  const c = S.convs.get(S.active);
  if (document.visibilityState === 'visible' && c && c.unread) { c.unread = 0; send({ t: 'read', conv: c.id }); renderList(); }
});

function msgNode(m) {
  if (m.kind === 'system') return el('div', { class: 'sys', 'data-id': m.id, text: m.text });
  if (m.kind === 'call') {
    const c = m.call, bad = c.outcome === 'missed' || c.outcome === 'declined';
    let t = c.video ? '🎥 Video call' : '📞 Voice call';
    if (c.outcome === 'ended') t += ' · ' + fmtDur(c.secs);
    else if (c.outcome === 'missed') t = (m.user === S.me ? 'No answer · ' : 'Missed · ') + t;
    else t = 'Declined · ' + t;
    return el('div', { class: 'call-log' + (bad ? ' missed' : ''), 'data-id': m.id, text: `${t} · ${fmtTime(m.ts)}` });
  }
  const mine = m.user === S.me;
  const conv = S.convs.get(m.conv);
  const row = el('div', { class: 'row ' + (mine ? 'me' : 'them'), 'data-id': m.id });
  if (!mine && conv && conv.type === 'group') row.append(el('div', { class: 'who', text: m.user }));
  if (m.deleted) {
    row.append(el('div', { class: 'bubble gone', text: '🚫 ' + (mine ? 'You unsent a message' : m.user + ' unsent a message') }));
    return row;
  }
  const b = el('div', { class: 'bubble' + (m.kind === 'image' || m.kind === 'video' ? ' media' : '') });
  if (m.reply) {
    const q = el('div', { class: 'quote' }, el('b', { text: m.reply.gone ? '' : m.reply.user }), m.reply.gone ? 'Original message unavailable' : m.reply.preview);
    q.onclick = () => jumpTo(m.reply.id);
    b.append(q);
  }
  const src = m.media ? '/media/' + m.media.id : '';
  if (m.kind === 'image') {
    b.append(el('img', { src, alt: 'photo', loading: 'lazy', onclick: () => modal('Photo', el('div', { id: 'lightbox' }, el('img', { src, alt: 'photo' })))}));
    if (m.text) b.append(el('div', { class: 'cap', text: m.text }));
  } else if (m.kind === 'video') {
    b.append(el('video', { src, controls: '', preload: 'metadata', playsinline: '' }));
    if (m.text) b.append(el('div', { class: 'cap', text: m.text }));
  } else if (m.kind === 'audio') {
    b.append(el('audio', { src, controls: '', preload: 'metadata' }));
  } else if (m.kind === 'poll') {
    b.append(pollNode(m));
  } else b.append(m.text);
  row.append(b);
  if (m.reactions && Object.keys(m.reactions).length) {
    row.append(el('div', { class: 'reacts' }, Object.entries(m.reactions).map(([e, users]) =>
      el('button', { class: 'react' + (users.includes(S.me) ? ' mine' : ''), type: 'button', title: users.join(', '), text: e + (users.length > 1 ? ' ' + users.length : ''), onclick: () => send({ t: 'react', id: m.id, emoji: e }) }))));
  }
  row.append(el('div', { class: 'meta', text: fmtTime(m.ts) + (m.edited ? ' · edited' : '') }));
  const tools = el('div', { class: 'tools' });
  const react = el('button', { type: 'button', title: 'React', text: '😊' });
  react.onclick = (e) => { e.stopPropagation(); reactPop(m, react); };
  tools.append(react, el('button', { type: 'button', title: 'Reply', text: '↩️', onclick: () => startReply(m) }));
  if (mine && m.kind === 'text' && Date.now() - m.ts < 15 * 60 * 1000) tools.append(el('button', { type: 'button', title: 'Edit (within 15 min)', text: '✏️', onclick: () => startEdit(m) }));
  if (mine) tools.append(el('button', { type: 'button', title: 'Unsend', text: '🗑️', onclick: () => { if (confirm('Unsend this message for everyone?')) send({ t: 'unsend', id: m.id }); } }));
  row.append(tools);
  row.onclick = (e) => {
    if (e.target.closest('button,video,audio,img')) return;
    document.querySelectorAll('.row.open').forEach((r) => r !== row && r.classList.remove('open'));
    row.classList.toggle('open');
  };
  return row;
}
function pollNode(m) {
  const total = m.poll.options.reduce((n, o) => n + o.votes.length, 0);
  const voters = new Set(m.poll.options.flatMap((o) => o.votes)).size;
  const box = el('div', { class: 'poll' }, el('h4', { text: m.poll.q }), el('small', { text: (m.poll.multi ? 'Select multiple · ' : '') + `${voters} voter${voters === 1 ? '' : 's'}` }));
  m.poll.options.forEach((o, i) => {
    const bar = el('div', { class: 'bar' }); bar.style.width = (total ? Math.round((o.votes.length / total) * 100) : 0) + '%';
    box.append(el('button', { class: 'opt' + (o.votes.includes(S.me) ? ' mine' : ''), type: 'button', title: o.votes.join(', ') || 'No votes yet', onclick: () => send({ t: 'vote', id: m.id, idx: i }) },
      bar, el('span', { text: (o.votes.includes(S.me) ? '✓ ' : '') + o.t }), el('span', { text: String(o.votes.length) })));
  });
  return box;
}
function jumpTo(id) {
  const row = $('log').querySelector(`[data-id="${id}"]`);
  if (!row) return toast('That message is further back.');
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  row.style.outline = '2px solid var(--accent)'; row.style.borderRadius = '12px';
  setTimeout(() => (row.style.outline = ''), 1200);
}
function updateSeen() {
  document.querySelectorAll('.seen').forEach((n) => n.remove());
  if (!S.active || !S.prefs || !S.prefs.readReceipts) return;
  const arr = S.msgs.get(S.active) || [];
  let last = null;
  for (let i = arr.length - 1; i >= 0; i--) { const m = arr[i]; if (m.user === S.me && !m.deleted && m.kind !== 'system' && m.kind !== 'call') { last = m; break; } }
  if (!last) return;
  const seen = Object.entries(S.reads[S.active] || {}).filter(([, ts]) => ts >= last.ts).map(([n]) => n);
  const row = $('log').querySelector(`[data-id="${last.id}"]`);
  if (!seen.length || !row) return;
  const c = S.convs.get(S.active);
  row.after(el('div', { class: 'seen', text: c.type === 'dm' ? 'Seen' : 'Seen by ' + seen.join(', ') }));
}

// ---------- reactions ----------
function reactPop(m, anchor) {
  const mineE = Object.entries(m.reactions || {}).find(([, u]) => u.includes(S.me));
  const btns = S.prefs.reactions.map((e) => el('button', { type: 'button', text: e, class: mineE && mineE[0] === e ? 'on' : '', onclick: () => send({ t: 'react', id: m.id, emoji: e }) }));
  btns.push(el('button', { type: 'button', text: '＋', title: 'More emojis', onclick: () => emojiPicker('React with…', (e) => send({ t: 'react', id: m.id, emoji: e })) }));
  popover(anchor, btns);
}
function emojiPicker(title, cb) {
  modal(title, el('div', { class: 'emogrid' }, EMOJIS.map((e) => el('button', { type: 'button', text: e, onclick: () => { closeModal(); cb(e); } }))));
}

// ---------- reply / edit ----------
function setReply() {
  const bar = $('replyBar');
  if (S.editing) { bar.classList.remove('hidden'); $('replyTx').textContent = '✏️ Editing message'; }
  else if (S.replyTo) { bar.classList.remove('hidden'); $('replyTx').textContent = `↩️ Replying to ${S.replyTo.user}: ${S.replyTo.text || S.replyTo.kind}`; }
  else bar.classList.add('hidden');
}
function startReply(m) { S.replyTo = m; S.editing = null; setReply(); $('text').focus(); }
function startEdit(m) { S.editing = m; S.replyTo = null; $('text').value = m.text; setReply(); $('text').focus(); }
$('replyX').onclick = () => { S.replyTo = null; S.editing = null; $('text').value = ''; setReply(); };

// ---------- composer ----------
function refreshFx() {
  $('btnFx').classList.toggle('on', !!S.effect);
  $('text').placeholder = S.effect ? `Message with ${S.effect} effect…` : 'Message…';
}
$('composer').onsubmit = (e) => {
  e.preventDefault();
  const v = $('text').value.trim();
  if (!v || !S.active) return;
  if (S.editing) { send({ t: 'edit', id: S.editing.id, text: v }); S.editing = null; }
  else { send({ t: 'send', conv: S.active, kind: 'text', text: v, replyTo: S.replyTo && S.replyTo.id, effect: S.effect }); S.replyTo = null; }
  $('text').value = ''; S.effect = null; refreshFx(); setReply();
};
$('btnFx').onclick = (e) => {
  e.stopPropagation();
  const names = S.effects.map((f) => el('button', { type: 'button', class: 'txt' + (S.effect === f ? ' on' : ''), text: `${FX[f][0]} ${f[0].toUpperCase() + f.slice(1)}`, onclick: () => { S.effect = f; refreshFx(); $('text').focus(); } }));
  names.push(el('button', { type: 'button', class: 'txt', text: '✖ No effect', onclick: () => { S.effect = null; refreshFx(); } }));
  popover($('btnFx'), names);
};
function playEffect(name) {
  const set = FX[name]; if (!set) return;
  const dir = FX_DIR[name];
  for (let i = 0; i < 38; i++) {
    const s = el('span', { class: dir, text: set[Math.floor(Math.random() * set.length)] });
    s.style.left = Math.random() * 100 + '%';
    s.style.animationDuration = 2.4 + Math.random() * 2.6 + 's';
    s.style.animationDelay = Math.random() * 0.9 + 's';
    s.style.fontSize = 18 + Math.random() * 20 + 'px';
    $('fx').append(s);
    setTimeout(() => s.remove(), 6500);
  }
}

// ---------- uploads (photos, videos, voice) ----------
async function upload(conv, blob, mime) {
  const r = await fetch('/api/upload?conv=' + encodeURIComponent(conv), { method: 'POST', headers: { 'Content-Type': mime }, body: blob });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Upload failed');
  return j;
}
$('btnAttach').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = '';
  if (!f || !S.active) return;
  const conv = S.active, caption = $('text').value.trim(), reply = S.replyTo && S.replyTo.id, effect = S.effect;
  toast('Uploading…', 60000);
  try {
    const j = await upload(conv, f, f.type);
    send({ t: 'send', conv, kind: 'media', mediaId: j.id, text: caption, replyTo: reply, effect });
    $('text').value = ''; S.replyTo = null; S.effect = null; refreshFx(); setReply(); toast('Sent ✓', 1200);
  } catch (e) { toast(e.message); }
};

let rec = null;
function recUI(on) {
  ['text', 'btnSend', 'btnAttach', 'btnPoll', 'btnFx'].forEach((id) => $(id).classList.toggle('hidden', on));
  $('recBar').classList.toggle('hidden', !on);
  $('btnMic').textContent = on ? '⏹' : '🎤';
  $('btnMic').title = on ? 'Stop and send' : 'Voice message';
}
$('btnMic').onclick = async () => {
  if (rec) return stopRec(true);
  if (!S.active) return;
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) || !window.MediaRecorder) return toast('Voice messages need HTTPS (or localhost).');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    rec = { mr, stream, chunks: [], t0: Date.now(), conv: S.active, cancel: false };
    rec.timer = setInterval(() => {
      const s = Math.floor((Date.now() - rec.t0) / 1000);
      $('recTime').textContent = fmtDur(s);
      if (s >= 300) stopRec(true);
    }, 250);
    mr.ondataavailable = (e) => e.data.size && rec.chunks.push(e.data);
    mr.onstop = onRecStop;
    mr.start(); recUI(true);
  } catch { toast('Microphone blocked or unavailable.'); }
};
$('recCancel').onclick = () => stopRec(false);
function stopRec(doSend) { if (!rec) return; rec.cancel = !doSend; rec.mr.stop(); }
async function onRecStop() {
  const r = rec; rec = null;
  clearInterval(r.timer); r.stream.getTracks().forEach((t) => t.stop()); recUI(false); $('recTime').textContent = '0:00';
  if (r.cancel || !r.chunks.length) return;
  if (Date.now() - r.t0 < 800) return toast('Too short');
  const type = (r.mr.mimeType || 'audio/webm').split(';')[0];
  try {
    const j = await upload(r.conv, new Blob(r.chunks, { type }), type);
    send({ t: 'send', conv: r.conv, kind: 'media', mediaId: j.id });
  } catch (e) { toast(e.message); }
}

// ---------- polls ----------
$('btnPoll').onclick = () => {
  const q = el('input', { class: 'field', placeholder: 'Ask a question', maxlength: '200' });
  const opts = [1, 2].map((i) => el('input', { class: 'field', placeholder: 'Option ' + i, maxlength: '100' }));
  const box = el('div', {}, opts);
  const multi = el('input', { type: 'checkbox' });
  modal('📊 Create a poll', q, box,
    el('button', { class: 'btn ghost', type: 'button', text: '+ Add option', onclick: () => {
      if (opts.length >= 10) return;
      const i = el('input', { class: 'field', placeholder: 'Option ' + (opts.length + 1), maxlength: '100' });
      opts.push(i); box.append(i); i.focus();
    } }),
    el('label', { class: 'line' }, multi, 'Allow multiple answers'),
    el('div', { class: 'btns' },
      el('button', { class: 'btn ghost', type: 'button', text: 'Cancel', onclick: closeModal }),
      el('button', { class: 'btn', type: 'button', text: 'Send poll', onclick: () => {
        const options = opts.map((o) => o.value.trim()).filter(Boolean);
        if (!q.value.trim() || options.length < 2) return toast('Add a question and at least 2 options.');
        send({ t: 'send', conv: S.active, kind: 'poll', poll: { q: q.value.trim(), options, multi: multi.checked } });
        closeModal();
      } })));
  q.focus();
};

// ---------- header buttons & modals ----------
$('back').onclick = () => $('app').classList.remove('show-chat');
$('btnPin').onclick = () => { const c = S.convs.get(S.active); send({ t: 'pin', conv: c.id, on: !c.pinned }); };
$('btnTheme').onclick = () => {
  const c = S.convs.get(S.active);
  modal('🎨 Chat theme', el('div', { class: 'sw' }, S.themes.map((t) => {
    const b = el('button', { type: 'button', class: t === c.theme ? 'on' : '', text: t, onclick: () => { send({ t: 'theme', conv: c.id, theme: t }); closeModal(); } });
    b.style.background = `linear-gradient(135deg,${THEME_COLORS[t]})`;
    return b;
  })), el('p', { style: 'color:var(--mute);font-size:13px', text: 'Everyone in this chat sees the theme.' }));
};
$('btnInfo').onclick = () => {
  const c = S.convs.get(S.active);
  const people = c.members.map((n) => {
    const a = avatar(n); if (isOnline(n)) a.append(el('span', { class: 'dot' }));
    return el('div', { class: 'person' }, a, el('div', {}, n + (n === S.me ? ' (you)' : ''), el('div', { style: 'font-size:12px;color:var(--mute)', text: isOnline(n) ? 'Online' : 'Offline' })));
  });
  const leave = c.type === 'group' && c.id !== 'general'
    ? el('button', { class: 'btn danger', type: 'button', text: 'Leave group', onclick: () => { if (confirm('Leave this group?')) { send({ t: 'leave', conv: c.id }); closeModal(); } } }) : null;
  modal(c.type === 'dm' ? convName(c) : c.name, ...people, el('div', { class: 'btns' }, leave, el('button', { class: 'btn ghost', type: 'button', text: 'Close', onclick: closeModal })));
};
$('btnNewChat').onclick = () => {
  const others = S.users.filter((u) => u !== S.me);
  modal('New chat', ...(others.length ? others.map((n) => {
    const a = avatar(n); if (isOnline(n)) a.append(el('span', { class: 'dot' }));
    return el('div', { class: 'person', onclick: () => { send({ t: 'opendm', user: n }); closeModal(); } }, a, n);
  }) : [el('p', { text: 'Nobody else has joined yet. Share the invite code!' })]));
};
$('btnNewGroup').onclick = () => {
  const name = el('input', { class: 'field', placeholder: 'Group name', maxlength: '40' });
  const checks = S.users.filter((u) => u !== S.me).map((n) => ({ n, box: el('input', { type: 'checkbox' }) }));
  modal('New group', name, ...checks.map((c) => el('label', { class: 'line' }, c.box, c.n)),
    el('div', { class: 'btns' },
      el('button', { class: 'btn ghost', type: 'button', text: 'Cancel', onclick: closeModal }),
      el('button', { class: 'btn', type: 'button', text: 'Create', onclick: () => {
        send({ t: 'newgroup', name: name.value, members: checks.filter((c) => c.box.checked).map((c) => c.n) });
        closeModal();
      } })));
  name.focus();
};
$('btnSettings').onclick = () => {
  const rr = el('input', { type: 'checkbox' }); rr.checked = S.prefs.readReceipts;
  rr.onchange = () => send({ t: 'prefs', readReceipts: rr.checked });
  const quick = new Set(S.prefs.reactions);
  const grid = el('div', { class: 'emogrid' });
  const draw = () => grid.replaceChildren(...EMOJIS.map((e) => el('button', { type: 'button', class: quick.has(e) ? 'on' : '', text: e, onclick: () => {
    if (quick.has(e)) { if (quick.size > 1) quick.delete(e); } else if (quick.size < 8) quick.add(e); else toast('Pick up to 8.');
    send({ t: 'prefs', reactions: [...quick] }); draw();
  } })));
  draw();
  modal('Settings',
    el('label', { class: 'line' }, rr, el('div', {}, 'Read receipts', el('div', { style: 'font-size:12px;color:var(--mute)', text: "When off, you won't see who read your messages and they won't see when you read theirs." }))),
    el('h4', { text: 'Your quick reactions (up to 8)' }), grid,
    el('div', { class: 'btns' }, el('button', { class: 'btn ghost', type: 'button', text: 'Done', onclick: closeModal })));
};

// ---------- calls (1:1 WebRTC) ----------
const RTC = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
let call = null, ringInfo = null, ringTimer = null, audioCtx = null, callTick = null;

async function getMedia(video) {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { toast('Calls need HTTPS (or localhost).'); return null; }
  try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { facingMode: 'user' } : false }); }
  catch { toast('Camera or microphone blocked or unavailable.'); return null; }
}
async function startCall(video) {
  const c = S.convs.get(S.active);
  if (!c || c.type !== 'dm' || call || ringInfo) return;
  const stream = await getMedia(video); if (!stream) return;
  call = { stream, video, peer: convName(c), ice: [], role: 'caller' };
  showCall('Calling…');
  send({ t: 'call', op: 'invite', conv: c.id, video });
}
$('btnVoice').onclick = () => startCall(false);
$('btnVideo').onclick = () => startCall(true);

function showCall(state) {
  $('call').classList.remove('hidden');
  $('callName').textContent = call.peer;
  $('callAvatar').replaceWith(Object.assign(avatar(call.peer), { id: 'callAvatar' }));
  $('callInfo').classList.remove('hidden');
  $('localVid').classList.toggle('hidden', !call.video);
  $('localVid').srcObject = call.stream;
  $('callCam').classList.toggle('hidden', !call.video);
  $('callMute').classList.remove('off'); $('callCam').classList.remove('off');
  $('callState').textContent = state;
}
function makePC() {
  const pc = new RTCPeerConnection(RTC); call.pc = pc;
  call.stream.getTracks().forEach((t) => pc.addTrack(t, call.stream));
  pc.onicecandidate = (e) => e.candidate && send({ t: 'call', op: 'ice', callId: call.id, data: e.candidate });
  pc.ontrack = (e) => { $('remoteVid').srcObject = e.streams[0]; $('remoteVid').play().catch(() => {}); };
  pc.onconnectionstatechange = () => {
    if (!call) return;
    if (pc.connectionState === 'connected') {
      call.t0 = Date.now();
      if (call.video) $('callInfo').classList.add('hidden');
      clearInterval(callTick);
      callTick = setInterval(() => { if (call && call.t0) $('callState').textContent = fmtDur(Math.floor((Date.now() - call.t0) / 1000)); }, 500);
    } else if (pc.connectionState === 'failed') hangup();
  };
}
async function flushIce() {
  const q = call.ice; call.ice = [];
  for (const c of q) await call.pc.addIceCandidate(c).catch(() => {});
}
async function onCall(m) {
  switch (m.op) {
    case 'created':
      if (call) call.id = m.callId; else send({ t: 'call', op: 'end', callId: m.callId });
      break;
    case 'ring':
      if (call || ringInfo) { send({ t: 'call', op: 'reject', callId: m.callId }); break; }
      ringInfo = { id: m.callId, from: m.from, video: m.video };
      $('ringName').textContent = m.from; $('ringKind').textContent = m.video ? 'Incoming video call' : 'Incoming voice call';
      $('ring').classList.remove('hidden'); startRing();
      break;
    case 'handled': if (ringInfo && ringInfo.id === m.callId) hideRing(); break;
    case 'accept':
      if (!call || call.id !== m.callId) break;
      makePC();
      await call.pc.setLocalDescription(await call.pc.createOffer());
      send({ t: 'call', op: 'sdp', callId: call.id, data: call.pc.localDescription });
      $('callState').textContent = 'Connecting…';
      break;
    case 'sdp':
      if (!call || call.id !== m.callId || !call.pc) break;
      await call.pc.setRemoteDescription(m.data);
      await flushIce();
      if (m.data.type === 'offer') {
        await call.pc.setLocalDescription(await call.pc.createAnswer());
        send({ t: 'call', op: 'sdp', callId: call.id, data: call.pc.localDescription });
      }
      break;
    case 'ice':
      if (!call || call.id !== m.callId) break;
      if (call.pc && call.pc.remoteDescription) await call.pc.addIceCandidate(m.data).catch(() => {});
      else call.ice.push(m.data);
      break;
    case 'end':
      if (ringInfo && ringInfo.id === m.callId) hideRing();
      if (call && call.id === m.callId) {
        if (call.role === 'caller' && m.outcome === 'declined') toast(`${call.peer} declined`);
        else if (call.role === 'caller' && m.outcome === 'missed') toast('No answer');
        endCallLocal();
      }
      break;
  }
}
async function acceptRing() {
  const r = ringInfo; if (!r) return;
  const stream = await getMedia(r.video);
  if (!stream) { send({ t: 'call', op: 'reject', callId: r.id }); hideRing(); return; }
  hideRing();
  call = { id: r.id, stream, video: r.video, peer: r.from, ice: [], role: 'callee' };
  showCall('Connecting…');
  makePC();
  send({ t: 'call', op: 'accept', callId: r.id });
}
function hideRing() { ringInfo = null; $('ring').classList.add('hidden'); clearInterval(ringTimer); ringTimer = null; }
$('ringYes').onclick = acceptRing;
$('ringNo').onclick = () => { if (ringInfo) send({ t: 'call', op: 'reject', callId: ringInfo.id }); hideRing(); };
function startRing() {
  try {
    audioCtx = audioCtx || new AudioContext();
    const beep = () => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 440; g.gain.value = 0.08; o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + 0.4);
    };
    beep(); ringTimer = setInterval(beep, 1500);
  } catch {}
}
function hangup() {
  if (!call) return;
  if (call.id) send({ t: 'call', op: 'end', callId: call.id });
  endCallLocal();
}
function endCallLocal() {
  if (!call) return;
  clearInterval(callTick);
  call.stream.getTracks().forEach((t) => t.stop());
  if (call.pc) call.pc.close();
  $('remoteVid').srcObject = null; $('localVid').srcObject = null;
  $('call').classList.add('hidden');
  call = null;
}
$('callEnd').onclick = hangup;
$('callMute').onclick = () => {
  if (!call) return;
  const t = call.stream.getAudioTracks()[0]; if (!t) return;
  t.enabled = !t.enabled; $('callMute').classList.toggle('off', !t.enabled);
};
$('callCam').onclick = () => {
  if (!call) return;
  const t = call.stream.getVideoTracks()[0]; if (!t) return;
  t.enabled = !t.enabled; $('callCam').classList.toggle('off', !t.enabled);
};

// ---------- boot ----------
setAuthMode('login');
fetch('/api/me').then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) start(); else $('auth').classList.remove('hidden'); });
