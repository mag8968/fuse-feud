#!/usr/bin/env node
'use strict';
/* Fuse Feud game server.

   One Node process, no packages to install. It does three things:
   1. serves the game page (index.html) to any device that opens its address,
      and takes players from the game's other copies (see PAGE_ORIGINS);
   2. keeps rooms that devices join with a four-letter code over a WebSocket;
   3. runs each room's match itself and sends every device the state to draw.

   The rules are not written twice: the server loads the game script out of
   index.html and runs it without a page (see createGame), so an online match
   plays exactly like a local one. Devices only send which keys are held.

   Run:   node server.js            (then open the address it prints)
   Check: node server.js --selftest (plays bot rounds and exits)
   Env:   PORT (default 3000), HOST (default 0.0.0.0, all network interfaces),
          ALLOWED_ORIGINS (comma-separated: more sites whose pages may connect). */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const GAME_FILE = path.join(__dirname, 'index.html');
/* Sites whose pages may play here besides the page this server hands out itself: the
   copy of the game on GitHub Pages, which is also what a phone installs as an app.
   ALLOWED_ORIGINS adds more, for a copy of the game kept somewhere else. */
// On Render: the commit this server was built from. /server-info reports it, so the
// deploy workflow (.github/workflows/deploy-server.yml) can tell when a push is live.
const BUILD = /^[0-9a-f]{7,40}$/.test(process.env.RENDER_GIT_COMMIT || '') ? process.env.RENDER_GIT_COMMIT : '';
const PAGE_ORIGINS = ['https://mag8968.github.io']
  .concat((process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean));

const STEP = 1 / 60;            // the game's fixed time step
const SNAP_EVERY = 2;           // send the state every second step: 30 times a second
const MAX_ROOMS = 40;
const MAX_PEOPLE = 12;          // per room: six seats plus onlookers
const MAX_LOCAL = 3;            // players one device may seat: it has three sets of keys
const MAX_PEERS = 160;          // open connections in all
const MAX_FRAME = 2048;         // bytes in one message from a device
const MAX_BACKLOG = 256 * 1024; // unsent bytes before a slow device starts missing states
const MAX_MSGS_PER_SEC = 240;
const NEXT_ROUND_MS = 5000;     // how long the round scores stay up
const MATCH_END_MS = 9000;      // how long the final scores stay up
const ARENA_IDS = ['shuffle', 'yard', 'plaza', 'belt', 'vault'];
const WIN_CHOICES = [1, 2, 3, 5, 7];
const NAME_MAX = 12;

const isLevel = v => v === 'easy' || v === 'normal' || v === 'hard';
const cleanName = v => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
const r2 = v => Math.round(v * 100) / 100;
const r3 = v => Math.round(v * 1000) / 1000;

/* ------------------------------------------------------------ headless game */
/* The game script expects a page. Here it gets an object that accepts anything
   done to it and does nothing, so menus and drawing quietly go nowhere while the
   rules run as written. */
function nothing() {
  const p = new Proxy(function () {}, {
    get(_, k) {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === Symbol.iterator) return function* () {};
      if (k === 'then') return undefined;
      if (k === 'length') return 0;
      return p;
    },
    set() { return true; },
    has() { return true; },
    deleteProperty() { return true; },
    apply() { return p; },
    construct() { return p; },
  });
  return p;
}

