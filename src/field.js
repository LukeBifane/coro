// La scena: ogni cassa è una sorgente che lancia onde del suo colore,
// e le onde si incrociano come cerchi nell'acqua. Il volume le accende.
export const HUES = ['#ff7a59', '#ffc24b', '#6fe0b0', '#6cc4ff', '#ff9ec4', '#c9e265', '#f3a6ff', '#ffffff'];

const still = matchMedia('(prefers-reduced-motion: reduce)');

export class Field {
  // spots(): [{ x, y, r, hue, on }] in pixel; level(): 0..1
  constructor(canvas, spots, level) {
    Object.assign(this, { canvas, spots, level, g: canvas.getContext('2d'), amp: 0, rings: [], last: 0 });
    this.loop = (t) => {
      if (!canvas.isConnected) return;
      requestAnimationFrame(this.loop);
      this.draw(t);
    };
    requestAnimationFrame(this.loop);
  }

  draw(t) {
    const { canvas, g } = this;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const now = this.level();
    this.amp += (now - this.amp) * (now > this.amp ? 0.5 : 0.07);
    const calm = still.matches;
    const spots = this.spots();
    const reach = Math.hypot(w, h) * 0.62;
    const beat = calm ? 0 : t / 1000;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.globalCompositeOperation = 'screen';
    const N = 9;
    spots.forEach((s, i) => {
      g.strokeStyle = s.hue;
      for (let k = 0; k < N; k++) {
        const p = ((beat * 0.13 + k / N + i * 0.037) % 1);
        const r = s.r + p * reach;
        const fade = (1 - p) ** 2.2 * Math.min(1, p * 12);
        g.globalAlpha = fade * (s.on ? 0.3 + this.amp * 0.7 : 0.14);
        g.lineWidth = 1 + (1 - p) * (s.on ? 1.2 + this.amp * 9 : 0.6);
        g.beginPath(); g.arc(s.x, s.y, r, 0, 7); g.stroke();
      }
    });
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    for (const s of spots) {
      const swell = s.r * (1 + (s.on && !calm ? this.amp * 0.16 : 0));
      g.fillStyle = s.hue;
      g.beginPath(); g.arc(s.x, s.y, swell, 0, 7); g.fill();
      g.fillStyle = '#07282c';
      g.beginPath(); g.arc(s.x, s.y, swell * 0.56, 0, 7); g.fill();
      g.fillStyle = s.hue;
      g.beginPath(); g.arc(s.x, s.y, swell * (0.2 + (calm ? 0 : this.amp * 0.12)), 0, 7); g.fill();
    }
  }
}
