import '@fontsource-variable/unbounded';
import '@fontsource-variable/hanken-grotesk';
import './style.css';
import { Host, Guest, CODE_LEN } from './party.js';
import { PORT, canHost, codeIp } from './lan.js';
import { isIphone, letSleep, stayAwake } from './awake.js';
import { CLICK_ID } from './engine.js';
import { liveApps, openApp } from './live.js';
import { Field, HUES } from './field.js';
import qrcode from 'qrcode-generator';
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';

// Chi non ha l'app entra da qui: il codice della festa viaggia dopo il #.
const SITE = Capacitor.isNativePlatform() ? 'https://lukebifane.github.io/coro/' : location.origin + location.pathname;
const invited = () => (/^#([A-Z2-9]{6})$/i.exec(location.hash)?.[1] || '').toUpperCase();

const app = document.getElementById('app');
const picker = document.getElementById('files');
const $ = (s) => app.querySelector(s);
let party = null;
let ticker = null;
let live = { supported: false, apps: [] };
liveApps().then((l) => { live = l; });

const store = {
  get(k, d) { try { return localStorage.getItem('coro.' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('coro.' + k, v); } catch {} },
};
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const text = (el, s) => { if (el && el.textContent !== s) el.textContent = s; };

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !party) return;
  stayAwake();
  party.engine.unlock().catch(() => {});
});

function explain(e) {
  const type = e?.type || e?.message;
  if (type === 'noip') return 'Collega questo telefono al Wi-Fi, oppure accendi il suo hotspot e fai collegare gli altri a quello.';
  if (type === 'port') return 'C’è già una festa aperta su questo telefono. Chiudi del tutto Coro e riaprilo.';
  if (type === 'unreachable-lan') return 'Non raggiungo la festa. Controlla il codice e che questo telefono sia sullo stesso Wi-Fi di chi l’ha creata. Se non basta, chi l’ha creata può accendere l’hotspot e rifarla.';
  if (type === 'peer-unavailable') return 'Non trovo nessuna festa con questo codice. Controlla che sia giusto e che la festa sia ancora aperta.';
  if (type === 'unreachable') return 'Ho trovato la festa ma non riesco a collegarmi. Mettete i telefoni sullo stesso Wi-Fi e riprovate.';
  if (type === 'network' || type === 'server-error' || type === 'socket-error') return 'Manca la connessione a internet: serve per far trovare i telefoni tra loro.';
  return 'Collegamento non riuscito. Riprova.';
}

const hue = (i) => HUES[i % HUES.length];
const html = (s) => { const t = document.createElement('template'); t.innerHTML = s.trim(); return t.content.firstChild; };