let gameScript = null;
function loadGameScript() {
  const html = fs.readFileSync(GAME_FILE, 'utf8');
  const m = /<script>\n([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error('index.html holds no game script');
  gameScript = new vm.Script(m[1], { filename: 'index.html#game' });
}
function createGame() {
  const window = { addEventListener() {} };
  const sandbox = {
    window,
    document: nothing(),
    navigator: {},
    localStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: () => 0,
    setTimeout: () => 0,
    clearTimeout() {},
    performance: { now: () => performance.now() },
    console,
  };
  vm.createContext(sandbox);
  gameScript.runInContext(sandbox);
  const game = window.fuseFeud;
  if (!game || !game.G || !game.tick || !game.startMatch || !game.startRound || !game.tap || !game.settings) {
    throw new Error('index.html is not a Fuse Feud build with the server hooks');
  }
  return game;
}

/* ---------------------------------------------------------------- websocket */
/* RFC 6455, as much as this game needs: unfragmented text messages, ping, close. */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function wsFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}
class Peer {
  constructor(socket) {
    this.socket = socket; this.buf = null; this.open = true; this.done = false; this.alive = true;
    this.onmessage = null; this.onclose = null;
    socket.setNoDelay(true);
    socket.on('data', d => this.read(d));
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
  }
  send(text) {
    if (!this.open) return false;
    if (this.socket.writableLength > MAX_BACKLOG) return false;
    this.socket.write(wsFrame(1, Buffer.from(text, 'utf8')));
    return true;
  }
  ping() { if (this.open) this.socket.write(wsFrame(9, Buffer.alloc(0))); }
  close(code) {
    if (!this.open) return;
    this.open = false;
    const body = Buffer.alloc(2); body.writeUInt16BE(code || 1000, 0);
    try { this.socket.write(wsFrame(8, body)); this.socket.end(); } catch (e) { /* already gone */ }
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.finish();
  }
  finish() {
    if (this.done) return;
    this.done = true; this.open = false;
    if (this.onclose) this.onclose();
  }
  read(chunk) {
    if (!this.open) return;
    this.buf = this.buf && this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    if (this.buf.length > MAX_FRAME * 8) return this.close(1009);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = b[0] & 0x80, op = b[0] & 0x0f;
      let len = b[1] & 0x7f, at = 2;
      if ((b[0] & 0x70) || !(b[1] & 0x80)) return this.close(1002); // no extensions; a browser always masks
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); at = 4; }
      else if (len === 127) return this.close(1009);
      if (len > MAX_FRAME) return this.close(1009);
      if (b.length < at + 4 + len) return;
      const data = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) data[i] = b[at + 4 + i] ^ b[at + (i & 3)];
      this.buf = b.subarray(at + 4 + len);
      this.alive = true;
      if (op === 8) return this.close(1000);
      if (op === 9) { this.socket.write(wsFrame(10, data)); continue; }
      if (op === 10) continue;
      if (op !== 1 || !fin) return this.close(1003);
      if (this.onmessage) this.onmessage(data.toString('utf8'));
      if (!this.open) return;
    }
  }
}

/* -------------------------------------------------------------------- rooms */
const rooms = new Map();
const peers = new Set();
let nextClientId = 1;
let SEATS = 6, TINTS = 12;

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O, which read as digits
function newCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
    if (!rooms.has(code)) return code;
  }
}
function makeRoom() {
  const room = {
    code: newCode(), people: new Map(), host: 0, state: 'lobby', arena: 'shuffle', wins: 3,
    seats: [], looks: [], game: null,
    acc: 0, last: 0, steps: 0, nextAt: 0, endAt: 0, sounds: [], sparks: [],
  };
  for (let i = 0; i < SEATS; i++) {
    room.seats.push({ kind: 'open', level: 'normal', client: 0 }); // all six open, so a guest's device can seat more than one too
    room.looks.push({ name: '', tint: i % TINTS, style: 'spider' });
  }
  rooms.set(room.code, room);
  return room;
}
function send(client, msg) { client.peer.send(JSON.stringify(msg)); }
function sendAll(room, msg) {
  const text = JSON.stringify(msg);
  for (const c of room.people.values()) c.peer.send(text);
}
function fail(client, msg) { send(client, { t: 'err', msg }); }
function roomState(room) {
  return {
    t: 'room', code: room.code, host: room.host, state: room.state, arena: room.arena, wins: room.wins,
    local: MAX_LOCAL,
    seats: room.seats.map(s => ({ kind: s.kind, level: s.level, client: s.client })),
    looks: room.looks,
    // seats: every seat this device holds, in the order taken. seat: the first, for older pages.
    people: [...room.people.values()].map(c => ({ id: c.id, name: c.name, seat: c.seats.length ? c.seats[0] : -1, seats: c.seats.slice() })),
  };
}
const announce = room => sendAll(room, roomState(room));

