// Festa nel Wi-Fi: il telefono Android che la crea fa da server e gli altri si
// collegano a lui. Il codice contiene il suo indirizzo, quindi basta scriverlo.
import { Capacitor, registerPlugin } from '@capacitor/core';

const native = import.meta.env.VITE_TEST && window.__fakeLan
  ? window.__fakeLan
  : Capacitor.getPlatform() === 'android' ? registerPlugin('Lan') : null;

export const PORT = 8787;
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // senza I, O, 0, 1
export const CODE_LEN = 6;

// 30 bit: 2 per il tipo di rete, poi l'indirizzo, poi cifre casuali.
// Il tipo 3 indica le feste via internet, create da iPhone o dal sito.
const NETS = [
  { bits: 16, base: 0xc0a80000 }, // 192.168.x.x
  { bits: 24, base: 0x0a000000 }, // 10.x.x.x
  { bits: 20, base: 0xac100000 }, // 172.16-31.x.x
];
const random = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const write = (v) => Array.from({ length: CODE_LEN }, (_, i) => ABC[Math.floor(v / 32 ** (CODE_LEN - 1 - i)) % 32]).join('');

export const webCode = () => write(3 * 2 ** 28 + random(2 ** 28));

export function lanCode(ip) {
  const n = ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
  const type = NETS.findIndex(({ bits, base }) => n >= base && n < base + 2 ** bits);
  if (type < 0) return null;
  const { bits, base } = NETS[type], free = 28 - bits;
  return write(type * 2 ** 28 + (n - base) * 2 ** free + random(2 ** free));
}

// Indirizzo contenuto nel codice, o null se è una festa via internet.
export function codeIp(code) {
  const v = [...code].reduce((a, c) => a * 32 + ABC.indexOf(c), 0);
  const net = NETS[Math.floor(v / 2 ** 28)];
  if (!net) return null;
  const n = net.base + Math.floor((v % 2 ** 28) / 2 ** (28 - net.bits));
  return [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
}

export const canHost = !!native;

// Su Android tiene viva la festa anche a schermo spento.
export const hold = (on) => { native?.hold({ on }).catch(() => {}); };

function toBase64(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  return btoa(s);
}

// Lato di chi crea la festa.
export async function openServer(onconn) {
  const conns = new Map();
  await native.removeAllListeners?.();
  await native.addListener('open', ({ cid, q }) => {
    const conn = {
      cid, open: true, on(name, f) { this[`on${name}`] = f; },
      send(m) { if (this.open) native.send({ cid, text: JSON.stringify(m) }); },
      close() { native.kick({ cid }); },
    };
    conns.set(cid, conn);
    let meta = {};
    try { meta = JSON.parse(new URLSearchParams(q).get('m') || '{}'); } catch {}
    onconn(conn, meta);
  });
  await native.addListener('text', ({ cid, s }) => {
    let m;
    try { m = JSON.parse(s); } catch { return; }
    conns.get(cid)?.ondata?.(m);
  });
  await native.addListener('close', ({ cid }) => {
    const c = conns.get(cid);
    conns.delete(cid);
    if (c) { c.open = false; c.onclose?.(); }
  });
  const { ip } = await native.start();
  const code = lanCode(ip);
  if (!code) { native.stop(); throw new Error('noip'); }
  await native.setCode({ code });

  // Differenza tra l'orologio del server e quello della pagina.
  let best = null;
  for (let i = 0; i < 20; i++) {
    const a = performance.now(), { t } = await native.now(), b = performance.now();
    if (!best || b - a < best.rtt) best = { rtt: b - a, delta: t - (a + b) / 2 };
  }

  return {
    ip, code, delta: best.delta,
    link: `http://${ip}:${PORT}/#${code}`,
    broadcast: (m) => native.broadcast({ text: JSON.stringify(m) }),
    async put(id, blob) {
      const step = 384 * 1024;
      for (let o = 0; o < blob.size; o += step) {
        const d = toBase64(await blob.slice(o, o + step).arrayBuffer());
        await native.put({ id, d, first: o === 0, last: o + step >= blob.size });
      }
    },
    drop: (id) => native.drop({ id }),
    stop: () => native.stop(),
  };
}

// Lato di chi entra. onbinary riceve i blocchi della diretta.
export function joinServer(ip, code, meta, onbinary) {
  const host = `${ip}:${PORT}`;
  const ws = new WebSocket(`ws://${host}/ws?code=${code}&m=${encodeURIComponent(JSON.stringify(meta))}`);
  ws.binaryType = 'arraybuffer';
  const conn = {
    base: `http://${host}`,
    get open() { return ws.readyState === 1; },
    on(name, f) { this[`on${name}`] = f; },
    send(m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); },
    close() { ws.close(); },
  };
  ws.onmessage = ({ data }) => (typeof data === 'string' ? conn.ondata?.(JSON.parse(data)) : onbinary(data));
  ws.onclose = () => conn.onclose?.();
  return conn;
}
