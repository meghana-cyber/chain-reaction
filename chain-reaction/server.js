const express = require('express'), http = require('http'), { Server } = require('socket.io');
const app = express(), srv = http.createServer(app), io = new Server(srv);
app.use(express.static('public'));

const rooms = {}, TURN = 25e3, STEP = 450, EMO = ['👏', '😮', '😂', '😈', '🔥'];
const SIZES = [[6, 6], [8, 6], [10, 7], [12, 9]], BOTN = ['Bolt', 'Pixel', 'Echo', 'Nova', 'Zip', 'Moss', 'Ember', 'Fizz', 'Orbit', 'Flux', 'Quark', 'Blip', 'Comet', 'Volt'];
const rnd = a => a[Math.floor(Math.random() * a.length)];
const newCode = () => {
  let c; do c = Array.from({ length: 4 }, () => rnd([...'ABCDEFGHJKLMNPQRSTUVWXYZ'])).join(''); while (rooms[c]);
  return c;
};
// A cell explodes when its orb count reaches its number of neighbours (corner 2, edge 3, inner 4).
const nbrs = (r, i) => {
  const x = i % r.w, y = Math.floor(i / r.w), o = [];
  if (x > 0) o.push(i - 1); if (x < r.w - 1) o.push(i + 1);
  if (y > 0) o.push(i - r.w); if (y < r.h - 1) o.push(i + r.w);
  return o;
};
const crit = (r, i) => nbrs(r, i).length;

const push = r => io.to(r.code).emit('state', {
  code: r.code, phase: r.phase, w: r.w, h: r.h, size: r.size, gid: r.gid, host: r.host, turn: r.turn, busy: r.busy,
  left: Math.max(0, r.until - Date.now()), total: TURN, o: r.o, n: r.n, last: r.last, winner: r.winner,
  players: r.players.map((p, i) => ({
    id: p.id, name: p.name, bot: !!p.bot, on: !!(p.sid || p.bot), out: !!p.out,
    orbs: r.n.reduce((a, v, k) => a + (r.o[k] === i ? v : 0), 0)
  }))
});

// Bot and timeout auto-move: prefer unstable cells of its own, attack when it can capture, avoid feeding enemy blasts.
const choose = (r, idx) => {
  let best = 0, bs = -99;
  r.o.forEach((o, i) => {
    if (o !== -1 && o !== idx) return;
    const c = crit(r, i);
    let s = Math.random() * 1.5 + (o === idx ? 1 : 0) + (c === 2 ? 1 : 0) + (r.n[i] === c - 1 ? 2 : 0);
    const en = nbrs(r, i).some(d => r.o[d] >= 0 && r.o[d] !== idx && r.n[d] === crit(r, d) - 1);
    if (en) s += (o === idx && r.n[i] === c - 1) ? 2 : -2;
    if (s > bs) { bs = s; best = i; }
  });
  return best;
};

function next(r) {
  clearTimeout(r.timer); r.busy = false;
  const ms = r.players[r.turn].bot ? 1000 : TURN;
  r.until = Date.now() + ms; push(r);
  r.timer = setTimeout(() => move(r, choose(r, r.turn)), ms);
}
function move(r, i) {
  if (r.phase !== 'play' || r.busy) return;
  const idx = r.turn, p = r.players[idx]; clearTimeout(r.timer);
  r.o[i] = idx; r.n[i]++; p.played = true;
  const waves = [];
  for (let g = 0; g < 300; g++) {
    const ex = []; r.n.forEach((v, k) => { if (v >= crit(r, k)) ex.push(k); });
    if (!ex.length) break;
    waves.push(ex);
    ex.forEach(k => { r.n[k] -= crit(r, k); if (!r.n[k]) r.o[k] = -1; });
    ex.forEach(k => nbrs(r, k).forEach(d => { r.n[d]++; r.o[d] = idx; }));
    if (r.players.every(q => q.played || q.out) && r.o.every(v => v < 0 || v === idx)) break; // everyone else is wiped out
  }
  r.seq++; r.last = { cell: i, by: idx, waves, seq: r.seq }; r.busy = true; push(r);
  r.timer = setTimeout(() => finish(r), waves.length * STEP + 450);
}
function finish(r) {
  r.players.forEach((q, k) => { if (q.played && !q.out && !r.o.includes(k)) q.out = true; });
  const alive = r.players.map((q, k) => k).filter(k => !r.players[k].out);
  if (alive.length <= 1) { r.phase = 'over'; r.winner = alive[0] ?? -1; r.busy = false; return push(r); }
  do r.turn = (r.turn + 1) % r.players.length; while (r.players[r.turn].out);
  next(r);
}

