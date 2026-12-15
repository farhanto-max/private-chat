// Private invite-only chat. Run: node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC = path.join(__dirname, 'public');
const MEDIA_DIR = path.join(DATA, 'media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

// ---------- persistent state ----------
const file = (n) => path.join(DATA, n);
const readJSON = (n, d) => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')); } catch { return d; } };
const state = {
  users: readJSON('users.json', {}),      // lowercase name -> { name, salt, hash, prefs }
  convs: readJSON('convs.json', {}),      // id -> { id, type, name, members, theme, created, creator }
  messages: readJSON('messages.json', {}),// convId -> [msg]
  reads: readJSON('reads.json', {}),      // convId -> { user: lastReadTs }
  media: readJSON('media.json', {}),      // mediaId -> { owner, conv, mime, type, ext, used }
};
const { users, convs, messages, reads, media } = state;
const timers = {};
function writeNow(key) {
  const f = file(key + '.json');
  fs.writeFileSync(f + '.tmp', JSON.stringify(state[key]));
  fs.renameSync(f + '.tmp', f);
}
function save(key) { clearTimeout(timers[key]); timers[key] = setTimeout(() => writeNow(key), 300); }
function flushAll() { Object.keys(state).forEach(writeNow); }
process.on('SIGINT', () => { flushAll(); process.exit(0); });
process.on('SIGTERM', () => { flushAll(); process.exit(0); });

// secret used to sign login cookies
let SECRET = process.env.CHAT_SECRET;
if (!SECRET) {
  if (!fs.existsSync(file('secret.key'))) fs.writeFileSync(file('secret.key'), crypto.randomBytes(32).toString('hex'));
  SECRET = fs.readFileSync(file('secret.key'), 'utf8').trim();
}
// invite code friends need to create an account
let INVITE = process.env.CHAT_CODE;
if (!INVITE) {
  if (!fs.existsSync(file('invite.txt'))) fs.writeFileSync(file('invite.txt'), crypto.randomBytes(5).toString('hex'));
  INVITE = fs.readFileSync(file('invite.txt'), 'utf8').trim();
}
const MAX_USERS = Number(process.env.MAX_USERS || 20);

// ---------- constants ----------
const DEFAULT_REACTIONS = ['❤️', '😂', '😮', '😢', '👍', '🔥'];
const defaultPrefs = () => ({ readReceipts: true, reactions: [...DEFAULT_REACTIONS], pinned: [] });
const THEMES = ['default', 'sunset', 'ocean', 'forest', 'rose', 'midnight', 'candy', 'mono'];
const EFFECTS = ['confetti', 'hearts', 'fire', 'snow', 'balloons'];
const EDIT_WINDOW = 15 * 60 * 1000;
const MAX_PER_CONV = 3000;
const MIME = {
  'image/jpeg': ['image', 'jpg'], 'image/png': ['image', 'png'], 'image/gif': ['image', 'gif'], 'image/webp': ['image', 'webp'],
  'video/mp4': ['video', 'mp4'], 'video/webm': ['video', 'webm'], 'video/quicktime': ['video', 'mov'],
  'audio/webm': ['audio', 'webm'], 'audio/ogg': ['audio', 'ogg'], 'audio/mp4': ['audio', 'm4a'], 'audio/mpeg': ['audio', 'mp3'], 'audio/wav': ['audio', 'wav'],
};
const LIMITS = { image: 15e6, video: 60e6, audio: 10e6 };

// ---------- load / migrate ----------
for (const u of Object.values(users)) u.prefs = { ...defaultPrefs(), ...(u.prefs || {}) };
if (!convs.general) convs.general = { id: 'general', type: 'group', name: 'General', members: [], theme: 'default', created: Date.now(), creator: null };
const byId = new Map();
for (const [cid, arr] of Object.entries(messages)) arr.forEach((m) => byId.set(m.id, m));

// ---------- helpers ----------
const lower = (s) => String(s).toLowerCase();
const userObj = (n) => users[lower(n)];
const allNames = () => Object.values(users).map((u) => u.name);
const membersOf = (c) => (c.id === 'general' ? allNames() : c.members);
const isMember = (c, u) => !!c && membersOf(c).includes(u);
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('hex');
function makeToken(name) {
  const body = Buffer.from(JSON.stringify({ n: name, e: Date.now() + 30 * 24 * 3600 * 1000 })).toString('base64url');
  return `${body}.${sign(body)}`;
}
function readToken(tok) {
  if (!tok || !tok.includes('.')) return null;
  const [body, sig] = tok.split('.');
  if (!safeEq(sig, sign(body))) return null;
  try {
    const { n, e } = JSON.parse(Buffer.from(body, 'base64url').toString());
    const u = users[lower(n)];
    return e < Date.now() || !u ? null : u.name;
  } catch { return null; }
}
const cookies = (req) =>
  Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
const userFrom = (req) => readToken(cookies(req).chat_session);

const fails = new Map();
const ipOf = (req) => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const blocked = (ip) => { const f = fails.get(ip); return f && f.count >= 8 && Date.now() - f.first < 600000; };
function fail(ip) {
  const f = fails.get(ip);
  if (!f || Date.now() - f.first > 600000) fails.set(ip, { count: 1, first: Date.now() });
  else f.count++;
}

const SEC_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(self)',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; img-src 'self' blob: data:; media-src 'self' blob:; frame-ancestors 'none'",
};
const send = (res, code, body, type = 'application/json', extra = {}) => {
  res.writeHead(code, { 'Content-Type': type, ...SEC_HEADERS, ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 10000) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { reject(new Error('bad json')); } });
  });