function home(error = '') {
  document.querySelector('.dark')?.remove();
  Field.paused = false;
  clearInterval(ticker);
  party = null;
  letSleep();
  app.className = 'home';
  const inv = invited();
  app.innerHTML = `
    <header class="stage"><canvas aria-hidden="true"></canvas><h1>Coro</h1><p class="tag">Casse di marche diverse, una sola musica.</p></header>
    <div class="stack">
      <label class="field"><span>Nome della cassa collegata a questo telefono</span>
        <input id="name" maxlength="24" placeholder="Per esempio JBL" autocomplete="off"></label>
      <p class="error" role="alert"></p>
      <button class="go" id="create" ${inv ? 'hidden' : ''}>Crea la festa</button>
    </div>
    <form class="last" id="join">
      <div class="${inv ? 'joinbig' : 'row'}"><label class="field" style="flex:1"><span>${inv ? 'Codice della festa' : 'Hai un codice?'}</span>
        <input id="code" maxlength="${CODE_LEN}" placeholder="------" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>
      <button class="${inv ? 'go' : 'ghost'}" type="submit">${inv ? 'Entra nella festa' : 'Entra'}</button></div>
    </form>`;
  const cv = $('canvas');
  new Field(cv, () => {
    const w = cv.clientWidth, h = cv.clientHeight;
    return [[0.2, 0.42, 24], [0.56, 0.26, 46], [0.86, 0.52, 30]].map(([x, y, r], i) => ({ x: x * w, y: y * h, r, hue: hue(i), on: true }));
  }, () => { const b = (performance.now() / 520) % 1; return 0.22 + 0.4 * Math.exp(-b * 6); });
  $('#name').value = store.get('name', '');
  $('#code').value = inv;
  $('.error').textContent = error;
  const start = async (label, make) => {
    stayAwake(); // dentro il tocco, altrimenti l'iPhone lo rifiuta
    const name = $('#name').value.trim() || 'Cassa';
    store.set('name', name);
    const btns = [...app.querySelectorAll('button')];
    btns.forEach((b) => (b.disabled = true));
    $('.error').textContent = '';
    const old = label.textContent;
    label.textContent = 'Mi collego…';
    try { await make(name, { offset: Number(store.get('offset', 0)) || 0 }); }
    catch (e) {
      party = null;
      btns.forEach((b) => (b.disabled = false));
      label.textContent = old;
      $('.error').textContent = explain(e);
    }
  };
  $('#create').onclick = (e) => start(e.currentTarget, async (name, s) => {
    const h = new Host(name, s, () => party === h && drawHost());
    await h.open();
    party = h;
    hostView();
  });
  $('#join').onsubmit = (e) => {
    e.preventDefault();
    const code = $('#code').value.trim().toUpperCase();
    if (code.length !== CODE_LEN) { $('.error').textContent = `Il codice ha ${CODE_LEN} caratteri.`; return; }
    // Dal sito (https) il browser non può parlare con il Wi-Fi: apro la pagina
    // servita direttamente dal telefono che ha creato la festa.
    const ip = codeIp(code);
    if (ip && location.protocol === 'https:' && !Capacitor.isNativePlatform()) {
      location.href = `http://${ip}:${PORT}/#${code}`;
      return;
    }
    start($('#join button'), async (name, s) => {
      const g = new Guest(name, s, () => party === g && drawGuest());
      await g.open(code);
      party = g;
      if (inv) history.replaceState(null, '', location.pathname);
      guestView();
    });
  };
}

const ICON = {
  prev: '<svg viewBox="0 0 24 24"><path d="M6 5h3v14H6zM20 5v14L10 12z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M15 5h3v14h-3zM4 5v14l10-7z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
};


// Posizioni delle casse nella scena, in proporzione alla sua misura.
function places(n) {
  if (n === 1) return [[0.5, 0.52]];
  if (n === 2) return [[0.27, 0.52], [0.73, 0.52]];
  if (n === 3) return [[0.18, 0.6], [0.5, 0.41], [0.82, 0.6]];
  return Array.from({ length: n }, (_, i) => [0.15 + (0.7 * i) / (n - 1), i % 2 ? 0.63 : 0.38]);
}

const devices = (h) => [
  { id: 'me', me: true, name: h.name, hue: 0, offset: h.engine.offsetMs, volume: h.engine.volume, muted: h.engine.muted },
  ...h.guests.values(),
];

function status(h, d) {
  if (d.muted) return 'muta';
  if (d.me) return h.live && !h.live.here ? 'muto per ora' : 'questo telefono';
  if (d.blocked) return 'da riattivare';
  if (d.failed) return 'non legge il brano';
  if (d.weak && h.live) return 'segnale debole';
  if (d.progress != null && !h.live) return `riceve ${d.progress}%`;
  return 'collegata';
}

let tab = 'app';