function setTint(room, seat, tint) { // no two seats share a colour: taking one swaps the two
  const other = room.looks.findIndex((l, i) => i !== seat && l.tint === tint);
  if (other >= 0) room.looks[other].tint = room.looks[seat].tint;
  room.looks[seat].tint = tint;
}
/* One device may seat up to MAX_LOCAL players. Its first seat carries the device's own name
   and the look it chose; a further seat starts as "Name 2" with the look of that seat. */
function sit(room, client, seat) {
  room.seats[seat].client = client.id;
  client.seats.push(seat);
  const look = room.looks[seat];
  if (client.seats.length === 1) {
    look.name = client.name;
    if (client.style) look.style = client.style;
    if (client.tint >= 0) setTint(room, seat, client.tint);
  } else {
    const n = ' ' + client.seats.length;
    look.name = client.name.slice(0, NAME_MAX - n.length).trim() + n;
  }
}
function stand(room, client, seat) { // out of one seat, or out of all of them
  const leaving = seat == null ? client.seats.slice() : client.seats.indexOf(seat) >= 0 ? [seat] : [];
  for (const k of leaving) {
    room.seats[k].client = 0;
    room.looks[k].name = '';
    const p = client.players.get(k);
    if (p) { p.held.length = 0; p.gone = true; client.players.delete(k); }
    client.seats.splice(client.seats.indexOf(k), 1);
  }
}
function join(room, client) {
  room.people.set(client.id, client);
  client.room = room;
  if (!room.host) room.host = client.id;
  if (room.state === 'lobby') {
    const free = room.seats.findIndex(s => !s.client && s.kind === 'open');
    if (free >= 0) sit(room, client, free);
  }
  announce(room);
  if (room.state === 'match') { send(client, startMsg(room)); send(client, roundMsg(room)); }
}
function leave(client) {
  const room = client.room;
  if (!room) return;
  stand(room, client);
  room.people.delete(client.id);
  client.room = null;
  if (!room.people.size) { rooms.delete(room.code); return; }
  if (room.host === client.id) room.host = room.people.keys().next().value;
  announce(room);
}

