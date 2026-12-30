// Motore audio: fa suonare il brano nel punto giusto rispetto all'orologio
// della festa, e corregge di continuo le piccole derive tra telefoni.

const LEAD = 0.08; // secondi di anticipo con cui programmo l'avvio
const HARD_ERR = 0.09; // oltre questo errore riavvio nel punto giusto
const SOFT_ERR = 0.004; // sotto questo errore non tocco nulla
const MAX_RATE = 0.004; // correzione massima di velocità (0,4%: non si sente)

export const CLICK_ID = 'click';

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
    if (!this.ctx || !t.playing || this.bufferId !== t.id || this.blocked) return;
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
    clearInterval(this.timer);
    this.ctx?.close();
  }
}