function hostView() {
  tab = live.supported ? 'app' : 'mine';
  app.className = 'host';
  app.innerHTML = `
    <button class="wake" id="wake" hidden>Audio in pausa. Tocca per riattivarlo</button>
    <header class="stage"><canvas aria-hidden="true"></canvas>
      <div class="top row between"><div><span class="small" id="codelabel">Codice della festa</span><br><button class="code" id="partycode" aria-label="Copia il codice"></button></div>
        <button class="ghost" id="leave">Chiudi</button></div>
      <div id="spots"></div>
      <div class="foot row between"><p id="hint" aria-live="polite"></p><button class="ghost" id="cal" aria-pressed="false">Allinea</button><button class="ghost" id="invite">Invita</button></div>
    </header>
    <div class="tabs" role="tablist" ${live.supported ? '' : 'hidden'}>
      <button role="tab" data-tab="app">Da un’app</button><button role="tab" data-tab="mine">I miei brani</button></div>
    <section class="panel stack" id="p-app">
      <div id="off" class="stack"><h2>Spotify, YouTube Music e altre</h2>
        <p>Quello che suona su questo telefono va in diretta su tutte le casse. Android ti chiederà di condividere lo schermo: Coro usa solo l’audio.</p>
        <button class="go" id="golive">Vai in diretta</button>
</div>
      <div id="on" class="stack" hidden><div class="live"><i></i><h2>Sei in diretta</h2></div>
        <p id="livehint" aria-live="polite"></p>
        <p id="here" class="here" aria-live="polite"></p>
        <div class="apps" id="apps"></div>
        <p class="small">Puoi lasciare Spotify in primo piano. Per spegnere lo schermo metti il telefono a faccia in giù o in tasca, senza premere il tasto di accensione.</p>
        <button class="ghost" data-dark>Schermo nero</button>
        <button class="go" id="endlive">Ferma la diretta</button></div>
      <p class="error" data-err role="alert"></p>
    </section>
    <section class="panel docked stack" id="p-mine">
      <div class="row between"><h2>I miei brani</h2><button class="ghost" id="add">Aggiungi</button></div>
      <p class="error" data-err role="alert"></p>
      <p id="busy" hidden>Ferma la diretta per suonare i tuoi brani.</p>
      <p id="empty">Scegli i file audio salvati sul telefono. Gli altri li ricevono da qui, non devono averli.</p>
      <ul class="list" id="tracks"></ul>
      <button class="ghost" data-dark>Schermo nero</button>
      <div class="dock" id="dock"><div>
        <div class="row between"><span class="cut" id="now" style="font-weight:700"></span><span class="time" id="time"></span></div>
        <input type="range" id="seek" min="0" max="1000" value="0" aria-label="Posizione nel brano">
        <div class="row ctrl"><button id="prev" aria-label="Brano precedente">${ICON.prev}</button>
          <button id="go" class="play" aria-label="Riproduci">${ICON.play}</button>
          <button id="next" aria-label="Brano successivo">${ICON.next}</button></div>
      </div></div>
    </section>
    <dialog id="sheet"></dialog>`;
  const code = $('#partycode');
  code.textContent = party.code;
  code.onclick = async () => {
    try { await navigator.clipboard.writeText(party.code); text($('#codelabel'), 'Codice copiato'); } catch { return; }
    setTimeout(() => text($('#codelabel'), 'Codice della festa'), 1800);
  };
  $('#leave').onclick = () => { if (confirm('Chiudere la festa? La musica si ferma su tutte le casse.')) { party.close(); home(); } };
  $('#wake').onclick = async () => { await party.engine.unlock(); drawHost(); };
  $('#invite').onclick = openInvite;
  $('#cal').onclick = () => party.calibrate(!party.calibrating);
  app.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; drawHost(); }));
  app.querySelectorAll('[data-dark]').forEach((b) => (b.onclick = goDark));
  $('#golive').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    await party.startLive();
    b.disabled = false;
  };
  $('#endlive').onclick = () => party.stopLive();
  $('#apps').replaceChildren(...live.apps.map((a) => {
    const b = html('<button class="ghost"></button>');
    b.textContent = `Apri ${a.name}`;
    b.onclick = () => openApp(a.id).catch(() => b.remove());
    return b;
  }));
  $('#add').onclick = () => picker.click();
  $('#prev').onclick = () => (party.engine.position() > 3 ? party.seek(0) : party.step(-1));
  $('#next').onclick = () => party.step(1);
  $('#go').onclick = () => { if (party.calibrating) party.halt(); party.toggle(); };
  const seek = $('#seek');
  seek.oninput = () => { seek.dataset.drag = '1'; fill(seek); };
  seek.onchange = () => { delete seek.dataset.drag; party.seek((seek.value / 1000) * party.duration); };

  const cv = $('canvas');
  new Field(cv, () => {
    const h = party;
    if (!h?.guests) return [];
    const ds = devices(h), w = cv.clientWidth, ht = cv.clientHeight, r = ds.length < 3 ? 40 : ds.length === 3 ? 34 : 25;
    const on = !!h.live || h.engine.target.playing;
    return places(ds.length).map(([x, y], i) => ({ x: x * w, y: y * ht, r, hue: hue(ds[i].hue), on: on && !ds[i].muted && !(ds[i].me && h.live && !h.live.here) }));
  }, () => party?.level?.() ?? 0);
  drawHost();
  ticker = setInterval(drawTime, 250);
}

