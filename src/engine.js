// Motore audio: fa suonare il brano nel punto giusto rispetto all'orologio
// della festa, e corregge di continuo le piccole derive tra telefoni.

const LEAD = 0.08; // secondi di anticipo con cui programmo l'avvio
const HARD_ERR = 0.09; // oltre questo errore riavvio nel punto giusto
const SOFT_ERR = 0.004; // sotto questo errore non tocco nulla
const MAX_RATE = 0.004; // correzione massima di velocità (0,4%: non si sente)

export const CLICK_ID = 'click';

// Diretta: ogni campione ha un numero, e il lettore sa quale deve suonare adesso.
// Il ritardo comune lascia spazio a rete, Bluetooth e cursore Anticipo.
export const LIVE_RATE = 48000;
const LIVE_DELAY = 2000; // ms

// Lettore della diretta. Gira nell'AudioWorklet o, dove manca (iPhone su pagine
// http del Wi-Fi), in uno ScriptProcessor. Dentro non usa nulla di esterno.
class Player {
  constructor(rate, hard, soft, max) {
    Object.assign(this, { rate, hard, soft, max, size: rate * 6 });
    this.buf = new Float32Array(this.size * 2);
    this.start = this.end = 0;
    this.pos = null; this.speed = 1; this.gain = 0; this.errs = []; this.goal = null;
  }
  push(n, pcm) {
    const len = pcm.length / 2;
    if (n < this.end - this.size || n > this.end + this.size || this.end === 0) this.start = n;
    // Pezzo perso: lo lascio vuoto, senza buttare quello che è già arrivato.
    else for (let i = this.end; i < n; i++) { const k = (i % this.size) * 2; this.buf[k] = this.buf[k + 1] = 0; }
    for (let i = 0; i < len; i++) {
      const k = ((n + i) % this.size) * 2;
      this.buf[k] = pcm[i * 2] / 32768; this.buf[k + 1] = pcm[i * 2 + 1] / 32768;
    }
    this.end = Math.max(n + len, this.start === n ? 0 : this.end);
    this.start = Math.max(this.start, this.end - this.size);
  }
  steer(time) {
    const { n, at, jump } = this.goal;
    this.goal = null;
    const want = n + (time - at) * this.rate;
    if (this.pos === null || jump) { this.pos = want; this.speed = 1; this.errs = []; this.gain = 0; return; }
    this.errs.push(want - this.pos);
    if (this.errs.length < 5) return;
    const err = this.errs.sort((a, b) => a - b)[2];
    this.errs = [];
    if (Math.abs(err) > this.rate * this.hard) { this.pos += err; this.speed = 1; this.gain = 0; }
    else this.speed = Math.abs(err) < this.rate * this.soft ? 1 : 1 + Math.max(-this.max, Math.min(this.max, err / this.rate / 4));
  }
  fill(l, r, time, outRate) {
    if (this.goal) this.steer(time);
    if (this.pos === null) { l.fill(0); r.fill(0); return; }
    const step = (this.speed * this.rate) / outRate, size = this.size, buf = this.buf;
    for (let i = 0; i < l.length; i++, this.pos += step) {
      const a = Math.floor(this.pos), f = this.pos - a, left = this.end - a - 2;
      if (a < this.start || left < 0) { this.gain = 0; l[i] = r[i] = 0; continue; }
      // Sfumo in entrata, e in uscita se i dati stanno per finire: niente schiocchi.
      this.gain = Math.min(1, this.gain + 0.004, left / 128);
      const x = (a % size) * 2, y = ((a + 1) % size) * 2;
      l[i] = (buf[x] + (buf[y] - buf[x]) * f) * this.gain;
      r[i] = (buf[x + 1] + (buf[y + 1] - buf[x + 1]) * f) * this.gain;
    }
  }
}
const PLAYER_ARGS = [LIVE_RATE, HARD_ERR, SOFT_ERR, MAX_RATE];
const LIVE_WORKLET = `const Player = ${Player.toString()};
registerProcessor('diretta', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.p = new Player(${PLAYER_ARGS});
    this.port.onmessage = ({ data }) => { if (data.pcm) this.p.push(data.n, data.pcm); else this.p.goal = data; };
  }
  process(_, [[l, r]]) { this.p.fill(l, r || l, currentTime, sampleRate); return true; }
});`;

export class Engine {
  constructor(clock) {
    this.clock = clock; // () => ms, orologio condiviso della festa
    this.offsetMs = 0; // positivo = questa cassa suona prima
    this.volume = 1;
    this.muted = false;
    this.pocket = null;
    this.target = { id: null, playing: false, pos: 0, at: 0 };
    this.buffer = null;
    this.bufferId = null;
    this.src = null;
    this.errors = [];
    this.lastError = 0;
    this.onended = null;
  }