/* -------------------------------------------------------------- match flow */
function playerList(room) {
  return room.game.G.players.map(p => [p.slot, p.kind === 'bot' ? 'bot' : 'net', p.level || 'normal']);
}
function startMsg(room) { return { t: 'start', target: room.wins, players: playerList(room) }; }
function roundMsg(room) {
  const G = room.game.G;
  let belt = '', rich = '';
  for (let i = 0; i < G.belt.length; i++) { belt += G.belt[i] + 1; rich += G.rich[i] ? 1 : 0; }
  return { t: 'r', round: G.round, arena: G.arena.id, belt, rich, players: playerList(room) };
}
function startMatch(room) {
  if (!room.game) room.game = createGame();
  const game = room.game, S = game.settings();
  S.slots = room.seats.map(s => (s.client ? 'net' : s.kind === 'bot' ? 'bot' : 'off'));
  S.skills = room.seats.map(s => s.level);
  S.arena = room.arena; S.wins = room.wins;
  game.tap.sfx = name => { if (room.sounds.length < 40) room.sounds.push(name); };
  game.tap.burst = (x, y, n, colors, speed) => { if (room.sparks.length < 40) room.sparks.push([Math.round(x), Math.round(y), n, colors, speed]); };
  game.startMatch(false);
  for (const c of room.people.values()) {
    c.players.clear();
    for (const seat of c.seats) { const p = game.G.players.find(q => q.slot === seat); if (p) c.players.set(seat, p); }
  }
  room.state = 'match'; room.acc = 0; room.last = performance.now(); room.steps = 0; room.nextAt = 0; room.endAt = 0;
  room.sounds.length = 0; room.sparks.length = 0;
  announce(room);
  sendAll(room, startMsg(room));
  sendAll(room, roundMsg(room));
}
function nextRound(room) {
  const game = room.game;
  for (const p of game.G.players) { // someone who left is played by a bot from the next round on
    if (p.gone && p.kind !== 'bot') { p.kind = 'bot'; p.level = 'normal'; p.seat = 'Medium bot'; }
  }
  game.startRound();
  sendAll(room, roundMsg(room));
}
function toLobby(room) {
  room.state = 'lobby'; room.nextAt = 0; room.endAt = 0;
  for (const c of room.people.values()) c.players.clear();
  announce(room);
}
function snapshot(room) {
  const G = room.game.G, n = G.tiles.length;
  let tiles = '';
  const burn = [], items = [];
  for (let i = 0; i < n; i++) {
    tiles += G.tiles[i];
    if (G.burn[i] > 0) burn.push(i, r2(G.burn[i]));
    const it = G.items[i];
    if (it) items.push(i, it.type, r2(it.born));
  }
  const msg = {
    t: 's',
    g: [G.state, r3(G.time), r2(G.roundTime), G.round, G.hail ? 1 : 0, r2(G.countdown), r2(Math.max(0, G.goFlash)),
      r2(Math.max(0, G.alertT)), r2(G.bannerT), r2(G.shake), G.winner ? G.winner.slot : -1],
    tiles, burn, items,
    P: G.players.map(p => [p.slot, r3(p.x), r3(p.y), p.dir,
      (p.alive ? 1 : 0) | (p.moving ? 2 : 0) | (p.shield ? 4 : 0) | (p.glove ? 8 : 0) | (p.kick ? 16 : 0),
      r2(p.phase), r2(p.deadT), r2(p.invuln), p.jinx ? p.jinx.type : 0, p.maxBombs, p.range, p.speedLvl, p.wins, p.kills]),
    B: G.bombs.map(b => {
      const f = b.fly, to = f ? f.pts[f.k] : null;
      return [b.id, r3(b.x), r3(b.y), b.owner, r2(b.fuse), r2(b.age), f ? [f.fx, f.fy, to[0], to[1], f.k, r3(f.t), r3(f.dur), Math.round(f.h || 46)] : 0];
    }),
    X: G.explosions.map(e => [e.x, e.y, e.arms[0], e.arms[1], e.arms[2], e.arms[3], r3(e.t)]),
    F: G.falling.map(f => [f.x, f.y, r3(f.t)]),
    J: G.flying.map(f => [f.fx, f.fy, f.tx, f.ty, r3(f.t), r3(f.dur), f.type]),
    T: G.texts.map(t => [t.text, Math.round(t.x), Math.round(t.y), r2(t.life), t.bad ? 1 : 0]),
  };
  if (room.sounds.length) { msg.snd = room.sounds.slice(); room.sounds.length = 0; }
  if (room.sparks.length) { msg.spk = room.sparks.slice(); room.sparks.length = 0; }
  return msg;
}
function stepRoom(room, now) {
  const game = room.game;
  room.acc += Math.min(0.1, (now - room.last) / 1000);
  room.last = now;
  let n = 0;
  while (room.acc >= STEP && n < 6) {
    game.tick(STEP);
    room.acc -= STEP; n++; room.steps++;
    const st = game.G.state, idle = st === 'scores' || st === 'matchEnd';
    if (room.steps % (idle ? SNAP_EVERY * 6 : SNAP_EVERY) === 0) sendAll(room, snapshot(room));
  }
  if (n === 6) room.acc = 0;
  const st = game.G.state;
  if (st === 'scores') {
    if (!room.nextAt) room.nextAt = now + NEXT_ROUND_MS;
    else if (now >= room.nextAt) { room.nextAt = 0; nextRound(room); }
  } else if (st === 'matchEnd') {
    if (!room.endAt) room.endAt = now + MATCH_END_MS;
    else if (now >= room.endAt) toLobby(room);
  }
}