const cookieHeader = (req, val, maxAge) =>
  `chat_session=${val}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;

// ---------- sockets & fan-out ----------
const socks = new Map(); // user -> Set<ws>
const wsSend = (ws, obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));
const sendTo = (name, obj, except) => (socks.get(name) || []).forEach((w) => w !== except && wsSend(w, obj));
const toMembers = (c, obj) => membersOf(c).forEach((n) => sendTo(n, obj));
const onlineList = () => [...socks.entries()].filter(([, s]) => s.size).map(([n]) => n).sort();
const broadcastAll = (obj) => allNames().forEach((n) => sendTo(n, obj));

// ---------- model helpers ----------
function previewOf(m) {
  if (m.deleted) return 'Message unsent';
  switch (m.kind) {
    case 'image': return '📷 Photo';
    case 'video': return '🎥 Video';
    case 'audio': return '🎤 Voice message';
    case 'poll': return '📊 ' + m.poll.q.slice(0, 60);
    case 'call': return m.call.video ? '🎥 Video call' : '📞 Voice call';
    default: return (m.text || '').slice(0, 80);
  }
}
function view(m) {
  if (m.deleted) return { id: m.id, conv: m.conv, user: m.user, ts: m.ts, kind: m.kind, deleted: true };
  const v = { ...m };
  if (m.replyTo) {
    const o = byId.get(m.replyTo);
    v.reply = !o || o.deleted ? { id: m.replyTo, gone: true } : { id: o.id, user: o.user, preview: previewOf(o) };
  }
  return v;
}
function summary(c, user) {
  const arr = messages[c.id] || [];
  const last = arr[arr.length - 1];
  const r = (reads[c.id] || {})[user] || 0;
  let unread = 0;
  for (let i = arr.length - 1; i >= 0 && arr[i].ts > r; i--) {
    if (arr[i].user !== user && arr[i].kind !== 'system' && !arr[i].deleted) unread++;
  }
  return {
    id: c.id, type: c.type, name: c.name, members: membersOf(c), theme: c.theme, creator: c.creator,
    last: last ? { ts: last.ts, user: last.user, preview: last.kind === 'system' ? last.text : previewOf(last) } : null,
    unread, pinned: userObj(user).prefs.pinned.includes(c.id),
  };
}
const pushConv = (c) => membersOf(c).forEach((n) => sendTo(n, { t: 'conv', conv: summary(c, n) }));
function readsFor(cid, viewer) {
  if (!userObj(viewer).prefs.readReceipts) return {};
  const out = {};
  for (const [n, ts] of Object.entries(reads[cid] || {})) {
    if (n !== viewer && userObj(n) && userObj(n).prefs.readReceipts) out[n] = ts;
  }
  return out;
}
function pushReads(c) { membersOf(c).forEach((n) => sendTo(n, { t: 'reads', conv: c.id, reads: readsFor(c.id, n) })); }

function addMessage(c, msg) {
  msg.id = crypto.randomUUID(); msg.conv = c.id; msg.ts = Date.now();
  const arr = (messages[c.id] ||= []);
  arr.push(msg); byId.set(msg.id, msg);
  if (arr.length > MAX_PER_CONV) byId.delete(arr.shift().id);
  save('messages');
  toMembers(c, { t: 'msg', msg: view(msg), preview: msg.kind === 'system' ? msg.text : previewOf(msg) });
  return msg;
}
const sysMsg = (c, text, user) => addMessage(c, { kind: 'system', user: user || '', text });

const dmId = (a, b) => 'dm:' + [lower(a), lower(b)].sort().join(':');
const cleanText = (s, max) => String(s ?? '').replace(/\u0000/g, '').trim().slice(0, max);
const emojiOk = (e) => {
  if (typeof e !== 'string' || !e || e.length > 24) return false;
  const seg = [...new Intl.Segmenter().segment(e)];
  return seg.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(e);
};
function delMedia(m) {
  if (!m.media) return;
  const meta = media[m.media.id];
  if (meta) { fs.unlink(path.join(MEDIA_DIR, m.media.id + '.' + meta.ext), () => {}); delete media[m.media.id]; save('media'); }
}

// ---------- websocket actions ----------
const actions = {
  open(ws, m) {
    const c = convs[m.conv]; if (!isMember(c, ws.user)) return;
    const arr = messages[c.id] || [];
    wsSend(ws, { t: 'history', conv: c.id, messages: arr.slice(-150).map(view), reads: readsFor(c.id, ws.user) });
    actions.read(ws, m);
  },
  read(ws, m) {
    const c = convs[m.conv]; if (!isMember(c, ws.user)) return;
    (reads[c.id] ||= {})[ws.user] = Date.now(); save('reads');
    sendTo(ws.user, { t: 'conv', conv: summary(c, ws.user) });
    pushReads(c);
  },
  send(ws, m) {
    const c = convs[m.conv]; if (!isMember(c, ws.user)) return;
    const now = Date.now();
    ws.stamps = (ws.stamps || []).filter((t) => now - t < 10000);
    if (ws.stamps.length >= 12) return;
    ws.stamps.push(now);
    const msg = { kind: 'text', user: ws.user };
    if (m.kind === 'media') {
      const meta = media[m.mediaId];
      if (!meta || meta.owner !== ws.user || meta.conv !== c.id || meta.used) return;
      meta.used = true; save('media');
      msg.kind = meta.type; msg.media = { id: m.mediaId, mime: meta.mime };
      msg.text = cleanText(m.text, 500);
    } else if (m.kind === 'poll') {
      const q = cleanText(m.poll && m.poll.q, 200);
      const opts = Array.isArray(m.poll && m.poll.options) ? m.poll.options.map((o) => cleanText(o, 100)).filter(Boolean).slice(0, 10) : [];
      if (!q || opts.length < 2) return;
      msg.kind = 'poll'; msg.poll = { q, multi: !!m.poll.multi, options: opts.map((t) => ({ t, votes: [] })) };
    } else {
      msg.text = cleanText(m.text, 2000);
      if (!msg.text) return;
    }
    if (m.replyTo) { const o = byId.get(m.replyTo); if (o && o.conv === c.id && !o.deleted) msg.replyTo = o.id; }
    if (EFFECTS.includes(m.effect)) msg.effect = m.effect;
    addMessage(c, msg);
    actions.read(ws, { conv: c.id });
  },
  edit(ws, m) {
    const msg = byId.get(m.id); const c = msg && convs[msg.conv];
    if (!msg || msg.user !== ws.user || msg.deleted || msg.kind !== 'text' || !isMember(c, ws.user)) return;
    if (Date.now() - msg.ts > EDIT_WINDOW) return wsSend(ws, { t: 'error', error: 'You can only edit a message within 15 minutes.' });
    const text = cleanText(m.text, 2000); if (!text) return;
    msg.text = text; msg.edited = Date.now(); save('messages');
    toMembers(c, { t: 'upd', msg: view(msg) });
  },
  unsend(ws, m) {
    const msg = byId.get(m.id); const c = msg && convs[msg.conv];
    if (!msg || msg.user !== ws.user || msg.deleted || msg.kind === 'system' || msg.kind === 'call' || !isMember(c, ws.user)) return;
    delMedia(msg);
    for (const k of ['text', 'media', 'poll', 'reactions', 'replyTo', 'effect', 'edited']) delete msg[k];
    msg.deleted = true; save('messages');
    toMembers(c, { t: 'upd', msg: view(msg) });
    pushConv(c);
  },
  react(ws, m) {
    const msg = byId.get(m.id); const c = msg && convs[msg.conv];
    if (!msg || msg.deleted || msg.kind === 'system' || !isMember(c, ws.user)) return;
    if (m.emoji && !emojiOk(m.emoji)) return;
    const r = (msg.reactions ||= {});
    let had = null;
    for (const [e, list] of Object.entries(r)) {
      if (list.includes(ws.user)) had = e;
      r[e] = list.filter((u) => u !== ws.user);
      if (!r[e].length) delete r[e];
    }
    if (m.emoji && m.emoji !== had) (r[m.emoji] ||= []).push(ws.user);
    save('messages');
    toMembers(c, { t: 'upd', msg: view(msg) });
  },
  vote(ws, m) {
    const msg = byId.get(m.id); const c = msg && convs[msg.conv];
    if (!msg || msg.deleted || msg.kind !== 'poll' || !isMember(c, ws.user)) return;
    const i = Number(m.idx); const opt = msg.poll.options[i]; if (!opt) return;
    const had = opt.votes.includes(ws.user);
    if (!msg.poll.multi) msg.poll.options.forEach((o) => (o.votes = o.votes.filter((u) => u !== ws.user)));
    else opt.votes = opt.votes.filter((u) => u !== ws.user);
    if (!had) opt.votes.push(ws.user);
    save('messages');
    toMembers(c, { t: 'upd', msg: view(msg) });
  },
  pin(ws, m) {
    const c = convs[m.conv]; if (!isMember(c, ws.user)) return;
    const p = userObj(ws.user).prefs;
    p.pinned = p.pinned.filter((x) => x !== c.id);
    if (m.on) p.pinned.push(c.id);
    save('users');
    sendTo(ws.user, { t: 'conv', conv: summary(c, ws.user) });
  },
  prefs(ws, m) {
    const p = userObj(ws.user).prefs;
    if (typeof m.readReceipts === 'boolean') p.readReceipts = m.readReceipts;
    if (Array.isArray(m.reactions)) {
      const list = [...new Set(m.reactions.filter(emojiOk))].slice(0, 8);
      if (list.length) p.reactions = list;
    }
    save('users');
    sendTo(ws.user, { t: 'prefs', prefs: p });
    Object.values(convs).forEach((c) => isMember(c, ws.user) && pushReads(c));
  },
  theme(ws, m) {
    const c = convs[m.conv]; if (!isMember(c, ws.user) || !THEMES.includes(m.theme)) return;
    c.theme = m.theme; save('convs');
    sysMsg(c, `${ws.user} changed the theme to ${m.theme}`);
    pushConv(c);
  },
  newgroup(ws, m) {
    const name = cleanText(m.name, 40);
    const members = [...new Set((Array.isArray(m.members) ? m.members : []).map((n) => userObj(String(n))).filter(Boolean).map((u) => u.name))]
      .filter((n) => n !== ws.user).slice(0, 15);
    if (!name || !members.length) return wsSend(ws, { t: 'error', error: 'Give the group a name and pick at least one person.' });
    const c = { id: 'g_' + crypto.randomBytes(6).toString('hex'), type: 'group', name, members: [ws.user, ...members], theme: 'default', created: Date.now(), creator: ws.user };
    convs[c.id] = c; save('convs');
    const sm = sysMsg(c, `${ws.user} created the group "${name}"`);
    for (const n of c.members) (reads[c.id] ||= {})[n] = sm.ts + 1;
    save('reads'); pushConv(c);
    sendTo(ws.user, { t: 'goto', conv: c.id });
  },
  opendm(ws, m) {
    const other = userObj(String(m.user || ''));
    if (!other || other.name === ws.user) return;
    const id = dmId(ws.user, other.name);
    if (!convs[id]) {
      convs[id] = { id, type: 'dm', name: '', members: [ws.user, other.name], theme: 'default', created: Date.now(), creator: ws.user };
      save('convs');
    }
    pushConv(convs[id]);
    sendTo(ws.user, { t: 'goto', conv: id });
  },
  leave(ws, m) {
    const c = convs[m.conv];
    if (!c || c.type !== 'group' || c.id === 'general' || !isMember(c, ws.user)) return;
    sysMsg(c, `${ws.user} left the group`);
    c.members = c.members.filter((n) => n !== ws.user);
    const p = userObj(ws.user).prefs; p.pinned = p.pinned.filter((x) => x !== c.id); save('users');
    sendTo(ws.user, { t: 'removed', conv: c.id });
    if (!c.members.length) {
      (messages[c.id] || []).forEach((x) => { delMedia(x); byId.delete(x.id); });
      delete messages[c.id]; delete convs[c.id]; delete reads[c.id]; save('messages'); save('reads');
    } else pushConv(c);
    save('convs');
  },
};

// ---------- calls (1:1, WebRTC signalling) ----------
const calls = new Map();
function endCall(id, outcome) {
  const k = calls.get(id); if (!k) return;
  calls.delete(id); clearTimeout(k.timer);
  const secs = k.answered ? Math.round((Date.now() - k.answered) / 1000) : 0;
  addMessage(convs[k.conv], { kind: 'call', user: k.a, call: { video: k.video, outcome, secs } });
  [k.a, k.b].forEach((n) => sendTo(n, { t: 'call', op: 'end', callId: id, outcome }));
}
actions.call = (ws, m) => {
  const me = ws.user;
  if (m.op === 'invite') {
    const c = convs[m.conv];
    if (!c || c.type !== 'dm' || !isMember(c, me)) return;
    const peer = c.members.find((x) => x !== me);
    if ([...calls.values()].some((k) => [k.a, k.b].includes(me) || [k.a, k.b].includes(peer))) return wsSend(ws, { t: 'error', error: 'One of you is already in a call.' });
    if (!(socks.get(peer) || new Set()).size) return wsSend(ws, { t: 'error', error: `${peer} is offline.` });
    const id = crypto.randomUUID();
    const k = { id, conv: c.id, a: me, b: peer, video: !!m.video, answered: 0 };
    k.timer = setTimeout(() => !k.answered && endCall(id, 'missed'), 45000);
    calls.set(id, k);
    sendTo(me, { t: 'call', op: 'created', callId: id, peer, video: k.video });
    sendTo(peer, { t: 'call', op: 'ring', callId: id, from: me, video: k.video });
    return;
  }
  const k = calls.get(m.callId);
  if (!k || (k.a !== me && k.b !== me)) return;
  const other = k.a === me ? k.b : k.a;
  if (m.op === 'accept' && me === k.b && !k.answered) {
    k.answered = Date.now();
    sendTo(other, { t: 'call', op: 'accept', callId: k.id });
    sendTo(me, { t: 'call', op: 'handled', callId: k.id }, ws);
  } else if (m.op === 'reject' && me === k.b && !k.answered) endCall(k.id, 'declined');
  else if (m.op === 'end') endCall(k.id, k.answered ? 'ended' : me === k.a ? 'missed' : 'declined');
  else if ((m.op === 'sdp' || m.op === 'ice') && k.answered) sendTo(other, { t: 'call', op: m.op, callId: k.id, data: m.data });
};

// ---------- http ----------
const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
const STATIC_TYPE = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function handleUpload(req, res, url, me) {
  const c = convs[url.searchParams.get('conv')];
  if (!isMember(c, me)) return send(res, 403, { error: 'Not allowed' });
  const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const info = MIME[mime];
  if (!info) return send(res, 415, { error: 'That file type is not supported.' });
  const limit = LIMITS[info[0]];
  const len = Number(req.headers['content-length'] || 0);
  if (!len) return send(res, 411, { error: 'Length required' });
  if (len > limit) return send(res, 413, { error: `File too large (max ${limit / 1e6} MB).` });
  const id = crypto.randomBytes(16).toString('hex');
  const fp = path.join(MEDIA_DIR, id + '.' + info[1]);
  const out = fs.createWriteStream(fp);
  req.pipe(out);
  out.on('finish', () => {
    media[id] = { owner: me, conv: c.id, mime, type: info[0], ext: info[1], used: false, ts: Date.now() };
    save('media');
    send(res, 200, { id, type: info[0] });
  });
  const bail = () => { out.destroy(); fs.unlink(fp, () => {}); };
  out.on('error', () => { bail(); send(res, 500, { error: 'Upload failed' }); });
  req.on('aborted', bail);
}

function serveMedia(req, res, id, me) {
  const meta = media[id];
  if (!meta || !isMember(convs[meta.conv], me) || (!meta.used && meta.owner !== me)) return send(res, 404, 'Not found', 'text/plain');
  const fp = path.join(MEDIA_DIR, id + '.' + meta.ext);
  fs.stat(fp, (err, st) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    const h = { ...SEC_HEADERS, 'Content-Type': meta.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400', 'Content-Security-Policy': "default-src 'none'; sandbox" };
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (r && (r[1] || r[2])) {
      let start = r[1] ? Number(r[1]) : st.size - Number(r[2]);
      let end = r[1] && r[2] ? Number(r[2]) : st.size - 1;
      start = Math.max(0, start); end = Math.min(end, st.size - 1);
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...h, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(fp, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...h, 'Content-Length': st.size });
    fs.createReadStream(fp).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'POST' && url.pathname === '/api/upload') {
      const me = userFrom(req);
      return me ? handleUpload(req, res, url, me) : send(res, 401, { error: 'Not logged in' });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const ip = ipOf(req);
      if (url.pathname === '/api/logout') return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': cookieHeader(req, '', 0) });
      if (blocked(ip)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
      const b = await readBody(req);
      const name = String(b.username || '').trim();
      const pw = String(b.password || '');
      if (url.pathname === '/api/register') {
        if (!safeEq(String(b.code || '').trim(), INVITE)) { fail(ip); return send(res, 403, { error: 'Wrong invite code.' }); }
        if (!/^[A-Za-z0-9_]{2,20}$/.test(name)) return send(res, 400, { error: 'Username: 2-20 letters, numbers or _.' });
        if (pw.length < 6) return send(res, 400, { error: 'Password must be at least 6 characters.' });
        if (users[lower(name)]) return send(res, 409, { error: 'That username is taken.' });
        if (Object.keys(users).length >= MAX_USERS) return send(res, 403, { error: 'This room is full.' });
        const salt = crypto.randomBytes(16).toString('hex');
        users[lower(name)] = { name, salt, hash: hashPw(pw, salt), prefs: defaultPrefs() };
        (reads.general ||= {})[name] = Date.now();
        save('users'); save('reads');
        broadcastAll({ t: 'users', users: allNames() });
        return send(res, 200, { ok: true, name }, 'application/json', { 'Set-Cookie': cookieHeader(req, makeToken(name), 2592000) });
      }
      if (url.pathname === '/api/login') {
        const u = users[lower(name)];
        if (!u || !safeEq(hashPw(pw, u.salt), u.hash)) { fail(ip); return send(res, 401, { error: 'Wrong username or password.' }); }
        return send(res, 200, { ok: true, name: u.name }, 'application/json', { 'Set-Cookie': cookieHeader(req, makeToken(u.name), 2592000) });
      }
      return send(res, 404, { error: 'Not found' });
    }
    if (req.method === 'GET' && url.pathname === '/api/me') {
      const me = userFrom(req);
      return me ? send(res, 200, { name: me }) : send(res, 401, { error: 'Not logged in' });
    }
    const mm = /^\/media\/([a-f0-9]{32})$/.exec(url.pathname);
    if (req.method === 'GET' && mm) {
      const me = userFrom(req);
      return me ? serveMedia(req, res, mm[1], me) : send(res, 401, 'Not logged in', 'text/plain');
    }
    if (url.pathname === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /\n', 'text/plain');
    if (req.method === 'GET' && STATIC[url.pathname]) {
      const f = STATIC[url.pathname];
      return send(res, 200, fs.readFileSync(path.join(PUBLIC, f)), STATIC_TYPE[path.extname(f)]);
    }
    send(res, 404, 'Not found', 'text/plain');
  } catch {
    send(res, 400, { error: 'Bad request' });
  }
});

// ---------- websocket server ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const origin = req.headers.origin;
  const user = userFrom(req);
  if (url.pathname !== '/ws' || !user || (origin && new URL(origin).host !== req.headers.host)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => { ws.user = user; wss.emit('connection', ws, req); });
});

wss.on('connection', (ws) => {
  ws.alive = true; ws.acts = [];
  ws.on('pong', () => (ws.alive = true));
  if (!socks.has(ws.user)) socks.set(ws.user, new Set());
  socks.get(ws.user).add(ws);
  const me = userObj(ws.user);
  wsSend(ws, {
    t: 'init', me: ws.user, users: allNames(), online: onlineList(), prefs: me.prefs,
    themes: THEMES, effects: EFFECTS,
    convs: Object.values(convs).filter((c) => isMember(c, ws.user)).map((c) => summary(c, ws.user)),
  });
  broadcastAll({ t: 'presence', online: onlineList() });

  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const now = Date.now();
    ws.acts = ws.acts.filter((t) => now - t < 10000);
    if (ws.acts.length > 120) return;
    ws.acts.push(now);
    const fn = m && typeof m.t === 'string' && Object.prototype.hasOwnProperty.call(actions, m.t) ? actions[m.t] : null;
    if (fn) { try { fn(ws, m); } catch (e) { console.error('action error', m.t, e.message); } }
  });
  ws.on('close', () => {
    const set = socks.get(ws.user);
    set.delete(ws);
    if (!set.size) {
      socks.delete(ws.user);
      for (const k of [...calls.values()]) if (k.a === ws.user || k.b === ws.user) endCall(k.id, k.answered ? 'ended' : 'missed');
    }
    broadcastAll({ t: 'presence', online: onlineList() });
  });
});
setInterval(() => wss.clients.forEach((c) => { if (!c.alive) return c.terminate(); c.alive = false; c.ping(); }), 30000);

// remove uploads that were never attached to a message
setInterval(() => {
  for (const [id, m] of Object.entries(media)) {
    if (!m.used && Date.now() - m.ts > 3600000) { fs.unlink(path.join(MEDIA_DIR, id + '.' + m.ext), () => {}); delete media[id]; save('media'); }
  }
}, 600000);

server.listen(PORT, () => {
  console.log(`\n  Private chat running:  http://localhost:${PORT}`);
  console.log(`  Invite code for friends: ${INVITE}\n`);
});
