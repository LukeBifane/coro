// Rete della festa. Chi crea (Host) tiene brani e orologio; chi entra (Guest)
// si allinea. Se la crea un Android tutto resta nel Wi-Fi (lan.js). Se la crea
// un iPhone o il sito, i telefoni si collegano via WebRTC e si trovano tramite
// il server pubblico PeerJS.

import { Peer } from 'peerjs';
import { Engine, CLICK_ID, LIVE_RATE } from './engine.js';
import { setCompression, startCapture } from './live.js';
import { OpusCheck, makeDecoder } from './opus.js';
import { CODE_LEN, canHost, codeIp, hold, joinServer, openServer, webCode } from './lan.js';

const PREFIX = 'coro-festa-';
export { CODE_LEN };
const CHUNK = 16 * 1024;
const MAX_QUEUED = 1024 * 1024;
const MAX_FILE = 200 * 1024 * 1024;
const WAIT_READY = 15000;
const LIVE_QUEUE = 600 * 1024; // circa 3 secondi: oltre, meglio saltare che accumulare ritardo

const env = import.meta.env;
const PEER_OPTS = env.VITE_PEER_HOST
  ? { host: env.VITE_PEER_HOST, port: Number(env.VITE_PEER_PORT), path: '/', secure: false }
  : {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
const uid = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');

// Differenza tra l'orologio della festa e quello di questa pagina, misurata di
// continuo. I campioni più veloci sono i più precisi: ne medio i tre migliori.
class ClockSync {
  constructor() { this.samples = []; this.delta = 0; }
  pong(m) {
    const now = performance.now();
    this.samples.push({ rtt: now - m.c, delta: m.h - (now + m.c) / 2 });
    if (this.samples.length > 30) this.samples.shift();
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
    this.delta = best.reduce((s, x) => s + x.delta, 0) / best.length;
  }
  get ready() { return this.samples.length >= 6; }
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
    this.known = new Map(); // volume, muto e colore di chi si scollega e rientra
    this.tracks = [];
    this.current = null;
    this.duration = 0;
    this.loading = false;
    this.playToken = 0;
    this.delta = 0; // orologio della festa - quello della pagina
    this.engine = new Engine(() => this.now());
    this.engine.setOffset(settings.offset);
    this.engine.onended = (id) => { if (id !== CLICK_ID) this.step(1, true); };
  }

  now() { return performance.now() + this.delta; }

  async open() {
    await this.engine.unlock();
    if (canHost) {
      try { this.lan = await openServer((conn, meta) => this.join(conn, meta)); }
      catch (e) { this.engine.close(); throw e; }
      this.code = this.lan.code;
      this.link = this.lan.link;
      hold(true);
      this.delta = this.lan.delta;
      this.syncSelf();
      return;
    }
    for (let i = 0; ; i++) {
      this.code = webCode();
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

  // Anche questo telefono misura l'orologio del server come tutti gli altri,
  // collegandosi a sé stesso: così l'errore è lo stesso per tutti.
  syncSelf() {
    const sync = new ClockSync();
    const me = joinServer('127.0.0.1', this.code, { self: true }, () => {});
    const ping = () => me.send({ t: 'ping', c: performance.now() });
    me.on('data', (m) => {
      if (m.t !== 'pong') return;
      sync.pong(m);
      if (sync.ready) this.delta = sync.delta;
    });
    for (let i = 1; i <= 12; i++) setTimeout(ping, i * 80);
    const timer = setInterval(ping, 1000);
    me.on('close', () => {
      clearInterval(timer);
      if (!this.closed) setTimeout(() => { if (!this.closed) this.syncSelf(); }, 2000);
    });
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
    if (conn.label === 'live') {
      conn.on('open', () => {
        const g = this.guests.get(id);
        if (g) g.live = conn; else conn.close();
      });
      return;
    }
    conn.on('open', () => this.join(conn, meta));
  }

  join(conn, meta) {
    if (meta.self) return;
    const id = String(meta.id || '');
    if (!id) return conn.close();
    const old = this.guests.get(id), was = old || this.known.get(id);
    const g = {
      id, ctl: conn, file: null, sent: new Set(), ready: null, progress: null,
      name: String(meta.name || 'Cassa').slice(0, 24),
      hue: was?.hue ?? this.freeHue(), offset: clamp(meta.offset, -600, 600), volume: was?.volume ?? 1,
      muted: was ? !!was.muted : !!meta.muted, seen: performance.now(),
    };
    this.guests.set(id, g);
    old?.ctl.close();
    conn.on('data', (m) => this.onGuest(g, m));
    conn.on('close', () => this.drop(g));
    conn.send({ t: 'welcome', host: this.name, hue: g.hue });
    this.known.set(id, g);
    conn.send({ t: 'set', key: 'volume', v: g.volume });
    conn.send({ t: 'set', key: 'muted', v: g.muted });
    conn.send(this.listMsg());
    if (this.live) conn.send({ t: 'live', on: true });
    if (this.current) { conn.send({ t: 'load', id: this.current }); conn.send(this.stateMsg()); }
    this.changed();
  }

  // Colore della cassa: il primo libero. Lo 0 è di chi ha creato la festa.
  freeHue() {
    const used = new Set([...this.known.values()].map((g) => g.hue));
    let i = 1;
    while (used.has(i)) i++;
    return i;
  }

  onGuest(g, m) {
    g.seen = performance.now();
    if (m.t === 'ping') return g.ctl.send({ t: 'pong', c: m.c, h: this.now() });
    if (m.t === 'ready') { g.ready = m.id; g.failed = false; g.progress = null; this.readyCheck?.(); }
    if (m.t === 'fail') { g.ready = m.id; g.failed = true; g.progress = null; this.readyCheck?.(); }
    if (m.t === 'progress') g.progress = clamp(m.p, 0, 100);
    if (m.t === 'offset') g.offset = clamp(m.v, -600, 600);
    if (m.t === 'blocked') g.blocked = !!m.v;
    if (m.t === 'muted') g.muted = !!m.v;
    if (m.t === 'weak') g.weak = !!m.v;
    if (m.t === 'nocodec' && this.lan) setCompression(-1);
    this.changed();
  }

  drop(g) {
    if (this.guests.get(g.id) !== g) return;
    this.guests.delete(g.id);
    g.ctl.close();
    g.file?.close();
    g.live?.close();
    this.readyCheck?.();
    this.changed();
  }

  sweep() {
    const now = performance.now();
    for (const g of [...this.guests.values()]) if (now - g.seen > 15000) this.drop(g);
  }

  broadcast(m) {
    if (this.lan) return this.lan.broadcast(m);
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
      const tr = { id: uid(), name: f.name.replace(/\.[^.]+$/, ''), blob: f };
      // Consegno i brani al server uno alla volta; chi entra li scarica da lì.
      if (this.lan) tr.stored = this.storing = (this.storing || Promise.resolve()).then(() => this.lan.put(tr.id, f));
      tr.stored?.catch(() => {});
      this.tracks.push(tr);
    }
    this.broadcast(this.listMsg());
    for (const g of this.guests.values()) if (g.file?.open) this.pump(g);
    this.changed();
    return skipped;
  }

  removeTrack(id) {
    if (id === this.current) this.halt();
    this.tracks = this.tracks.filter((t) => t.id !== id);
    this.lan?.drop(id);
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

  // Diretta: l'audio dell'app di musica va agli altri direttamente dal server.
  // Suona anche qui, a tempo, se il telefono riesce a zittire l'app originale.
  async startLive() {
    if (this.live || this.liveStarting) return;
    this.liveStarting = true;
    this.error = null;
    const live = { level: 0, heard: 0, since: performance.now(), here: false };
    try {
      live.stop = await startCapture((n, t0, bytes) => this.onLive(live, n, t0, bytes), (i, d) => this.onPacket(live, i, d), () => { live.here = true; this.playHere(); this.changed(); }, (err) => this.endLive(live, err));
    } catch (e) {
      const m = e?.message;
      this.error = m === 'old' ? 'La diretta richiede Android 10 o successivo.'
        : m === 'permission' ? 'Senza il permesso audio Coro non può trasmettere. Puoi concederlo dalle impostazioni del telefono.'
        : m === 'denied' ? 'Diretta non avviata: per trasmettere, Android chiede di confermare la condivisione.'
        : 'Diretta non avviata. Riprova.';
      return;
    } finally { this.liveStarting = false; this.changed(); }
    if (this.closed || live.ended) { live.stop(); return; }
    this.halt();
    this.live = live;
    this.playHere();
    this.broadcast({ t: 'live', on: true });
    this.changed();
  }

  playHere() {
    if (this.live?.here) this.engine.startLive().catch(() => {});
  }

  onLive(live, n, t0, bytes) {
    if (this.live !== live) return;
    const pcm = new Int16Array(bytes.buffer);
    let sum = 0;
    for (let i = 0; i < pcm.length; i += 8) sum += pcm[i] * pcm[i];
    live.level = Math.min(1, (Math.sqrt(sum / (pcm.length / 8)) / 32768) * 3);
    if (live.level > 0.002) live.heard = performance.now();
    live.check?.pcm(n, pcm);
    if (live.here) this.engine.pushLive(n, t0, pcm);
  }

  // Prima di passare all'audio compresso controllo che sia fedele.
  onPacket(live, index, data) {
    if (this.live !== live || live.check === null) return;
    if (!live.check) {
      if (live.making) return;
      live.making = makeDecoder().then((d) => { live.check = new OpusCheck(d); }, () => { live.check = null; });
      return;
    }
    live.check.packet(index, data);
    if (index % 25) return;
    const lag = live.check.verify();
    if (lag === null) return;
    live.check.decoder.free();
    live.check = null;
    live.lag = lag;
    if (lag >= 0) setCompression(lag);
  }

  // Vero se la diretta è attiva ma da un po' non arriva musica.
  get liveSilent() {
    return !!this.live && performance.now() - Math.max(this.live.heard, this.live.since) > 6000;
  }

  stopLive() { this.live?.stop(); }

  endLive(live, err) {
    live.ended = true;
    if (this.live !== live) return;
    this.live = null;
    this.engine.stopLive();
    if (err === 'lock') this.error = 'Bloccando il telefono, Android ha chiuso la diretta. La prossima volta mettilo a faccia in giù o in tasca: lo schermo si spegne da solo.';
    else if (err) this.error = 'La diretta si è interrotta. Puoi riavviarla.';
    this.broadcast({ t: 'live', on: false });
    this.changed();
  }

  level() { return this.live ? this.live.level : this.engine.level(); }

  // Avvia un brano: aspetto che tutti lo abbiano pronto, poi do un orario
  // di partenza comune poco avanti nel futuro.
  async play(id) {
    if (this.live) return;
    const token = ++this.playToken;
    this.error = null;
    this.current = id;
    this.loading = true;
    this.setState({ id, playing: false, pos: 0, at: 0 });
    const track = this.tracks.find((t) => t.id === id);
    try { await track?.stored; }
    catch { this.error = `Non c'è spazio per «${track.name}» su questo telefono.`; this.halt(); return; }
    if (token !== this.playToken) return;
    this.broadcast({ t: 'load', id });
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
    this.setState({ id, playing: true, pos: 0, at: this.now() + 1000 });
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
    else this.setState({ ...t, playing: true, at: this.now() + 400 });
  }

  seek(pos) {
    const t = this.engine.target;
    if (!t.id || this.loading) return;
    this.setState({ ...t, pos, at: this.now() + (t.playing ? 400 : 0) });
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

  // Muto: id 'me' è questo telefono.
  mute(id, on) {
    if (id === 'me') this.engine.setMuted(on);
    else this.setGuest(id, 'muted', on);
    this.changed();
  }

  // Fa suonare solo questa cassa; se è già sola, le riattiva tutte.
  solo(id) {
    const all = ['me', ...this.guests.keys()], undo = this.isSolo(id);
    for (const x of all) this.mute(x, !undo && x !== id);
  }

  isMuted(id) { return id === 'me' ? this.engine.muted : !!this.guests.get(id)?.muted; }

  isSolo(id) {
    const rest = ['me', ...this.guests.keys()].filter((x) => x !== id);
    return !this.isMuted(id) && rest.length > 0 && rest.every((x) => this.isMuted(x));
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
    this.stopLive();
    this.broadcast({ t: 'bye' });
    this.engine.close();
    hold(false);
    setTimeout(() => { this.peer?.destroy(); this.lan?.stop(); }, 300);
  }
}

export class Guest {
  constructor(name, settings, onchange) {
    this.name = name;
    this.changed = onchange;
    this.id = uid();
    this.sync = new ClockSync();
    this.tracks = [];
    this.blobs = new Map();
    this.status = 'connecting';
    this.duration = 0;
    this.engine = new Engine(() => performance.now() + this.sync.delta);
    this.engine.setOffset(settings.offset);
  }

  async open(code) {
    await this.engine.unlock();
    this.code = code;
    try { await this.connect(); } catch (e) { this.close(); throw e; }
    this.timer = setInterval(() => this.heartbeat(), 1000);
    hold(true);
  }

  async connect() {
    this.synced = false;
    this.sync = new ClockSync();
    const ip = codeIp(this.code);
    if (ip) await this.connectLan(ip); else await this.connectWeb();
    this.status = 'ok';
    this.changed();
    // Raffica iniziale per misurare subito la differenza tra gli orologi.
    for (let i = 0; i < 12; i++) { this.ping(); await sleep(60); }
  }

  meta() { return { id: this.id, name: this.name, offset: this.engine.offsetMs, muted: this.engine.muted }; }

  welcome(m) {
    this.hostName = String(m.host).slice(0, 24);
    this.hue = Number(m.hue) || 1;
    this.unanswered = 0;
  }

  connectLan(ip) {
    const old = this.ctl;
    this.ctl = null;
    old?.close();
    return new Promise((resolve, reject) => {
      const ctl = (this.ctl = joinServer(ip, this.code, this.meta(), (d) => this.onLiveData(d)));
      const timer = setTimeout(() => ctl.close(), 8000);
      ctl.on('data', (m) => {
        if (m.t === 'welcome') { clearTimeout(timer); this.welcome(m); resolve(); }
        this.onHost(m);
      });
      ctl.on('close', () => {
        clearTimeout(timer);
        reject(new Error('unreachable-lan'));
        if (this.ctl === ctl && this.status === 'ok') this.lost();
      });
    });
  }

  async connectWeb() {
    this.peer?.destroy();
    const peer = (this.peer = await openPeer());
    const metadata = this.meta();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('unreachable')), 20000);
      peer.on('error', (e) => { clearTimeout(timer); reject(e); });
      const ctl = (this.ctl = peer.connect(PREFIX + this.code, { label: 'ctl', serialization: 'json', reliable: true, metadata }));
      ctl.on('data', (m) => {
        if (m.t === 'welcome') {
          clearTimeout(timer);
          this.welcome(m);
          this.openFile(peer, metadata);
          this.openLive(peer, metadata);
          resolve();
        }
        this.onHost(m);
      });
      ctl.on('close', () => { if (this.ctl === ctl) this.lost(); });
    });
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

  openLive(peer, metadata) {
    const conn = peer.connect(PREFIX + this.code, { label: 'live', serialization: 'raw', reliable: true, metadata });
    conn.on('data', (d) => this.onLiveData(d));
  }

  onLiveData(d) {
    if (!this.synced || !(d instanceof ArrayBuffer) || d.byteLength <= 20) return;
    const [n, t0] = new Float64Array(d, 0, 2);
    if (new Int32Array(d, 16, 1)[0] === 0) return this.engine.pushLive(n, t0, new Int16Array(d.slice(20)));
    if (!this.decoder) {
      this.decoder = makeDecoder().then((x) => { this.opus = x; }, () => this.send({ t: 'nocodec' }));
      return;
    }
    const pcm = this.opus?.decode(new Uint8Array(d, 20));
    if (pcm) this.engine.pushLive(n, t0, pcm);
  }

  // Scarica un brano dal telefono che fa da server.
  async fetchTrack(id) {
    if (this.fetching === id) return;
    this.fetching = id;
    try {
      const blob = await new Promise((resolve, reject) => {
        const x = new XMLHttpRequest();
        x.open('GET', `${this.ctl.base}/f/${id}`);
        x.responseType = 'blob';
        x.onload = () => (x.status === 200 ? resolve(x.response) : reject(new Error('404')));
        x.onerror = reject;
        x.onprogress = (e) => {
          const p = Math.round((e.loaded / e.total) * 100);
          if (id !== this.wantId || !e.total || p - (this.progress ?? -10) < 10) return;
          this.progress = p;
          this.send({ t: 'progress', p });
          this.changed();
        };
        x.send();
      });
      this.blobs.set(id, blob);
    } catch {
      await sleep(1000);
      if (this.closed || id !== this.wantId) return;
      this.fetching = null;
      return this.fetchTrack(id);
    } finally { if (this.fetching === id) this.fetching = null; }
    if (id === this.wantId) this.loadWanted();
  }

  level() { return this.engine.level(); }

  send(m) { if (this.ctl?.open) this.ctl.send(m); }

  ping() {
    this.unanswered = (this.unanswered || 0) + 1;
    this.send({ t: 'ping', c: performance.now() });
  }

  setMuted(on) {
    this.engine.setMuted(on);
    this.send({ t: 'muted', v: on });
    this.changed();
  }

  onHost(m) {
    if (m.t === 'pong') {
      this.unanswered = 0;
      this.sync.pong(m);
      if (!this.synced && this.sync.ready) {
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
    if (m.t === 'live') {
      this.live = !!m.on;
      if (this.live) this.engine.startLive().catch(() => { this.failed = true; this.changed(); });
      else this.engine.stopLive();
    }
    if (m.t === 'set' && m.key === 'offset') { this.engine.setOffset(clamp(m.v, -600, 600)); this.onoffset?.(this.engine.offsetMs); }
    if (m.t === 'set' && m.key === 'muted') this.engine.setMuted(!!m.v);
    if (m.t === 'set' && m.key === 'volume') this.engine.setVolume(clamp(m.v, 0, 1));
    if (m.t === 'bye') { this.close(); this.status = 'ended'; }
    this.changed();
  }

  async loadWanted() {
    const id = this.wantId;
    if (id !== CLICK_ID && !this.blobs.has(id)) {
      if (this.ctl?.base) this.fetchTrack(id);
      return;
    }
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
    // La diretta è attiva ma non arrivano dati, o il lettore non è partito.
    const weak = !!this.live && performance.now() - (this.engine.lastPush || 0) > 2500;
    if (weak !== this.weak) { this.weak = weak; this.send({ t: 'weak', v: weak }); this.changed(); }
    if (this.live && !this.engine.live) this.engine.startLive().catch(() => {});
    // Conto le domande senza risposta, non il tempo: a schermo spento i timer rallentano.
    if (this.unanswered > 8) this.lost();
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
    hold(false);
    this.engine.close();
    this.ctl?.close();
    this.peer?.destroy();
  }
}