picker.onchange = () => {
  const skipped = party?.addFiles?.([...picker.files]) || [];
  picker.value = '';
  if (skipped.length) party.error = `Troppo grandi o vuoti, saltati: ${skipped.join(', ')}`;
  if (skipped.length) drawHost();
};

const fill = (r) => r.style.setProperty('--p', `${((r.value - r.min) / (r.max - r.min)) * 100}%`);

function slider(label, min, max, step, value, show, oninput, onchange) {
  const row = html('<label class="slide"><span></span><output></output><input type="range"></label>');
  const [s, o, r] = row.children;
  s.textContent = label;
  Object.assign(r, { min, max, step });
  const paint = () => { o.textContent = show(+r.value); fill(r); };
  r.value = value;
  paint();
  r.oninput = () => { r.dataset.drag = '1'; paint(); oninput?.(+r.value); };
  r.onchange = () => { delete r.dataset.drag; onchange?.(+r.value); };
  row.put = (v) => { if (!r.dataset.drag && +r.value !== v) { r.value = v; paint(); } };
  row.nudge = (d) => { r.value = +r.value + d; paint(); onchange?.(+r.value); };
  return row;
}

const early = (v) => (v === 0 ? 'nessuna correzione' : `${Math.abs(v)} ms ${v > 0 ? 'prima' : 'dopo'}`);

// Cursore dei tempi con due pulsanti: "prima" se la cassa è in ritardo, "dopo" se anticipa.
function timing(value, onchange) {
  const row = slider('Quando suona', -600, 600, 5, value, early, null, onchange);
  const btns = html('<div class="nudge"><button class="ghost" type="button">Dopo</button><button class="ghost" type="button">Prima</button></div>');
  btns.children[0].onclick = () => row.nudge(-10);
  btns.children[1].onclick = () => row.nudge(10);
  return [row, btns];
}

function openSheet(id) {
  const h = party, d = devices(h).find((x) => x.id === id), sheet = $('#sheet');
  if (!d) return;
  sheet.dataset.id = id;
  sheet.style.setProperty('--hue', hue(d.hue));
  sheet.setAttribute('aria-label', d.name);
  const top = html('<div class="row between"><h2 class="cut"></h2><button class="ghost">Fatto</button></div>');
  top.children[0].textContent = d.name;
  top.children[1].onclick = () => sheet.close();
  const quiet = html('<div class="nudge"><button class="ghost" type="button"></button><button class="ghost" type="button"></button></div>');
  sheet.paint = () => {
    const m = h.isMuted(id);
    quiet.children[0].setAttribute('aria-pressed', m);
    quiet.children[0].textContent = m ? 'Riattiva' : 'Muta';
    quiet.children[1].textContent = h.isSolo(id) ? 'Riattiva tutte' : 'Solo questa';
    quiet.children[1].hidden = !h.guests.size;
  };
  quiet.children[0].onclick = () => h.mute(id, !h.isMuted(id));
  quiet.children[1].onclick = () => h.solo(id);
  sheet.paint();
  const vol = slider('Volume', 0, 100, 1, Math.round(d.volume * 100), (v) => `${v}%`, (v) => {
    if (d.me) h.engine.setVolume(v / 100); else h.setGuest(id, 'volume', v / 100);
  });
  const [time, btns] = timing(d.offset, (v) => {
    if (d.me) { h.engine.setOffset(v); store.set('offset', v); } else h.setGuest(id, 'offset', v);
  });
  const note = html('<p class="small">Se senti questa cassa in ritardo rispetto alle altre, tocca Prima.</p>');
  const box = html('<div class="stack"></div>');
  box.append(top, quiet, vol, time, btns, note);
  sheet.replaceChildren(box);
  sheet.time = time;
  sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };
  sheet.showModal();
}