  // Va chiamata dentro un tocco dell'utente, altrimenti iOS blocca l'audio.
  async unlock() {
    if (!this.ctx) this.build();
    if (!this.timer) this.timer = setInterval(() => this.tick(), 400);
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  build() {
    // Su iPhone fa suonare anche con l'interruttore silenzioso attivo.
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx({ latencyHint: 'balanced' });
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.meter = this.ctx.createAnalyser();
    this.meter.fftSize = 1024;
    this.master.connect(this.meter);
    this.wave = new Float32Array(1024);
    this.workletReady = null;
    this.latency = null;
    this.stuck = 0;
    this.route();
  }

  // Uscita: diretta, oppure attraverso un elemento audio. Il secondo modo può
  // far continuare la musica su iPhone anche a schermo spento.
  route() {
    if (!this.pocket) { this.master.connect(this.ctx.destination); return; }
    const out = this.ctx.createMediaStreamDestination();
    this.master.connect(out);
    this.pocket.srcObject = out.stream;
    this.pocket.play().catch(() => {});
  }

  // Da chiamare dentro un tocco.
  setPocket(on) {
    if (on === !!this.pocket) return;
    this.pocket?.pause();
    this.pocket = on ? new Audio() : null;
    return this.restart();
  }

  // Rifà da capo l'uscita audio. Serve quando il telefono cambia cassa e il
  // browser resta collegato a quella vecchia, cioè muto.
  async restart() {
    const old = this.ctx, live = !!this.live;
    this.stop();
    this.stopLive();
    this.build();
    old?.close().catch(() => {});
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    if (live) await this.startLive();
    this.apply();
  }

  // Ritardo dell'uscita (il Bluetooth pesa). Il valore che dà il browser salta:
  // lo ammorbidisco, altrimenti ogni salto si sente come un taglio.
  outDelay() {
    const now = Math.min(this.ctx.outputLatency || 0, 0.6);
    if (this.latency === null || Math.abs(now - this.latency) > 0.25) this.latency = now;
    else this.latency += (now - this.latency) * 0.1;
    return this.latency;
  }

  get blocked() {
    return !!this.ctx && this.ctx.state !== 'running';
  }

  async load(id, blob) {
    if (this.bufferId === id) return this.buffer.duration;
    const wanted = (this.wantedId = id);
    const buf = id === CLICK_ID
      ? this.makeClick()
      : await this.decode(await blob.arrayBuffer());
    // Nel frattempo potrebbe essere stato scelto un altro brano.
    if (this.wantedId !== wanted) return null;
    this.stop();
    this.buffer = buf; // ne tengo uno solo: decodificati pesano ~90 MB
    this.bufferId = id;
    this.apply();
    return buf.duration;
  }

  // Con le funzioni di ritorno, perché i Safari più vecchi non danno una promessa.
  decode(data) {
    return new Promise((ok, no) => this.ctx.decodeAudioData(data, ok, no)?.catch?.(no));
  }

  setTarget(t) {
    this.target = t;
    this.apply();
  }

  setOffset(ms) {
    this.offsetMs = ms;
    if (this.src) this.apply();
    this.aimLive(true);
  }

  // Volume del suono in uscita adesso, da 0 a 1: muove la grafica.
  level() {
    if (!this.meter || !this.meter.getFloatTimeDomainData) return 0;
    this.meter.getFloatTimeDomainData(this.wave);
    let sum = 0;
    for (const v of this.wave) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.wave.length) * 3);
  }

  async startLive() {
    if (this.live) return;
    const live = (this.live = { t0: null, node: null });
    this.stop();
    if (this.ctx.audioWorklet) {
      if (!this.workletReady) {
        const url = URL.createObjectURL(new Blob([LIVE_WORKLET], { type: 'text/javascript' }));
        this.workletReady = this.ctx.audioWorklet.addModule(url);
      }
      await this.workletReady;
      if (this.live !== live) return;
      live.node = new AudioWorkletNode(this.ctx, 'diretta', { numberOfInputs: 0, outputChannelCount: [2] });
      live.push = (n, pcm) => live.node.port.postMessage({ n, pcm }, [pcm.buffer]);
      live.aim = (goal) => live.node.port.postMessage(goal);
    } else {
      const player = new Player(...PLAYER_ARGS);
      live.node = this.ctx.createScriptProcessor(2048, 1, 2);
      live.node.onaudioprocess = (e) => {
        const o = e.outputBuffer;
        player.fill(o.getChannelData(0), o.getChannelData(1), e.playbackTime || this.ctx.currentTime, o.sampleRate);
      };
      live.push = (n, pcm) => player.push(n, pcm);
      live.aim = (goal) => { player.goal = goal; };
    }
    live.node.connect(this.master);
  }

  // n: numero del primo campione. t0: istante della festa in cui è nato il campione 0.
  pushLive(n, t0, pcm) {
    const live = this.live;
    this.lastPush = performance.now();
    if (!live?.node) return;
    const first = live.t0 === null || Math.abs(live.t0 - t0) > 500;
    live.t0 = t0;
    live.push(n, pcm);
    if (first) this.aimLive(true);
  }

  aimLive(jump = false) {
    const live = this.live;
    if (!live?.node || live.t0 === null || this.blocked) return;
    const out = this.outDelay();
    const n = ((this.clock() - live.t0 - LIVE_DELAY + this.offsetMs) / 1000 + out) * LIVE_RATE;
    live.aim({ n, at: this.ctx.currentTime, jump });
  }

  stopLive() {
    const node = this.live?.node;
    if (node) { node.onaudioprocess = null; node.disconnect(); }
    this.live = null;
  }

  setVolume(v) {
    this.volume = v;
    this.fade();
  }

  setMuted(on) {
    this.muted = on;
    this.fade();
  }

  fade() {
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.03);
  }

  // Punto del brano previsto adesso, senza ritardi (per la barra).
  position() {
    const t = this.target;
    if (!t.playing) return t.pos;
    return Math.max(0, t.pos + (this.clock() - t.at) / 1000);
  }

  // Punto del brano da mandare adesso alla cassa perché si senta a tempo.
  wanted() {
    const t = this.target;
    const out = this.outDelay();
    return t.pos + (this.clock() - t.at + this.offsetMs) / 1000 + out;
  }

  actual() {
    const a = this.anchor;
    return a.pos + (this.ctx.currentTime - a.ctx) * a.rate;
  }

  apply() {
    this.stop();
    const t = this.target;
    if (!this.ctx || this.live || !t.playing || this.bufferId !== t.id || this.blocked) return;
    const loop = t.id === CLICK_ID;
    let when = this.ctx.currentTime + LEAD;
    let pos = this.wanted() + LEAD;
    if (pos < 0) { when -= pos; pos = 0; }
    if (!loop && pos >= this.buffer.duration) return;

    const src = this.ctx.createBufferSource();
    const fade = this.ctx.createGain();
    src.buffer = this.buffer;
    src.loop = loop;
    fade.gain.setValueAtTime(0, when);
    fade.gain.linearRampToValueAtTime(1, when + 0.004);
    src.connect(fade).connect(this.master);
    src.start(when, loop ? pos % this.buffer.duration : pos);
    src.onended = () => {
      if (this.src !== src) return;
      this.src = null;
      this.onended?.(t.id);
    };
    this.src = src;
    this.anchor = { ctx: when, pos, rate: 1 };
    this.errors = [];
  }

  stop() {
    const s = this.src;
    this.src = null;
    if (s) { s.onended = null; try { s.stop(); } catch {} s.disconnect(); }
  }

  tick() {
    if (this.blocked) { this.ctx.resume().catch(() => {}); return; }
    // Il browser dice che suona, ma il suo orologio è fermo: uscita bloccata.
    this.stuck = this.ctx.currentTime === this.lastTime ? this.stuck + 1 : 0;
    this.lastTime = this.ctx.currentTime;
    if (this.stuck >= 4) { this.stuck = 0; this.restart().catch(() => {}); return; }
    if (this.live) return this.aimLive();
    if (!this.src) {
      // Audio tornato dopo un'interruzione (telefonata, app in pausa).
      if (this.target.playing && this.bufferId === this.target.id) {
        if (this.bufferId === CLICK_ID || this.wanted() < this.buffer.duration - 0.2) this.apply();
      }
      return;
    }
    if (this.ctx.currentTime < this.anchor.ctx) return;
    this.errors.push(this.wanted() - this.actual());
    if (this.errors.length < 5) return;
    const err = [...this.errors].sort((a, b) => a - b)[2]; // mediana
    this.errors = [];
    this.lastError = err;
    // Riparto solo se l'errore si conferma: un singolo sbalzo passa da solo.
    this.far = Math.abs(err) > HARD_ERR ? (this.far || 0) + 1 : 0;
    if (this.far >= 2 || Math.abs(err) > 0.4) { this.far = 0; return this.apply(); }
    const rate = Math.abs(err) < SOFT_ERR
      ? 1
      : 1 + Math.max(-MAX_RATE, Math.min(MAX_RATE, err / 4));
    if (rate !== this.anchor.rate) {
      this.anchor = { pos: this.actual(), ctx: this.ctx.currentTime, rate };
      this.src.playbackRate.value = rate;
    }
  }

  // Un colpo secco ogni secondo, più acuto ogni quattro: serve per allineare.
  makeClick() {
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, sr * 4, sr);
    const d = buf.getChannelData(0);
    for (let b = 0; b < 4; b++) {
      const f = b === 0 ? 1600 : 1000;
      for (let i = 0; i < sr * 0.05; i++) {
        d[b * sr + i] = 0.8 * Math.sin((2 * Math.PI * f * i) / sr) * Math.exp(-i / (sr * 0.009));
      }
    }
    return buf;
  }

  close() {
    this.stop();
    this.stopLive();
    clearInterval(this.timer);
    this.pocket?.pause();
    this.ctx?.close();
  }
}
