// 한밤의 늑대인간 온라인 — 게임 서버
// 카드는 서버만 알고 있고, 각 플레이어에게는 자기 카드와 자기 밤 정보만 보냅니다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const L = require('./logic.js');

const PORT = process.env.PORT || 3000;
const NIGHT_MS = 90 * 1000;      // 밤 행동 제한 시간
const VOTE_MS = 60 * 1000;       // 투표 제한 시간
const LOBBY_DROP_MS = 2 * 60 * 1000;  // 대기실에서 연결이 끊긴 채 이 시간이 지나면 퇴장
const ROOM_IDLE_MS = 10 * 60 * 1000;  // 아무도 접속하지 않은 방 정리

// ---------- 정적 파일
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/logic.js': ['logic.js', 'text/javascript; charset=utf-8'],
};
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.writeHead(200, {'content-type':'text/plain'}); return res.end('ok'); }
  const f = FILES[url];
  if (!f) { res.writeHead(404); return res.end('not found'); }
  fs.readFile(path.join(__dirname, f[0]), (err, data) => {
    if (err) { res.writeHead(500); return res.end('error'); }
    res.writeHead(200, {'content-type': f[1], 'cache-control': 'no-cache'});
    res.end(data);
  });
});
const io = new Server(server, { cors: { origin: false } });

// ---------- 상태
const rooms = new Map();     // code -> room
const sessions = new Map();  // token -> {code, pid}
const rid = (n = 12) => crypto.randomBytes(n).toString('base64url');
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}
const cleanNick = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 12);
const fullRoles = r => { const o = {}; L.ROLE_ORDER.forEach(k => o[k] = Math.max(0, Math.min(L.ROLE_MAX[k], +(r && r[k]) || 0))); return o; };

function activePlayers(room) { return room.order.filter(id => { const p = room.players.get(id); return p && !p.left; }); }
function setTimer(room, ms, fn) { clearTimeout(room.timer); room.phaseEnd = Date.now() + ms; room.timer = setTimeout(() => { fn(room); broadcast(room); }, ms); }

// ---------- 각 플레이어에게 보낼 화면 정보
function view(room, pid) {
  const v = {
    code: room.code, isPublic: room.isPublic, hostId: room.hostId, me: pid,
    phase: room.phase, round: room.round, roles: room.roles, dayMin: room.dayMin,
    phaseEnd: room.phaseEnd, now: Date.now(),
    players: room.order.map(id => { const p = room.players.get(id); return { id, nick: p.nick, connected: p.connected, left: p.left }; }),
    seats: room.seats || [],
    counts: { night: Object.keys(room.choices || {}).length, skip: (room.skips || new Set()).size, vote: Object.keys(room.votes || {}).length },
  };
  if (room.phase !== 'lobby' && room.seats.includes(pid)) {
    const my = { initial: room.initial[pid], submitted: !!room.choices[pid] };
    if (room.dop[pid]) { my.dopTarget = room.dop[pid]; my.dopCopy = room.initial[room.dop[pid]]; }
    if (room.night) { my.info = room.night.info[pid]; my.skip = room.skips.has(pid); my.vote = room.votes[pid] || null; }
    v.my = my;
  }
  if (room.phase === 'result') v.result = room.result;
  return v;
}
function broadcast(room) {
  for (const [pid, p] of room.players) if (p.socketId) io.to(p.socketId).emit('state', view(room, pid));
}
function roomSockets(room) { return [...room.players.values()].filter(p => p.socketId).map(p => p.socketId); }
function sysChat(room, text) { pushChat(room, { pid: null, nick: '', text, at: Date.now() }); }
function pushChat(room, m) {
  room.chat.push(m); if (room.chat.length > 100) room.chat.shift();
  const ids = roomSockets(room); if (ids.length) io.to(ids).emit('chat', m);
}