io.on('connection', s => {
  let r, p;
  const clean = n => String(n || 'Player').trim().slice(0, 12) || 'Player';
  const join = (room, name, pid, silent) => {
    const R = rooms[room];
    if (!R) return s.emit(silent ? 'gone' : 'err', 'Room not found.');
    let P = R.players.find(x => x.id === pid);
    if (!P) {
      if (R.phase !== 'lobby') return s.emit(silent ? 'gone' : 'err', 'That game has already started.');
      if (R.players.length >= 15) return s.emit('err', 'Room is full (15 players max).');
      while (R.players.some(x => x.name === name)) name += '*';
      P = { id: pid, name }; R.players.push(P);
    }
    if (!R.host) R.host = P.id;
    P.sid = s.id; r = R; p = P; s.join(room); push(R);
  };
  s.on('create', d => {
    const c = newCode();
    rooms[c] = { code: c, players: [], host: null, phase: 'lobby', size: 0, w: 6, h: 6, gid: 0, turn: 0, o: [], n: [], last: null, seq: 0, until: 0, busy: false, winner: null };
    join(c, clean(d.name), String(d.pid));
  });
  s.on('join', d => join(String(d.room || '').toUpperCase(), clean(d.name), String(d.pid), d.silent));
  s.on('size', i => {
    if (r && r.phase === 'lobby' && r.host === p.id && SIZES[i]) { r.size = i; [r.w, r.h] = SIZES[i]; push(r); }
  });
  s.on('addbot', () => {
    if (!r || r.phase !== 'lobby' || r.host !== p.id || r.players.length >= 15) return;
    const n = BOTN.find(b => !r.players.some(x => x.name === b));
    if (n) { r.players.push({ id: 'b' + Math.random().toString(36).slice(2), name: n, bot: true }); push(r); }
  });
  s.on('start', () => {
    if (!r || r.phase !== 'lobby' || r.host !== p.id || r.players.length < 2) return;
    r.gid++; r.seq = 0; r.last = null; r.winner = null; r.turn = 0; r.phase = 'play';
    r.o = Array(r.w * r.h).fill(-1); r.n = Array(r.w * r.h).fill(0);
    r.players.forEach(q => { q.played = false; q.out = false; }); next(r);
  });
  s.on('move', i => {
    if (!r || r.phase !== 'play' || r.busy || r.players[r.turn] !== p) return;
    i = Number(i); if (!Number.isInteger(i) || i < 0 || i >= r.o.length) return;
    if (r.o[i] !== -1 && r.o[i] !== r.turn) return;
    move(r, i);
  });
  s.on('react', e => { if (r && p && EMO.includes(e)) io.to(r.code).emit('react', { i: r.players.indexOf(p), e }); });
  s.on('again', () => {
    if (!r || !p || r.phase !== 'over' || r.host !== p.id) return;
    r.players = r.players.filter(x => x.bot || x.sid); r.phase = 'lobby'; push(r);
  });
  s.on('disconnect', () => {
    if (!r || !p || p.sid !== s.id) return;
    p.sid = null;
    if (r.phase === 'lobby') r.players = r.players.filter(x => x !== p);
    if (r.host === p.id) r.host = (r.players.find(x => x.sid) || {}).id;
    const R = r;
    if (!R.players.some(x => x.sid)) setTimeout(() => {
      if (!R.players.some(x => x.sid)) { clearTimeout(R.timer); delete rooms[R.code]; }
    }, 6e5);
    else push(R);
  });
});

srv.listen(process.env.PORT || 3000, () => console.log('Chain Reaction server running'));