/* ----------------------------------------------------------------- messages */
function onMessage(client, text) {
  if (++client.msgs > MAX_MSGS_PER_SEC) return client.peer.close(1008);
  let m;
  try { m = JSON.parse(text); } catch (e) { return; }
  if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
  const room = client.room;

  if (m.t === 'i') { // the keys held for one of this device's players (s: its seat): 0 up, 1 right, 2 down, 3 left
    const p = client.players.get(Number.isInteger(m.s) ? m.s : client.seats[0]);
    if (!p || !Array.isArray(m.h)) return;
    p.held.length = 0;
    for (const d of m.h.slice(0, 4)) if (Number.isInteger(d) && d >= 0 && d <= 3 && p.held.indexOf(d) < 0) p.held.push(d);
    if (m.k) p.kegQueued = true;
    return;
  }
  if (m.t === 'create' || m.t === 'join') {
    if (room) return;
    client.name = cleanName(m.name) || 'Player ' + client.id;
    let target;
    if (m.t === 'create') {
      if (rooms.size >= MAX_ROOMS) return fail(client, 'This server has no room to spare right now.');
      target = makeRoom();
    } else {
      target = rooms.get(String(m.code || '').toUpperCase().slice(0, 4));
      if (!target) return fail(client, 'No room has that code.');
      if (target.people.size >= MAX_PEOPLE) return fail(client, 'That room is full.');
    }
    return join(target, client);
  }
  if (!room) return;
  const host = room.host === client.id, lobby = room.state === 'lobby';

  switch (m.t) {
    case 'leave':
      leave(client); send(client, { t: 'left' }); return;
    case 'look': { // name, colour and avatar of one of this device's seats (seat), or of its first
      const name = typeof m.name === 'string' ? cleanName(m.name) : '';
      const style = m.style === 'spider' || m.style === 'critter' ? m.style : '';
      const tint = Number.isInteger(m.tint) && m.tint >= 0 && m.tint < TINTS ? m.tint : -1;
      if (Number.isInteger(m.seat) && client.seats.indexOf(m.seat) < 0) return; // not this device's seat
      const seat = Number.isInteger(m.seat) ? m.seat : client.seats.length ? client.seats[0] : -1;
      if (seat < 0 || seat === client.seats[0]) { // the device's own player: it keeps these from seat to seat
        if (name) client.name = name;
        if (style) client.style = style;
        if (tint >= 0) client.tint = tint;
      }
      if (seat >= 0) {
        const look = room.looks[seat];
        if (name) look.name = name;
        if (style) look.style = style;
        if (tint >= 0 && tint !== look.tint) setTint(room, seat, tint);
      }
      return announce(room);
    }
    case 'sit': { // take a free seat: the device's first, or one more for another player at the same keyboard
      if (!lobby) return fail(client, 'Seats change between matches.');
      const seat = room.seats[m.seat];
      if (!Number.isInteger(m.seat) || !seat || seat.client || seat.kind !== 'open') return fail(client, 'That seat is not free.');
      if (client.seats.length >= MAX_LOCAL) return fail(client, 'One device seats up to ' + MAX_LOCAL + ' players.');
      sit(room, client, m.seat);
      return announce(room);
    }
    case 'stand': // out of one seat (seat), or out of all
      if (!lobby) return;
      stand(room, client, Number.isInteger(m.seat) ? m.seat : null);
      return announce(room);
    case 'seat': { // host: what an empty seat is
      if (!host || !lobby) return;
      const seat = room.seats[m.seat];
      if (!Number.isInteger(m.seat) || !seat || seat.client) return;
      if (m.kind !== 'open' && m.kind !== 'bot' && m.kind !== 'off') return;
      seat.kind = m.kind;
      if (isLevel(m.level)) seat.level = m.level;
      return announce(room);
    }
    case 'opts':
      if (!host || !lobby) return;
      if (ARENA_IDS.indexOf(m.arena) >= 0) room.arena = m.arena;
      if (WIN_CHOICES.indexOf(m.wins) >= 0) room.wins = m.wins;
      return announce(room);
    case 'start': {
      if (!host) return fail(client, 'Only the host starts the match.');
      if (!lobby) return;
      if (room.seats.filter(s => s.client || s.kind === 'bot').length < 2) return fail(client, 'Seat at least two players or bots first.');
      try { startMatch(room); } catch (e) { console.error('match failed to start:', e); room.game = null; toLobby(room); fail(client, 'The match could not start.'); }
      return;
    }
    case 'end':
      if (host && !lobby) toLobby(room);
      return;
  }
}