// ---------- 게임 진행
function startGame(room) {
  const seats = activePlayers(room).filter(id => room.players.get(id).connected);
  if (seats.length < 3 || seats.length > 10) return '3~10명이 필요합니다';
  if (L.roleCount(room.roles) !== seats.length + 3) return `직업 카드를 ${seats.length + 3}장 맞춰 주세요`;
  const { initial, center } = L.deal(seats, room.roles, () => crypto.randomInt(1e9) / 1e9);
  Object.assign(room, { phase: 'night', round: room.round + 1, seats, initial, center, choices: {}, dop: {}, night: null, skips: new Set(), votes: {}, result: null });
  setTimer(room, NIGHT_MS, endNight);
  sysChat(room, `${room.round}번째 밤이 시작되었습니다. 밤에는 채팅을 할 수 없습니다.`);
  return null;
}
function endNight(room) {
  if (room.phase !== 'night') return;
  const choices = {};
  for (const u of room.seats) {
    const c = Object.assign({}, room.choices[u] || {});
    if (room.initial[u] === '도플갱어') c.dt = room.dop[u];
    choices[u] = c;
  }
  room.night = L.resolveNight({ seats: room.seats, initial: room.initial, center: room.center }, choices);
  room.phase = 'day';
  setTimer(room, room.dayMin * 60 * 1000, openVote);
  sysChat(room, '아침이 밝았습니다. 토론을 시작하세요.');
}
function openVote(room) {
  if (room.phase !== 'day') return;
  room.phase = 'vote';
  setTimer(room, VOTE_MS, endVote);
  sysChat(room, '투표가 시작되었습니다.');
}
function endVote(room) {
  if (room.phase !== 'vote') return;
  clearTimeout(room.timer); room.phaseEnd = null;
  const n = room.night, g = { seats: room.seats };
  const res = L.resolveVote(g, n, room.votes);
  room.result = {
    initial: room.initial, center: room.center,
    finalLabel: Object.fromEntries(room.seats.map(u => [u, n.label(n.cards[u])])),
    finalRole: Object.fromEntries(room.seats.map(u => [u, n.finalRole(u)])),
    centerFinal: n.center.map(c => n.label(c)),
    info: n.info, votes: room.votes, cnt: res.cnt, dead: res.dead, hunterShots: res.hunterShots,
    win: res.win, teams: res.teams, noWolves: res.noWolves,
  };
  room.phase = 'result';
  sysChat(room, res.teams.length ? `${res.teams.join(', ')} 승리!` : '아무도 이기지 못했습니다.');
}
function toLobby(room) {
  clearTimeout(room.timer);
  Object.assign(room, { phase: 'lobby', phaseEnd: null, seats: [], initial: {}, center: [], choices: {}, dop: {}, night: null, skips: new Set(), votes: {}, result: null });
  // 게임 중 나간 사람 정리
  for (const id of [...room.order]) if (room.players.get(id).left) removePlayer(room, id, true);
}
function removePlayer(room, pid, silent) {
  const p = room.players.get(pid); if (!p) return;
  room.players.delete(pid); room.order = room.order.filter(x => x !== pid);
  if (p.token) sessions.delete(p.token);
  if (!silent) sysChat(room, `${p.nick}님이 나갔습니다.`);
  fixHost(room);
  if (!room.players.size) { clearTimeout(room.timer); rooms.delete(room.code); }
}
function fixHost(room) {
  const h = room.players.get(room.hostId);
  if (h && !h.left && h.connected) return;
  const next = room.order.find(id => { const p = room.players.get(id); return p && !p.left && p.connected; });
  if (next && next !== room.hostId) { room.hostId = next; sysChat(room, `${room.players.get(next).nick}님이 방장이 되었습니다.`); }
}
function checkAll(room) {
  if (room.phase === 'night' && room.seats.every(u => room.choices[u] || room.players.get(u).left)) endNight(room);
  else if (room.phase === 'day' && room.seats.every(u => room.skips.has(u) || room.players.get(u).left)) openVote(room);
  else if (room.phase === 'vote' && room.seats.every(u => room.votes[u] || room.players.get(u).left)) endVote(room);
}

// 밤 행동 정리 (서버가 다시 검사합니다)
function cleanChoice(room, pid, raw) {
  const role = room.initial[pid] === '도플갱어' ? room.initial[room.dop[pid]] : room.initial[pid];
  const r = raw || {}, others = room.seats.filter(u => u !== pid);
  const okP = t => others.includes(t), okC = c => Number.isInteger(c) && c >= 0 && c < 3;
  const pick = (role, s) => {
    s = s || {};
    if (role === '예언자') {
      if (s.mode === 'player' && okP(s.t)) return { mode: 'player', t: s.t };
      if (s.mode === 'center' && Array.isArray(s.c) && s.c.length === 2 && s.c.every(okC) && s.c[0] !== s.c[1]) return { mode: 'center', c: s.c };
      return {};
    }
    if (role === '강도') return okP(s.t) ? { t: s.t } : {};
    if (role === '말썽쟁이') return okP(s.a) && okP(s.b) && s.a !== s.b ? { a: s.a, b: s.b } : {};
    if (role === '주정뱅이') return { c: okC(s.c) ? s.c : 0 };
    if (role === '늑대인간') return { wc: okC(s.wc) ? s.wc : 0 };
    return {};
  };
  if (room.initial[pid] === '도플갱어') { const sub = pick(role, r.sub); return { sub, wc: sub.wc }; }
  return pick(role, r);
}

