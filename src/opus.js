// Diretta compressa. Il regista la attiva solo dopo aver controllato che il
// proprio telefono comprima bene; fino ad allora viaggia l'audio originale.
import { OpusDecoder } from 'opus-decoder';

export const FRAME = 960;

export async function makeDecoder() {
  const d = new OpusDecoder({ channels: 2 });
  await d.ready;
  return {
    // Restituisce PCM stereo a 16 bit, o null se il pacchetto è rovinato.
    decode(packet) {
      const { channelData: [l, r = l], samplesDecoded: n, errors } = d.decodeFrame(packet);
      if (!n || errors?.length) return null;
      const out = new Int16Array(n * 2);
      for (let i = 0; i < n; i++) {
        out[i * 2] = Math.max(-1, Math.min(1, l[i])) * 32767;
        out[i * 2 + 1] = Math.max(-1, Math.min(1, r[i])) * 32767;
      }
      return out;
    },
    free: () => d.free(),
  };
}

// Confronta originale e compresso e misura di quanti campioni è in ritardo il
// secondo. verify() dà il ritardo, null se servono altri dati, -1 se non torna.
export class OpusCheck {
  constructor(decoder) {
    this.decoder = decoder;
    this.size = 48000 * 3;
    this.a = new Float32Array(this.size);
    this.b = new Float32Array(this.size);
    this.endA = this.endB = 0;
    this.firstB = null;
    this.tries = 0;
  }

  put(buf, n, pcm) {
    for (let i = 0; i < pcm.length / 2; i++) buf[(n + i) % this.size] = (pcm[i * 2] + pcm[i * 2 + 1]) / 65536;
    return n + pcm.length / 2;
  }

  pcm(n, pcm) { this.endA = this.put(this.a, n, pcm); }

  packet(index, data) {
    const pcm = this.decoder.decode(data);
    if (!pcm) return;
    this.firstB ??= index * FRAME;
    this.endB = this.put(this.b, index * FRAME, pcm);
  }

  verify() {
    const W = 48000, MAX = 3000, end = Math.min(this.endA, this.endB) - 200, from = end - W;
    if (this.firstB === null || from - MAX < this.firstB) return null;
    const at = (buf, i) => buf[((i % this.size) + this.size) % this.size];
    const score = (lag, step) => {
      let ab = 0, aa = 0, bb = 0;
      for (let i = from; i < end; i += step) {
        const x = at(this.a, i - lag), y = at(this.b, i);
        ab += x * y; aa += x * x; bb += y * y;
      }
      return aa < 1e-3 ? 0 : ab / Math.sqrt(aa * bb + 1e-12);
    };
    let e = 0;
    for (let i = from; i < end; i += 7) e += at(this.a, i) ** 2;
    if (e / (W / 7) < 1e-5) return null; // silenzio: aspetto la musica
    let best = -1, lag = 0;
    for (let k = 0; k < MAX; k += 2) { const v = score(k, 9); if (v > best) { best = v; lag = k; } }
    for (let k = Math.max(0, lag - 3), c = lag; k <= c + 3; k++) { const v = score(k, 2); if (v > best) { best = v; lag = k; } }
    if (score(lag, 1) > 0.9) {
      // Una nota tenuta può ingannare: mi fido solo se due misure coincidono.
      const same = this.found !== undefined && Math.abs(this.found - lag) <= 1;
      this.found = lag;
      if (same) return lag;
    }
    return ++this.tries >= 8 ? -1 : null;
  }
}