/* --------------------------------------------------------------------- http */
let pageCache = null, pageTime = 0;
function gamePage() {
  const stat = fs.statSync(GAME_FILE);
  if (!pageCache || stat.mtimeMs !== pageTime) {
    // The mark tells the page it came from this server, so it offers online play.
    pageCache = Buffer.from(fs.readFileSync(GAME_FILE, 'utf8').replace('<head>', '<head>\n<meta name="fuse-feud-server" content="1">'));
    pageTime = stat.mtimeMs;
  }
  return pageCache;
}
function lanUrls() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) for (const a of nets[name] || []) if (a.family === 'IPv4' && !a.internal) out.push('http://' + a.address + ':' + PORT);
  return out;
}
// The files beside the page that make it installable. Nothing else on disk is served.
const APP_FILES = {
  '/manifest.webmanifest': 'application/manifest+json',
  '/sw.js': 'text/javascript; charset=utf-8',
  '/icon.svg': 'image/svg+xml',
  '/icon-192.png': 'image/png',
  '/icon-512.png': 'image/png',
  '/apple-touch-icon.png': 'image/png',
};
const isLoopback = addr => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  const base = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' };
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, base); return res.end(); }
  let body, type;
  if (url === '/' || url === '/index.html') {
    try { body = gamePage(); type = 'text/html; charset=utf-8'; } catch (e) { res.writeHead(500, base); return res.end('The game file is missing.'); }
  } else if (url === '/server-info') {
    // Tells a page that this is a game server and whether that page may connect. Any
    // site may ask; the answer holds nothing private. Only the server's own page, in a
    // browser on this same machine and asking by a local name, is also told the network
    // addresses, so it can show them to the host. Behind a hosting service's proxy
    // nobody is told.
    const info = { fuseFeud: 1, ok: originAllowed(req) };
    if (BUILD) info.build = BUILD;
    if (ownPage(req) && isLoopback(req.socket.remoteAddress) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '')) info.urls = lanUrls();
    body = Buffer.from(JSON.stringify(info)); type = 'application/json';
    base['Access-Control-Allow-Origin'] = '*';
  } else if (Object.prototype.hasOwnProperty.call(APP_FILES, url)) {
    try { body = fs.readFileSync(path.join(__dirname, url.slice(1))); type = APP_FILES[url]; } catch (e) { res.writeHead(404, base); return res.end('Not found'); }
  } else { res.writeHead(404, base); return res.end('Not found'); }
  res.writeHead(200, Object.assign({ 'Content-Type': type, 'Content-Length': body.length }, base));
  res.end(req.method === 'HEAD' ? undefined : body);
});

