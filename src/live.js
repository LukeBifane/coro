// Ponte verso la cattura nativa dell'audio di altre app (solo Android).
import { Capacitor, registerPlugin } from '@capacitor/core';

const native = import.meta.env.VITE_TEST && window.__fakeLive
  ? window.__fakeLive
  : Capacitor.getPlatform() === 'android' ? registerPlugin('LiveAudio') : null;

export const RATE = 48000;

function decode(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function liveApps() {
  if (!native) return { supported: false, apps: [] };
  try { return await native.apps(); } catch { return { supported: false, apps: [] }; }
}

export const openApp = (id) => native.openApp({ id });

// Avvia la cattura. onaudio riceve blocchi PCM stereo a 16 bit, 48 kHz.
export async function startCapture(onaudio, onstopped) {
  const subs = await Promise.all([
    native.addListener('audio', (e) => onaudio(decode(e.d))),
    native.addListener('stopped', (e) => { off(); onstopped(e.error); }),
  ]);
  const off = () => subs.forEach((s) => s.remove());
  try { await native.start(); } catch (e) { off(); throw e; }
  return () => native.stop();
}
