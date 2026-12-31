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
const LIVE_DELAY = 1100; // ms

const LIVE_WORKLET = `
const SIZE = ${LIVE_RATE * 4};
registerProcessor('diretta', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(SIZE * 2);
    this.start = this.end = 0;
    this.pos = null; this.rate = 1; this.gain = 0; this.errs = [];
    this.port.onmessage = ({ data }) => data.pcm ? this.push(data.n, data.pcm) : this.aim(data);
  }
  push(n, pcm) {
    if (n !== this.end) this.start = n; // buco: riparto da qui
    const len = pcm.length / 2;
    for (let i = 0; i < len; i++) {
      const k = ((n + i) % SIZE) * 2;
      this.buf[k] = pcm[i * 2] / 32768; this.buf[k + 1] = pcm[i * 2 + 1] / 32768;
    }
    this.end = n + len;
    this.start = Math.max(this.start, this.end - SIZE);
  }
  aim({ n, at, jump }) {
    const want = n + (currentTime - at) * ${LIVE_RATE};
    if (this.pos === null || jump) { this.pos = want; this.rate = 1; this.errs = []; this.gain = 0; return; }
    this.errs.push(want - this.pos);
    if (this.errs.length < 5) return;
    const err = this.errs.sort((a, b) => a - b)[2];
    this.errs = [];
    if (Math.abs(err) > ${LIVE_RATE} * ${HARD_ERR}) { this.pos += err; this.rate = 1; this.gain = 0; }
    else this.rate = Math.abs(err) < ${LIVE_RATE} * ${SOFT_ERR} ? 1 : 1 + Math.max(-${MAX_RATE}, Math.min(${MAX_RATE}, err / ${LIVE_RATE} / 4));
  }
  process(_, [[l, r]]) {
    if (this.pos === null) return true;
    const step = (this.rate * ${LIVE_RATE}) / sampleRate;
    for (let i = 0; i < l.length; i++, this.pos += step) {
      const a = Math.floor(this.pos), f = this.pos - a;
      const left = this.end - a - 2;
      if (a < this.start || left < 0) { this.gain = 0; continue; }
      // Sfumo in entrata, e in uscita se i dati stanno per finire: niente schiocchi.
      this.gain = Math.min(1, this.gain + 0.004, left / 128);
      const x = (a % SIZE) * 2, y = ((a + 1) % SIZE) * 2;
      l[i] = (this.buf[x] + (this.buf[y] - this.buf[x]) * f) * this.gain;
      if (r) r[i] = (this.buf[x + 1] + (this.buf[y + 1] - this.buf[x + 1]) * f) * this.gain;
    }
    return true;
  }
});`;

export class Engine {
  constructor(clock) {
    this.clock = clock; // () => ms, orologio condiviso della festa
    this.offsetMs = 0; // positivo = questa cassa suona prima
    this.volume = 1;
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
    if (!this.ctx) {
      // Su iPhone fa suonare anche con l'interruttore silenzioso attivo.
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx({ latencyHint: 'balanced' });
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.ctx.destination);
      this.meter = this.ctx.createAnalyser();
      this.meter.fftSize = 1024;
      this.master.connect(this.meter);
      this.wave = new Float32Array(1024);
      this.timer = setInterval(() => this.tick(), 400);
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  get blocked() {
    return !!this.ctx && this.ctx.state !== 'running';
  }

  async load(id, blob) {
    if (this.bufferId === id) return this.buffer.duration;
    const wanted = (this.wantedId = id);
    const buf = id === CLICK_ID
      ? this.makeClick()
      : await this.ctx.decodeAudioData(await blob.arrayBuffer());
    // Nel frattempo potrebbe essere stato scelto un altro brano.
    if (this.wantedId !== wanted) return null;
    this.stop();
    this.buffer = buf; // ne tengo uno solo: decodificati pesano ~90 MB
    this.bufferId = id;
    this.apply();
    return buf.duration;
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
    if (!this.workletReady) {
      const url = URL.createObjectURL(new Blob([LIVE_WORKLET], { type: 'text/javascript' }));
      this.workletReady = this.ctx.audioWorklet.addModule(url);
    }
    await this.workletReady;
    if (this.live !== live) return;
    live.node = new AudioWorkletNode(this.ctx, 'diretta', { numberOfInputs: 0, outputChannelCount: [2] });
    live.node.connect(this.master);
  }

  // n: numero del primo campione. t0: istante della festa in cui è nato il campione 0.
  pushLive(n, t0, pcm) {
    const live = this.live;
    if (!live?.node) return;
    const first = live.t0 === null || Math.abs(live.t0 - t0) > 500;
    live.t0 = t0;
    live.node.port.postMessage({ n, pcm }, [pcm.buffer]);
    if (first) this.aimLive(true);
  }

  aimLive(jump = false) {
    const live = this.live;
    if (!live?.node || live.t0 === null || this.blocked) return;
    const out = Math.min(this.ctx.outputLatency || 0, 0.4);
    const n = ((this.clock() - live.t0 - LIVE_DELAY + this.offsetMs) / 1000 + out) * LIVE_RATE;
    live.node.port.postMessage({ n, at: this.ctx.currentTime, jump });
  }

  stopLive() {
    this.live?.node?.disconnect();
    this.live = null;
  }

  setVolume(v) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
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
    const out = Math.min(this.ctx.outputLatency || 0, 0.8);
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
    if (this.blocked) return;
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
    if (Math.abs(err) > HARD_ERR) return this.apply();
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
    this.ctx?.close();
  }
}
