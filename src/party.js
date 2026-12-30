// Rete della festa. Chi crea (Host) tiene brani e orologio; chi entra (Guest)
// si allinea. I telefoni si parlano direttamente via WebRTC: il server pubblico
// PeerJS serve solo a farli trovare, e a fare da ponte se la rete li blocca.

import { Peer } from 'peerjs';
import { Engine, CLICK_ID } from './engine.js';

const PREFIX = 'coro-festa-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // senza I, O, 0, 1
export const CODE_LEN = 6;
const CHUNK = 16 * 1024;
const MAX_QUEUED = 1024 * 1024;
const MAX_FILE = 200 * 1024 * 1024;
const WAIT_READY = 15000;

const env = import.meta.env;
const PEER_OPTS = env.VITE_PEER_HOST
  ? { host: env.VITE_PEER_HOST, port: Number(env.VITE_PEER_PORT), path: '/', secure: false }
  : {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
const uid = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function randomCode() {
  return [...crypto.getRandomValues(new Uint8Array(CODE_LEN))].map((b) => ALPHABET[b % 32]).join('');
}

function openPeer(id) {
  return new Promise((resolve, reject) => {
    const peer = id ? new Peer(id, PEER_OPTS) : new Peer(PEER_OPTS);
    const timer = setTimeout(() => { peer.destroy(); reject(new Error('network')); }, 15000);
    peer.once('open', () => { clearTimeout(timer); resolve(peer); });
    peer.once('error', (e) => { clearTimeout(timer); peer.destroy(); reject(e); });
  });
}

export class Host {
  constructor(name, settings, onchange) {
    this.name = name;
    this.changed = onchange;
    this.guests = new Map();
    this.tracks = [];
    this.current = null;
    this.duration = 0;
    this.loading = false;
    this.playToken = 0;
    this.engine = new Engine(() => performance.now());
    this.engine.setOffset(settings.offset);
    this.engine.onended = (id) => { if (id !== CLICK_ID) this.step(1, true); };
  }

  async open() {
    await this.engine.unlock();
    for (let i = 0; ; i++) {
      this.code = randomCode();
      try { this.peer = await openPeer(PREFIX + this.code); break; }
      catch (e) { if (e.type !== 'unavailable-id' || i > 4) { this.engine.close(); throw e; } }
    }
    this.peer.on('connection', (c) => this.accept(c));
    this.peer.on('disconnected', () => {
      // La musica continua anche senza server: serve solo per i nuovi ingressi.
      setTimeout(() => { if (!this.closed && !this.peer.destroyed) this.peer.reconnect(); }, 2000);
    });
    this.peer.on('error', (e) => console.warn('peer', e.type));
    this.timer = setInterval(() => this.sweep(), 3000);
  }

  accept(conn) {
    const meta = conn.metadata || {};
    const id = String(meta.id || '');
    if (!id) return conn.close();
    if (conn.label === 'file') {
      conn.on('open', () => {
        const g = this.guests.get(id);
        if (!g) return conn.close();
        g.file = conn;
        g.sent = new Set();
        this.pump(g);
      });
      return;
    }
    conn.on('open', () => {
      this.guests.get(id)?.ctl.close();
      const g = {
        id, ctl: conn, file: null, sent: new Set(), ready: null, progress: null,
        name: String(meta.name || 'Cassa').slice(0, 24),
        offset: clamp(meta.offset, -600, 600), volume: 1, seen: performance.now(),
      };
      this.guests.set(id, g);
      conn.on('data', (m) => this.onGuest(g, m));
      conn.on('close', () => this.drop(g));
      conn.send({ t: 'welcome', host: this.name });
      conn.send(this.listMsg());
      if (this.current) { conn.send({ t: 'load', id: this.current }); conn.send(this.stateMsg()); }
      this.changed();
    });
  }

  onGuest(g, m) {
    g.seen = performance.now();
    if (m.t === 'ping') return g.ctl.send({ t: 'pong', c: m.c, h: performance.now() });
    if (m.t === 'ready') { g.ready = m.id; g.failed = false; g.progress = null; this.readyCheck?.(); }
    if (m.t === 'fail') { g.ready = m.id; g.failed = true; g.progress = null; this.readyCheck?.(); }
    if (m.t === 'progress') g.progress = clamp(m.p, 0, 100);
    if (m.t === 'offset') g.offset = clamp(m.v, -600, 600);
    if (m.t === 'blocked') g.blocked = !!m.v;
    this.changed();
  }

  drop(g) {
    if (this.guests.get(g.id) !== g) return;
    this.guests.delete(g.id);
    g.ctl.close();
    g.file?.close();
    this.readyCheck?.();
    this.changed();
  }

  sweep() {
    const now = performance.now();
    for (const g of [...this.guests.values()]) if (now - g.seen > 15000) this.drop(g);
  }

  broadcast(m) {
    for (const g of this.guests.values()) if (g.ctl.open) g.ctl.send(m);
  }

  listMsg() {
    return { t: 'list', tracks: this.tracks.map(({ id, name }) => ({ id, name })) };
  }

  stateMsg() {
    return { t: 'state', ...this.engine.target, duration: this.duration };
  }

  // Manda a un ospite i brani che gli mancano, uno alla volta, partendo da
  // quello in ascolto e senza intasare la connessione.
  async pump(g) {
    const conn = g.file;
    if (g.pumping === conn) return;
    g.pumping = conn;
    try {
      for (;;) {
        const miss = this.tracks.filter((t) => !g.sent.has(t.id));
        const tr = miss.find((t) => t.id === this.current) || miss[0];
        if (!tr || !conn.open) break;
        conn.send(JSON.stringify({ id: tr.id, size: tr.blob.size, type: tr.blob.type }));
        for (let o = 0; o < tr.blob.size; o += CHUNK * 16) {
          const part = await tr.blob.slice(o, o + CHUNK * 16).arrayBuffer();
          for (let i = 0; i < part.byteLength; i += CHUNK) {
            while (conn.open && conn.dataChannel.bufferedAmount > MAX_QUEUED) await sleep(15);
            if (!conn.open) return;
            conn.send(part.slice(i, i + CHUNK));
          }
        }
        g.sent.add(tr.id);
      }
    } catch (e) { console.warn('invio interrotto', e); }
    finally { if (g.pumping === conn) g.pumping = null; }
  }

  addFiles(files) {
    const skipped = [];
    for (const f of files) {
      if (f.size > MAX_FILE || f.size === 0) { skipped.push(f.name); continue; }
      this.tracks.push({ id: uid(), name: f.name.replace(/\.[^.]+$/, ''), blob: f });
    }
    this.broadcast(this.listMsg());
    for (const g of this.guests.values()) if (g.file?.open) this.pump(g);
    this.changed();
    return skipped;
  }

  removeTrack(id) {
    if (id === this.current) this.halt();
    this.tracks = this.tracks.filter((t) => t.id !== id);
    this.broadcast(this.listMsg());
    this.changed();
  }

  halt() {
    this.playToken++;
    this.current = null;
    this.loading = false;
    this.setState({ id: null, playing: false, pos: 0, at: 0 });
  }

  setState(t) {
    this.engine.setTarget(t);
    this.broadcast(this.stateMsg());
    this.changed();
  }

  // Avvia un brano: aspetto che tutti lo abbiano pronto, poi do un orario
  // di partenza comune poco avanti nel futuro.
  async play(id) {
    const token = ++this.playToken;
    this.error = null;
    this.current = id;
    this.loading = true;
    this.setState({ id, playing: false, pos: 0, at: 0 });
    this.broadcast({ t: 'load', id });
    const track = this.tracks.find((t) => t.id === id);
    try {
      this.duration = (await this.engine.load(id, track?.blob)) ?? this.duration;
    } catch {
      if (token !== this.playToken) return;
      this.loading = false;
      this.current = null;
      this.error = `Non riesco a leggere «${track?.name}». Prova con un MP3 o un M4A.`;
      return this.changed();
    }
    await this.waitReady(id, token);
    if (token !== this.playToken) return;
    this.loading = false;
    this.setState({ id, playing: true, pos: 0, at: performance.now() + 700 });
  }

  waitReady(id, token) {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); if (this.readyCheck === check) this.readyCheck = null; resolve(); };
      const check = () => {
        if (token !== this.playToken || [...this.guests.values()].every((g) => g.ready === id)) done();
      };
      const timer = setTimeout(done, WAIT_READY); // i ritardatari si agganciano dopo
      this.readyCheck?.();
      this.readyCheck = check;
      check();
    });
  }

  toggle() {
    if (this.loading) return;
    const t = this.engine.target;
    if (!t.id) { if (this.tracks[0]) this.play(this.tracks[0].id); return; }
    if (t.playing) this.setState({ ...t, playing: false, pos: this.engine.position() });
    else this.setState({ ...t, playing: true, at: performance.now() + 400 });
  }

  seek(pos) {
    const t = this.engine.target;
    if (!t.id || this.loading) return;
    this.setState({ ...t, pos, at: performance.now() + (t.playing ? 400 : 0) });
  }

  step(dir, auto = false) {
    const i = this.tracks.findIndex((t) => t.id === this.current);
    const next = this.tracks[i + dir];
    if (next) this.play(next.id);
    else if (auto) this.halt();
    else this.seek(0);
  }

  get calibrating() { return this.current === CLICK_ID; }

  calibrate(on) {
    if (on) this.play(CLICK_ID);
    else this.halt();
  }

  setGuest(id, key, v) {
    const g = this.guests.get(id);
    if (!g) return;
    g[key] = v;
    g.ctl.send({ t: 'set', key, v });
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.broadcast({ t: 'bye' });
    this.engine.close();
    setTimeout(() => this.peer.destroy(), 300);
  }
}

