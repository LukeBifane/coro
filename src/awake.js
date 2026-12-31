// Tiene acceso lo schermo e, su iPhone, fa sentire la musica anche in modalità
// silenziosa. Nelle pagine del Wi-Fi (http) l'API ufficiale non c'è: un video
// nero e muto in ciclo ottiene lo stesso effetto.
import video from './veglia.mp4?inline';

export const isIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

let lock = null;
let el = null;

// Da chiamare dentro un tocco.
export function stayAwake() {
  if (navigator.wakeLock) navigator.wakeLock.request('screen').then((l) => { lock = l; }, () => {});
  if (!isIphone) return;
  if (!el) {
    el = document.createElement('video');
    Object.assign(el, { src: video, loop: true, playsInline: true });
    el.setAttribute('playsinline', '');
    el.style.cssText = 'position:fixed;width:1px;height:1px;opacity:.01;pointer-events:none;bottom:0;left:0';
    document.body.append(el);
  }
  el.play().catch(() => {});
}

export function letSleep() {
  lock?.release().catch(() => {});
  lock = null;
  el?.pause();
}