// ---------- 소켓
io.on('connection', socket => {
  let me = null; // {room, pid}
  let lastChat = 0;
  const reply = (cb, v) => { if (typeof cb === 'function') cb(v); };
  const ctx = () => me && rooms.get(me.room.code) === me.room && me.room.players.has(me.pid) ? me : null;
  function bind(room, pid) {
    const p = room.players.get(pid);
    if (p.socketId && p.socketId !== socket.id) io.to(p.socketId).emit('kicked', '다른 창에서 같은 플레이어로 접속했습니다.');
    p.socketId = socket.id; p.connected = true; p.lastSeen = Date.now();
    me = { room, pid };
    socket.emit('session', { token: p.token, code: room.code });
    socket.emit('chatHistory', room.chat);
    fixHost(room);
    broadcast(room);
  }
  function addPlayer(room, nick) {
    const pid = rid(6), token = rid(18);
    room.players.set(pid, { id: pid, nick, token, socketId: null, connected: true, left: false, lastSeen: Date.now() });
    room.order.push(pid); sessions.set(token, { code: room.code, pid });
    sysChat(room, `${nick}님이 들어왔습니다.`);
    bind(room, pid);
  }

  socket.on('list', (_, cb) => {
    const list = [...rooms.values()].filter(r => r.isPublic && r.phase === 'lobby' && activePlayers(r).length < 10)
      .map(r => ({ code: r.code, host: (r.players.get(r.hostId) || {}).nick || '', n: activePlayers(r).length }))
      .slice(0, 30);
    reply(cb, list);
  });
  socket.on('resume', (token, cb) => {
    const s = sessions.get(String(token || ''));
    const room = s && rooms.get(s.code);
    if (!room || !room.players.has(s.pid) || room.players.get(s.pid).left) return reply(cb, false);
    bind(room, s.pid); reply(cb, true);
  });
  socket.on('create', (d, cb) => {
    if (ctx()) return reply(cb, '이미 방에 있습니다');
    const nick = cleanNick(d && d.nick); if (!nick) return reply(cb, '닉네임을 입력하세요');
    const code = newCode();
    const room = { code, isPublic: !!(d && d.isPublic), hostId: null, players: new Map(), order: [], roles: fullRoles(L.recommend(3)), dayMin: 5, round: 0, phase: 'lobby', chat: [], timer: null, phaseEnd: null, seats: [], initial: {}, center: [], choices: {}, dop: {}, night: null, skips: new Set(), votes: {}, result: null, idleSince: null };
    rooms.set(code, room);
    addPlayer(room, nick); room.hostId = me.pid; broadcast(room);
    reply(cb, null);
  });
  socket.on('join', (d, cb) => {
    if (ctx()) return reply(cb, '이미 방에 있습니다');
    const nick = cleanNick(d && d.nick); if (!nick) return reply(cb, '닉네임을 입력하세요');
    const room = rooms.get(String(d && d.code || '').toUpperCase());
    if (!room) return reply(cb, '방을 찾을 수 없습니다');
    if (activePlayers(room).length >= 10) return reply(cb, '방이 가득 찼습니다 (최대 10명)');
    if ([...room.players.values()].some(p => !p.left && p.nick === nick)) return reply(cb, '같은 닉네임이 이미 있습니다');
    addPlayer(room, nick); reply(cb, null);
  });
  socket.on('leave', (_, cb) => {
    const c = ctx(); if (!c) return reply(cb, null);
    const { room, pid } = c; me = null;
    const p = room.players.get(pid); p.socketId = null; p.connected = false;
    if (room.phase === 'lobby' || !room.seats.includes(pid)) removePlayer(room, pid);
    else { p.left = true; sessions.delete(p.token); sysChat(room, `${p.nick}님이 게임 중에 나갔습니다.`); fixHost(room); checkAll(room); }
    if (rooms.has(room.code)) broadcast(room);
    reply(cb, null);
  });

  // 방장 설정
  const hostOnly = fn => (d, cb) => {
    const c = ctx(); if (!c) return reply(cb, '방에 없습니다');
    if (c.room.hostId !== c.pid) return reply(cb, '방장만 할 수 있습니다');
    const err = fn(c.room, d); broadcast(c.room); reply(cb, err || null);
  };
  socket.on('setRoles', hostOnly((room, d) => { if (room.phase !== 'lobby') return '대기실에서만 바꿀 수 있습니다'; room.roles = fullRoles(d); if (room.roles['프리메이슨'] === 1) room.roles['프리메이슨'] = 0; }));
  socket.on('setDayMin', hostOnly((room, d) => { if ([3, 5, 7, 10].includes(+d)) room.dayMin = +d; }));
  socket.on('setPublic', hostOnly((room, d) => { room.isPublic = !!d; }));
  socket.on('start', hostOnly(room => room.phase === 'lobby' ? startGame(room) : '이미 진행 중입니다'));
  socket.on('again', hostOnly(room => { if (room.phase !== 'result') return '결과 화면에서만 가능합니다'; toLobby(room); }));
  socket.on('kick', hostOnly((room, id) => { if (room.phase !== 'lobby' || id === room.hostId || !room.players.has(id)) return '내보낼 수 없습니다'; const p = room.players.get(id); if (p.socketId) io.to(p.socketId).emit('kicked', '방장이 내보냈습니다.'); removePlayer(room, id); }));

  // 밤
  socket.on('dopPeek', (t, cb) => {
    const c = ctx(); if (!c) return reply(cb, null);
    const { room, pid } = c;
    if (room.phase !== 'night' || room.initial[pid] !== '도플갱어' || room.dop[pid] || room.choices[pid]) return reply(cb, null);
    if (!room.seats.includes(t) || t === pid) return reply(cb, null);
    room.dop[pid] = t; broadcast(room); reply(cb, room.initial[t]);
  });
  socket.on('night', (d, cb) => {
    const c = ctx(); if (!c) return reply(cb, '방에 없습니다');
    const { room, pid } = c;
    if (room.phase !== 'night' || !room.seats.includes(pid) || room.choices[pid]) return reply(cb, '지금은 행동할 수 없습니다');
    if (room.initial[pid] === '도플갱어' && !room.dop[pid]) return reply(cb, '먼저 복제할 사람을 고르세요');
    room.choices[pid] = cleanChoice(room, pid, d);
    checkAll(room); broadcast(room); reply(cb, null);
  });
  // 낮
  socket.on('skip', (on, cb) => {
    const c = ctx(); if (!c) return reply(cb, null);
    const { room, pid } = c;
    if (room.phase !== 'day' || !room.seats.includes(pid)) return reply(cb, null);
    if (on) room.skips.add(pid); else room.skips.delete(pid);
    checkAll(room); broadcast(room); reply(cb, null);
  });
  socket.on('vote', (t, cb) => {
    const c = ctx(); if (!c) return reply(cb, null);
    const { room, pid } = c;
    if (room.phase !== 'vote' || !room.seats.includes(pid) || !room.seats.includes(t) || t === pid) return reply(cb, '투표할 수 없습니다');
    room.votes[pid] = t; checkAll(room); broadcast(room); reply(cb, null);
  });
  // 채팅
  socket.on('chat', (text, cb) => {
    const c = ctx(); if (!c) return reply(cb, '방에 없습니다');
    const { room, pid } = c;
    if (room.phase === 'night') return reply(cb, '밤에는 채팅할 수 없습니다');
    const t = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    if (!t) return reply(cb, null);
    const now = Date.now(); if (now - lastChat < 700) return reply(cb, '너무 빠릅니다'); lastChat = now;
    pushChat(room, { pid, nick: room.players.get(pid).nick, text: t, at: now });
    reply(cb, null);
  });

  socket.on('disconnect', () => {
    const c = ctx(); if (!c) return;
    const p = c.room.players.get(c.pid);
    if (p.socketId === socket.id) { p.socketId = null; p.connected = false; p.lastSeen = Date.now(); fixHost(c.room); broadcast(c.room); }
  });
});

// ---------- 주기적 정리
setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    let changed = false;
    if (room.phase === 'lobby')
      for (const id of [...room.order]) { const p = room.players.get(id); if (p && !p.connected && now - p.lastSeen > LOBBY_DROP_MS) { removePlayer(room, id); changed = true; } }
    if (!rooms.has(room.code)) continue;
    const anyone = [...room.players.values()].some(p => p.connected);
    if (anyone) room.idleSince = null;
    else if (!room.idleSince) room.idleSince = now;
    else if (now - room.idleSince > ROOM_IDLE_MS) { clearTimeout(room.timer); for (const p of room.players.values()) sessions.delete(p.token); rooms.delete(room.code); continue; }
    if (changed) broadcast(room);
  }
}, 15000);

server.listen(PORT, () => console.log(`한밤의 늑대인간 서버: http://localhost:${PORT}`));