export class Guest {
  constructor(name, settings, onchange) {
    this.name = name;
    this.changed = onchange;
    this.id = uid();
    this.delta = 0; // orologio di chi ha creato la festa - il mio
    this.samples = [];
    this.tracks = [];
    this.blobs = new Map();
    this.status = 'connecting';
    this.duration = 0;
    this.engine = new Engine(() => performance.now() + this.delta);
    this.engine.setOffset(settings.offset);
  }

  async open(code) {
    await this.engine.unlock();
    this.code = code;
    try { await this.connect(); } catch (e) { this.close(); throw e; }
    this.timer = setInterval(() => this.heartbeat(), 1000);
  }

  async connect() {
    this.peer?.destroy();
    this.synced = false;
    this.samples = [];
    const peer = (this.peer = await openPeer());
    const metadata = { id: this.id, name: this.name, offset: this.engine.offsetMs };
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('unreachable')), 20000);
      peer.on('error', (e) => { clearTimeout(timer); reject(e); });
      const ctl = (this.ctl = peer.connect(PREFIX + this.code, { label: 'ctl', serialization: 'json', reliable: true, metadata }));
      ctl.on('data', (m) => {
        if (m.t === 'welcome') {
          clearTimeout(timer);
          this.hostName = String(m.host).slice(0, 24);
          this.lastPong = performance.now();
          this.openFile(peer, metadata);
          resolve();
        }
        this.onHost(m);
      });
      ctl.on('close', () => { if (this.ctl === ctl) this.lost(); });
    });
    this.status = 'ok';
    this.changed();
    // Raffica iniziale per misurare subito la differenza tra gli orologi.
    for (let i = 0; i < 12; i++) { this.ping(); await sleep(60); }
  }

  // Connessione separata: così i file non rallentano la misura dell'orologio.
  openFile(peer, metadata) {
    const conn = peer.connect(PREFIX + this.code, { label: 'file', serialization: 'raw', reliable: true, metadata });
    let head = null, parts = [], got = 0;
    const finish = () => {
      this.blobs.set(head.id, new Blob(parts, { type: head.type }));
      const { id } = head;
      head = null; parts = []; got = 0;
      if (id === this.wantId) this.loadWanted();
    };
    conn.on('data', (d) => {
      if (typeof d === 'string') {
        head = JSON.parse(d); parts = []; got = 0;
        if (!(head.size > 0 && head.size <= MAX_FILE)) { head = null; conn.close(); }
        return;
      }
      if (!head) return;
      parts.push(d);
      const before = Math.floor((got / head.size) * 20);
      got += d.byteLength;
      if (head.id === this.wantId && Math.floor((got / head.size) * 20) !== before) {
        this.progress = Math.round((got / head.size) * 100);
        this.send({ t: 'progress', p: this.progress });
        this.changed();
      }
      if (got >= head.size) finish();
    });
  }

  send(m) { if (this.ctl?.open) this.ctl.send(m); }

  ping() { this.send({ t: 'ping', c: performance.now() }); }

  onHost(m) {
    if (m.t === 'pong') {
      const now = performance.now();
      this.lastPong = now;
      this.samples.push({ rtt: now - m.c, delta: m.h - (now + m.c) / 2 });
      if (this.samples.length > 30) this.samples.shift();
      // I campioni più veloci sono i più precisi: ne medio i tre migliori.
      const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
      this.delta = best.reduce((s, x) => s + x.delta, 0) / best.length;
      if (!this.synced && this.samples.length >= 6) {
        this.synced = true;
        if (this.pending) { this.engine.setTarget(this.pending); this.pending = null; }
      }
      return;
    }
    if (m.t === 'list') {
      this.tracks = m.tracks;
      const keep = new Set(m.tracks.map((t) => t.id));
      for (const id of this.blobs.keys()) if (!keep.has(id)) this.blobs.delete(id);
    }
    if (m.t === 'load') { this.wantId = m.id; this.progress = null; this.loadWanted(); }
    if (m.t === 'state') {
      const t = { id: m.id, playing: m.playing, pos: m.pos, at: m.at };
      this.duration = m.duration;
      if (this.synced) this.engine.setTarget(t); else this.pending = t;
    }
    if (m.t === 'set' && m.key === 'offset') { this.engine.setOffset(clamp(m.v, -600, 600)); this.onoffset?.(this.engine.offsetMs); }
    if (m.t === 'set' && m.key === 'volume') this.engine.setVolume(clamp(m.v, 0, 1));
    if (m.t === 'bye') { this.close(); this.status = 'ended'; }
    this.changed();
  }

  async loadWanted() {
    const id = this.wantId;
    if (id !== CLICK_ID && !this.blobs.has(id)) return;
    try {
      if ((await this.engine.load(id, this.blobs.get(id))) === null) return;
      this.failed = false;
      this.send({ t: 'ready', id });
    } catch {
      this.failed = true;
      this.send({ t: 'fail', id });
    }
    this.progress = null;
    this.changed();
  }

  setOffset(v) { this.engine.setOffset(v); this.send({ t: 'offset', v }); }

  heartbeat() {
    if (this.status !== 'ok') return;
    this.ping();
    if (this.engine.blocked !== this.wasBlocked) {
      this.wasBlocked = this.engine.blocked;
      this.send({ t: 'blocked', v: this.wasBlocked });
      this.changed();
    }
    if (performance.now() - this.lastPong > 9000) this.lost();
  }

  async lost() {
    if (this.closed || this.status === 'lost') return;
    this.status = 'lost';
    this.changed();
    // Se il brano è già qui continua a suonare mentre riprovo.
    while (!this.closed && this.status === 'lost') {
      await sleep(1500);
      if (this.closed) return;
      try { await this.connect(); } catch {}
    }
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.engine.close();
    this.peer?.destroy();
  }
}