function openInvite() {
  const sheet = $('#sheet'), link = party.link || `${SITE}#${party.code}`;
  sheet.dataset.id = 'invite';
  sheet.setAttribute('aria-label', 'Invita');
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  const box = html(`<div class="stack"><div class="row between"><h2>Inquadra per entrare</h2><button class="ghost">Fatto</button></div>
    <div class="qr" role="img" aria-label="QR della festa">${qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true })}</div>
    <p>${party.link ? 'Prima collegatevi allo stesso Wi-Fi di questo telefono. ' : ''}Si apre nel browser, anche su iPhone, senza installare niente. Codice: <b></b></p>
    <button class="go">Condividi il link</button></div>`);
  box.querySelector('b').textContent = party.code;
  const [done, share] = box.querySelectorAll('button');
  done.onclick = () => sheet.close();
  share.onclick = async () => {
    try { await Share.share({ title: 'Coro', text: 'Entra nella festa con la tua cassa', url: link }); }
    catch (e) {
      if (/cancel|abort/i.test(`${e?.name} ${e?.message}`)) return;
      try { await navigator.clipboard.writeText(link); share.textContent = 'Link copiato'; } catch { share.textContent = link; }
    }
  };
  sheet.replaceChildren(box);
  sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };
  sheet.showModal();
}

function drawHost() {
  const h = party;
  if (!$('#spots')) return;
  const cal = h.calibrating;
  const ds = devices(h);
  $('#wake').hidden = !h.engine.blocked || !!h.live;
  $('#cal').setAttribute('aria-pressed', cal);
  $('#cal').hidden = !!h.live || !h.guests.size;
  text($('#cal'), cal ? 'Fine' : 'Allinea');
  text($('#hint'), cal ? 'Una cassa è in ritardo? Toccala e scegli Prima.'
    : !h.guests.size ? 'Tocca Invita: gli altri inquadrano il QR ed entrano.'
    : h.live ? '' : 'Tocca una cassa per regolarla.');

  const box = $('#spots'), pos = places(ds.length), r = ds.length < 3 ? 40 : ds.length === 3 ? 34 : 25;
  for (const b of [...box.children]) if (!ds.some((d) => d.id === b.dataset.id)) b.remove();
  ds.forEach((d, i) => {
    let b = [...box.children].find((x) => x.dataset.id === d.id);
    if (!b) {
      b = html('<button class="spot"><b class="cut"></b><small class="cut"></small></button>');
      b.dataset.id = d.id;
      b.onclick = () => openSheet(d.id);
      box.append(b);
    }
    b.style.left = `${pos[i][0] * 100}%`;
    b.style.top = `calc(${pos[i][1] * 100}% + 22px)`;
    b.style.height = `${r * 2 + 52}px`;
    b.classList.toggle('warn', !!(d.blocked || d.failed));
    text(b.children[0], d.name);
    text(b.children[1], status(h, d));
  });
  const sheet = $('#sheet');
  if (sheet.open) {
    const d = ds.find((x) => x.id === sheet.dataset.id);
    if (d) { sheet.time.put(d.offset); sheet.paint(); } else if (sheet.dataset.id !== 'invite') sheet.close();
  }

  app.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === tab));
  $('#p-app').hidden = tab !== 'app';
  $('#p-mine').hidden = tab !== 'mine';
  $('#off').hidden = !!h.live;
  $('#on').hidden = !h.live;
  $('#busy').hidden = !h.live;
  $('#dock').hidden = !!h.live || (!h.tracks.length && !cal);
  app.querySelectorAll('[data-err]').forEach((e) => text(e, h.error || ''));
  $('#empty').hidden = h.tracks.length > 0 || !!h.live;

  const key = h.tracks.map((t) => t.id).join() + '|' + h.current + '|' + !!h.live;
  const tl = $('#tracks');
  if (tl.dataset.key !== key) {
    tl.dataset.key = key;
    tl.replaceChildren(...h.tracks.map((t) => {
      const li = html('<li class="track"><button class="name cut"></button><button class="plain">Togli</button></li>');
      li.classList.toggle('on', t.id === h.current);
      const [b, x] = li.children;
      b.textContent = t.name;
      b.disabled = !!h.live;
      b.onclick = () => h.play(t.id);
      x.setAttribute('aria-label', `Togli ${t.name}`);
      x.onclick = () => h.removeTrack(t.id);
      return li;
    }));
  }
  const tr = h.tracks.find((t) => t.id === h.current);
  text($('#now'), cal ? 'Allineamento in corso' : h.loading ? 'Aspetto che tutti siano pronti…' : tr ? tr.name : 'Scegli un brano');
  const go = $('#go');
  const on = h.engine.target.playing && !cal;
  if (go.dataset.on !== String(on)) { go.dataset.on = on; go.innerHTML = on ? ICON.pause : ICON.play; go.setAttribute('aria-label', on ? 'Pausa' : 'Riproduci'); }
  go.disabled = h.loading || !h.tracks.length;
  $('#prev').disabled = $('#next').disabled = $('#seek').disabled = !tr;
  drawTime();
}

