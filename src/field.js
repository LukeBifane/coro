// La scena: ogni cassa è una sorgente di onde del suo colore. Dove le onde si
// incrociano i colori si mescolano e si accendono; il volume le gonfia.
export const HUES = ['#ff4b2b', '#ffc21a', '#ff3f9e', '#19c8ff', '#2fe08a', '#b77bff', '#ff8a1f', '#fff1e6'];
const MAX = 8;
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const still = matchMedia('(prefers-reduced-motion: reduce)');

const VERT = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }';
const FRAG = `
precision highp float;
uniform vec2 size; uniform float dpr, phase, amp, kick, time;
uniform vec4 src[${MAX}]; uniform vec3 col[${MAX}]; uniform int count;
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * dpr - gl_FragCoord.y) / dpr;
  float unit = size.x;
  // Un leggero tremolio, come calore sull'asfalto.
  vec2 q = p + (2. + 7. * amp) * vec2(sin(p.y * .021 + time * 1.3), cos(p.x * .023 + time * 1.1));
  vec3 c = vec3(.137, .016, .059) * (1. + .35 * amp);
  float all = 0.;
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= count) break;
    vec4 s = src[i];
    float d = length(q - s.xy), on = s.w;
    float far = exp(-d / (unit * (.26 + .22 * amp * on)));
    float w = sin(d * .115 - phase * 6.283 + float(i) * 1.7);
    float ridge = pow(.5 + .5 * w, mix(7., 2.6, amp * on));
    c += col[i] * far * (ridge * (.28 + .95 * on * (.35 + amp)) + .2 + .5 * kick * on);
    all += w * far * on;
  }
  // Interferenza: dove le creste coincidono spunta il bianco caldo.
  c += vec3(1., .85, .6) * smoothstep(.5, 1.3, abs(all)) * (.12 + .5 * amp);
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= count) break;
    vec4 s = src[i];
    float r = s.z * (1. + s.w * (.1 * amp + .16 * kick)), d = length(p - s.xy);
    float e = 1.2;
    float disc = 1. - smoothstep(r - e, r + e, d);
    float hole = 1. - smoothstep(r * .62 - e, r * .62 + e, d);
    float core = 1. - smoothstep(r * (.24 + .16 * kick * s.w) - e, r * (.24 + .16 * kick * s.w) + e, d);
    vec3 cone = mix(col[i], vec3(.137, .016, .059), hole);
    cone = mix(cone, col[i] + .25 * kick, core);
    c = mix(c, cone, disc);
  }
  // Grana fine contro le bande di colore.
  c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) * .025;
  gl_FragColor = vec4(c, 1.);
}`;

export class Field {
  // spots(): [{ x, y, r, hue, on }] in pixel; level(): 0..1
  constructor(canvas, spots, level) {
    Object.assign(this, { canvas, spots, level, amp: 0, slow: 0, kick: 0, phase: 0, last: 0 });
    this.gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' });
    if (!this.gl || !this.setup()) return; // senza WebGL resta lo sfondo piatto
    this.loop = (t) => {
      if (!canvas.isConnected) { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); return; }
      requestAnimationFrame(this.loop);
      if (!Field.paused) this.draw(t);
    };
    requestAnimationFrame(this.loop);
  }

  setup() {
    const g = this.gl, prog = g.createProgram();
    for (const [type, code] of [[g.VERTEX_SHADER, VERT], [g.FRAGMENT_SHADER, FRAG]]) {
      const sh = g.createShader(type);
      g.shaderSource(sh, code);
      g.compileShader(sh);
      if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) { console.warn(g.getShaderInfoLog(sh)); return false; }
      g.attachShader(prog, sh);
    }
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) return false;
    g.useProgram(prog);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    g.enableVertexAttribArray(0);
    g.bindAttribLocation(prog, 0, 'p');
    g.vertexAttribPointer(g.getAttribLocation(prog, 'p'), 2, g.FLOAT, false, 0, 0);
    this.u = Object.fromEntries(['size', 'dpr', 'phase', 'amp', 'kick', 'time', 'src', 'col', 'count'].map((n) => [n, g.getUniformLocation(prog, n)]));
    return true;
  }

  draw(t) {
    const { canvas, gl: g, u } = this;
    const dt = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;
    // Se il telefono fatica abbasso la definizione: la musica viene prima.
    this.pace = (this.pace || 0.016) * 0.97 + dt * 0.03;
    if (this.pace > 0.026 && t - (this.eased || 0) > 2000 && (this.sharp || 1.5) > 0.4) {
      this.sharp = (this.sharp || 1.5) * 0.65;
      this.eased = t;
    }
    const dpr = Math.min(devicePixelRatio || 1, this.sharp || 1.5);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      g.viewport(0, 0, canvas.width, canvas.height);
    }
    // amp segue il volume; kick scatta quando sale di colpo, cioè sui bassi.
    const now = Math.min(1, this.level() * 1.4);
    this.amp += (now - this.amp) * (now > this.amp ? 0.35 : 0.06);
    this.slow += (now - this.slow) * 0.04;
    this.kick = Math.max(this.kick * 0.88, Math.min(1, Math.max(0, now - this.slow) * 1.8));
    const calm = still.matches;
    if (!calm) this.phase += dt * (0.22 + this.amp * 0.75);
    const spots = this.spots().slice(0, MAX);
    const src = new Float32Array(MAX * 4), col = new Float32Array(MAX * 3);
    spots.forEach((s, i) => { src.set([s.x, s.y, s.r, s.on ? 1 : 0.12], i * 4); col.set(rgb(s.hue), i * 3); });
    g.uniform2f(u.size, w, h);
    g.uniform1f(u.dpr, dpr);
    g.uniform1f(u.phase, this.phase);
    g.uniform1f(u.amp, calm ? this.slow : this.amp);
    g.uniform1f(u.kick, calm ? 0 : this.kick);
    g.uniform1f(u.time, calm ? 0 : t / 1000);
    g.uniform4fv(u.src, src);
    g.uniform3fv(u.col, col);
    g.uniform1i(u.count, spots.length);
    g.drawArrays(g.TRIANGLES, 0, 3);
  }
}