function ownPage(req) { // asked by the page this server hands out, or by no page at all
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch (e) { return false; }
}
function originAllowed(req) { // a page from a site that is not listed may not play here
  return ownPage(req) || PAGE_ORIGINS.indexOf(req.headers.origin) >= 0;
}
function refuse(socket, status) { socket.write('HTTP/1.1 ' + status + '\r\nConnection: close\r\n\r\n'); socket.destroy(); }

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  const url = (req.url || '').split('?')[0];
  if (url !== '/ws' || String(req.headers.upgrade).toLowerCase() !== 'websocket' || typeof key !== 'string' || key.length !== 24) return refuse(socket, '400 Bad Request');
  if (!originAllowed(req)) return refuse(socket, '403 Forbidden');
  if (peers.size >= MAX_PEERS) return refuse(socket, '503 Service Unavailable');
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');

  const peer = new Peer(socket);
  const client = { id: nextClientId++, peer, name: '', room: null, seats: [], players: new Map(), style: '', tint: -1, msgs: 0 };
  peer.client = client;
  peers.add(peer);
  peer.onmessage = text => {
    try { onMessage(client, text); } catch (e) { console.error('message failed:', e); }
  };
  peer.onclose = () => { peers.delete(peer); try { leave(client); } catch (e) { console.error('leave failed:', e); } };
  send(client, { t: 'hello', id: client.id });
});

/* ------------------------------------------------------------------- timers */
function startTimers() {
  setInterval(() => { // advance every match
    const now = performance.now();
    for (const room of rooms.values()) {
      if (room.state !== 'match') continue;
      try { stepRoom(room, now); } catch (e) {
        console.error('room ' + room.code + ' stopped:', e);
        room.game = null; toLobby(room);
      }
    }
  }, 8);
  setInterval(() => { for (const peer of peers) peer.client.msgs = 0; }, 1000);
  setInterval(() => { // drop connections that went silent
    for (const peer of peers) {
      if (!peer.alive) { peer.socket.destroy(); continue; }
      peer.alive = false; peer.ping();
    }
  }, 20000);
}

/* ---------------------------------------------------------------- self-test */
function selfTest() {
  const room = makeRoom();
  room.seats.forEach((s, i) => { s.kind = i < 4 ? 'bot' : 'off'; s.level = ['easy', 'normal', 'hard', 'hard'][i] || 'normal'; });
  room.wins = 3;
  startMatch(room);
  const G = room.game.G, wins = {};
  let rounds = 0, steps = 0, bytes = 0, snaps = 0, biggest = 0;
  while (room.state === 'match' && steps < 2000000) {
    room.game.tick(STEP); steps++;
    if (steps % SNAP_EVERY === 0) { const size = JSON.stringify(snapshot(room)).length; bytes += size; snaps++; if (size > biggest) biggest = size; }
    if (G.state === 'scores') { rounds++; nextRound(room); }
    else if (G.state === 'matchEnd') { rounds++; for (const p of G.players) wins[p.level] = (wins[p.level] || 0) + p.wins; toLobby(room); }
  }
  rooms.delete(room.code);
  console.log('self-test: ' + rounds + ' rounds, ' + steps + ' steps, round wins by bot skill ' + JSON.stringify(wins));
  console.log('self-test: ' + snaps + ' states, average ' + Math.round(bytes / Math.max(1, snaps)) + ' bytes, largest ' + biggest + ' bytes');
  if (!rounds || room.state !== 'lobby') { console.error('self-test failed'); process.exit(1); }
  console.log('self-test passed');
}

/* --------------------------------------------------------------------- main */
loadGameScript();
{
  const probe = createGame(); // fail at start-up, not mid-match, if the game file does not fit
  SEATS = probe.ROSTER.length; TINTS = probe.PALETTE.length;
}
if (process.argv.indexOf('--selftest') >= 0) {
  selfTest();
} else {
  startTimers();
  server.listen(PORT, HOST, () => {
    console.log('Fuse Feud server is running.');
    console.log('  On this computer:  http://localhost:' + PORT);
    for (const url of lanUrls()) console.log('  On your network:   ' + url);
    console.log('Stop it with Ctrl+C.');
  });
}