function drawTime() {
  if (!(party instanceof Host) || !$('#time')) return;
  const real = party.current && !party.calibrating;
  const p = real ? Math.min(party.engine.position(), party.duration) : 0;
  text($('#time'), real ? `${fmt(p)} di ${fmt(party.duration)}` : '');
  const s = $('#seek');
  if (!s.dataset.drag) { s.value = real && party.duration ? (p / party.duration) * 1000 : 0; fill(s); }
  $('#wake').hidden = !party.engine.blocked || !!party.live;
  if (party.live) {
    text($('#livehint'), party.liveSilent
      ? 'Non sento musica. Premi play nella tua app. Se sta già suonando, quell’app non permette la diretta (per esempio SoundCloud).'
      : 'Fai partire la musica nella tua app: arriva alle casse dopo circa due secondi.');
    text($('#here'), party.live.here ? 'Suona anche la cassa di questo telefono.'
      : 'Per far suonare anche la cassa di questo telefono, chiudi del tutto l’app di musica e riaprila adesso.');
  }
}

// Schermo tutto nero: su OLED è quasi come spento, ma il telefono resta sveglio.
function goDark() {
  const d = html('<button class="dark"><span>Tocca due volte per tornare</span></button>');
  let last = 0;
  d.onclick = () => {
    const now = Date.now();
    if (now - last < 450) { d.remove(); Field.paused = false; return; }
    last = now;
    d.classList.remove('off');
    clearTimeout(d.timer);
    d.timer = setTimeout(() => d.classList.add('off'), 2500);
  };
  d.timer = setTimeout(() => d.classList.add('off'), 2500);
  Field.paused = true;
  document.body.append(d);
}

function guestView() {
  app.className = 'guest';
  app.style.setProperty('--hue', hue(party.hue));
  app.innerHTML = `
    <button class="wake" id="wake" hidden>Audio in pausa. Tocca per riattivarlo</button>
    <header class="stage"><canvas aria-hidden="true"></canvas>
      <div class="top row between"><h2 class="cut" id="who"></h2><button class="ghost" id="leave">Esci</button></div>
      <div class="now"><p id="st" aria-live="polite"></p><strong id="now"></strong>
        <div class="keys"><button class="ghost" id="mute" aria-pressed="false">Muta</button><button class="ghost" id="tune">Regola</button><button class="ghost" id="dark">Schermo nero</button></div>
        <p class="small">${canHost ? 'Puoi spegnere lo schermo: la musica continua.' : 'Lascia aperta questa pagina e non bloccare il telefono.'}</p></div></header>
    <dialog id="sheet"></dialog>`;
  $('#leave').onclick = () => { party.close(); home(); };
  $('#wake').onclick = async () => { stayAwake(); await Promise.race([party.engine.unlock(), new Promise((r) => setTimeout(r, 700))]); if (party.engine.blocked) await party.engine.restart(); drawGuest(); };
  $('#mute').onclick = () => party.setMuted(!party.engine.muted);
  $('#dark').onclick = goDark;
  let time = null;
  $('#tune').onclick = () => {
    const sheet = $('#sheet');
    const top = html('<div class="row between"><h2 class="cut"></h2><button class="ghost">Fatto</button></div>');
    top.children[0].textContent = party.name;
    top.children[1].onclick = () => sheet.close();
    const parts = timing(party.engine.offsetMs, (v) => { party.setOffset(v); store.set('offset', v); });
    time = parts[0];
    const box = html('<div class="stack"></div>');
    box.append(top, ...parts, html('<p class="small">Se senti questa cassa in ritardo rispetto alle altre, tocca Prima. Se è in anticipo, tocca Dopo.</p>'));
    const again = html('<button class="ghost">Non si sente? Riavvia l’audio</button>');
    again.onclick = async () => { stayAwake(); await party.engine.restart(); again.textContent = 'Audio riavviato'; };
    box.append(again);
    if (isIphone) {
      const lock = html('<button class="ghost"></button>');
      const paint = () => { lock.textContent = party.engine.pocket ? 'Torna alla modalità normale' : 'Prova con lo schermo bloccato'; };
      lock.onclick = async () => {
        const on = !party.engine.pocket;
        if (on) letSleep(); else stayAwake();
        await party.engine.setPocket(on);
        paint();
      };
      paint();
      box.append(lock, html('<p class="small">Sperimentale: dopo averla attivata blocca l’iPhone. Se la musica si ferma, torna alla modalità normale e usa Schermo nero.</p>'));
    }
    sheet.replaceChildren(box);
    sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };
    sheet.showModal();
  };
  party.onoffset = (v) => { time?.put(v); store.set('offset', v); };
  const cv = $('canvas');
  new Field(cv, () => [{
    x: cv.clientWidth / 2, y: cv.clientHeight * 0.36, r: Math.min(96, cv.clientWidth * 0.22), hue: hue(party?.hue ?? 1),
    on: !party?.engine.muted && (!!party?.live || !!party?.engine.target.playing),
  }], () => party?.level?.() ?? 0);
  drawGuest();
}

function drawGuest() {
  const g = party;
  if (g.status === 'ended') return home('La festa è stata chiusa.');
  if (!$('#who')) return;
  text($('#who'), g.name);
  $('#wake').hidden = !g.engine.blocked;
  $('#mute').setAttribute('aria-pressed', g.engine.muted);
  text($('#mute'), g.engine.muted ? 'Riattiva' : 'Muta');
  const t = g.engine.target;
  const cal = t.id === CLICK_ID;
  const tr = g.tracks.find((x) => x.id === (t.id || g.wantId));
  text($('#st'), g.status === 'lost' ? 'Collegamento perso, riprovo…'
    : g.engine.muted ? 'Cassa muta'
    : g.weak ? 'Il Wi-Fi è debole, avvicinati al regista'
    : g.failed ? 'Questo telefono non riesce a riprodurre la musica'
    : g.progress != null && !g.live ? `Ricevo il brano: ${g.progress}%`
    : `Alla festa di ${g.hostName}`);
  text($('#now'), g.live ? 'In diretta' : cal ? 'Allineamento in corso' : t.id && tr ? tr.name : 'In attesa della musica');
}

addEventListener('hashchange', () => { if (!party && invited()) home(); });
home();
if (import.meta.env.VITE_TEST) window.__coro = () => party;
