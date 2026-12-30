import '@fontsource-variable/bricolage-grotesque';
import './style.css';
import { Host, Guest, CODE_LEN } from './party.js';
import { CLICK_ID } from './engine.js';

const app = document.getElementById('app');
const picker = document.getElementById('files');
const $ = (s) => app.querySelector(s);
let party = null;
let ticker = null;
let wake = null;

const store = {
  get(k, d) { try { return localStorage.getItem('coro.' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('coro.' + k, v); } catch {} },
};
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const ms = (v) => `${v > 0 ? '+' : ''}${v} ms`;
const text = (el, s) => { if (el && el.textContent !== s) el.textContent = s; };

// Nell'app lo schermo acceso è gestito dalla parte nativa; questo serve sul web.
async function keepAwake() {
  try { wake = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !party) return;
  keepAwake();
  party.engine.unlock().catch(() => {});
});

function explain(e) {
  const type = e?.type || e?.message;
  if (type === 'peer-unavailable') return 'Non trovo nessuna festa con questo codice. Controlla che sia giusto e che la festa sia ancora aperta.';
  if (type === 'unreachable') return 'Ho trovato la festa ma non riesco a collegarmi. Mettete i telefoni sullo stesso Wi-Fi e riprovate.';
  if (type === 'network' || type === 'server-error' || type === 'socket-error') return 'Manca la connessione a internet: serve per far trovare i telefoni tra loro.';
  return 'Collegamento non riuscito. Riprova.';
}

function cones() {
  // Tre casse diverse, un solo giro di onde.
  const c = (x, r) => `<rect x="${x - r - 9}" y="${140 - r * 2 - 18}" width="${r * 2 + 18}" height="${r * 2 + 18}" rx="14" fill="#1d3178" stroke="#3a51a3" stroke-width="2"/><circle cx="${x}" cy="${131 - r}" r="${r}" fill="#ffd93b"/><circle cx="${x}" cy="${131 - r}" r="${r * .62}" fill="#14245c"/><circle cx="${x}" cy="${131 - r}" r="${r * .24}" fill="#ffd93b"/>`;
  return `<svg class="cones" viewBox="0 0 320 150" aria-hidden="true">${c(50, 34)}${c(160, 54)}${c(267, 28)}</svg>`;
}

function home(error = '') {
  clearInterval(ticker);
  party = null;
  wake?.release?.().catch(() => {});
  app.className = '';
  app.innerHTML = `
    <header class="stack"><h1>Coro</h1><p>Un telefono per ogni cassa, di qualsiasi marca. La stessa musica su tutte.</p></header>
    ${cones()}
    <label class="field"><span>Che cassa è collegata a questo telefono?</span>
      <input id="name" maxlength="24" placeholder="Per esempio JBL" autocomplete="off"></label>
    <p class="error" role="alert"></p>
    <button class="main" id="create">Crea la festa</button>
    <form class="stack" id="join">
      <label class="field"><span>Oppure entra con il codice</span>
        <input id="code" maxlength="${CODE_LEN}" placeholder="Codice" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>
      <button class="alt" type="submit">Entra</button>
    </form>`;
  $('#name').value = store.get('name', '');
  $('.error').textContent = error;
  const start = async (label, make) => {
    const name = $('#name').value.trim() || 'Cassa';
    store.set('name', name);
    const btns = [...app.querySelectorAll('button')];
    btns.forEach((b) => (b.disabled = true));
    $('.error').textContent = '';
    label.dataset.old = label.textContent;
    label.textContent = 'Mi collego…';
    try { await make(name, { offset: Number(store.get('offset', 0)) || 0 }); keepAwake(); }
    catch (e) {
      party = null;
      btns.forEach((b) => (b.disabled = false));
      label.textContent = label.dataset.old;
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
    start($('#join button'), async (name, s) => {
      const g = new Guest(name, s, () => party === g && drawGuest());
      await g.open(code);
      party = g;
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

function hostView() {
  app.className = 'playing-host';
  app.innerHTML = `
    <header class="row between"><div class="stack" style="gap:6px"><span>Codice della festa</span><span class="big" id="partycode"></span></div>
      <button class="alt" id="leave">Chiudi</button></header>
    <button class="wake" id="wake" hidden>Audio in pausa. Tocca per riattivarlo</button>
    <section class="stack">
      <div class="row between"><h2>Casse</h2><button class="alt" id="cal" aria-pressed="false">Allinea</button></div>
      <p id="calhelp"></p>
      <ul class="list" id="devs"></ul>
    </section>
    <section class="stack">
      <div class="row between"><h2>Musica</h2><button class="alt" id="add">Aggiungi brani</button></div>
      <p class="error" id="err" role="alert"></p>
      <p id="empty">Scegli i file audio salvati sul telefono. Gli altri li ricevono da qui, non devono averli.</p>
      <ul class="list" id="tracks"></ul>
    </section>
    <div class="dock"><div>
      <div class="row between"><span class="now" id="now"></span><span class="time" id="time"></span></div>
      <input type="range" id="seek" min="0" max="1000" value="0" aria-label="Posizione nel brano">
      <div class="row ctrl"><button id="prev" aria-label="Brano precedente">${ICON.prev}</button>
        <button id="go" class="go" aria-label="Riproduci">${ICON.play}</button>
        <button id="next" aria-label="Brano successivo">${ICON.next}</button></div>
    </div></div>`;
  $('#partycode').textContent = party.code;
  $('#leave').onclick = () => { if (confirm('Chiudere la festa? La musica si ferma su tutte le casse.')) { party.close(); home(); } };
  $('#wake').onclick = async () => { await party.engine.unlock(); drawHost(); };
  $('#cal').onclick = () => party.calibrate(!party.calibrating);
  $('#add').onclick = () => picker.click();
  $('#prev').onclick = () => (party.engine.position() > 3 ? party.seek(0) : party.step(-1));
  $('#next').onclick = () => party.step(1);
  $('#go').onclick = () => { if (party.calibrating) party.halt(); party.toggle(); };
  const seek = $('#seek');
  seek.oninput = () => (seek.dataset.drag = '1');
  seek.onchange = () => { delete seek.dataset.drag; party.seek((seek.value / 1000) * party.duration); };
  drawHost();
  ticker = setInterval(drawTime, 250);
}

picker.onchange = () => {
  const skipped = party?.addFiles?.([...picker.files]) || [];
  picker.value = '';
  if (skipped.length && $('#err')) $('#err').textContent = `Troppo grandi o vuoti, saltati: ${skipped.join(', ')}`;
};

function slider(label, min, max, step, value, show, oninput, onchange) {
  const row = document.createElement('label');
  row.className = 'slide';
  row.innerHTML = '<span></span><input type="range"><output></output>';
  const [s, r, o] = row.children;
  s.textContent = label;
  Object.assign(r, { min, max, step });
  r.value = value;
  o.textContent = show(+r.value);
  r.oninput = () => { r.dataset.drag = '1'; o.textContent = show(+r.value); oninput?.(+r.value); };
  r.onchange = () => { delete r.dataset.drag; onchange?.(+r.value); };
  row.put = (v) => { if (!r.dataset.drag && +r.value !== v) { r.value = v; o.textContent = show(v); } };
  return row;
}

function drawHost() {
  const h = party;
  const cal = h.calibrating;
  $('#wake').hidden = !h.engine.blocked;
  $('#cal').setAttribute('aria-pressed', cal);
  text($('#cal'), cal ? 'Fine' : 'Allinea');
  text($('#calhelp'), cal
    ? 'Metti le casse vicine. Sposta il cursore Anticipo finché senti un colpo solo. Se una cassa arriva dopo, dalle più anticipo.'
    : h.guests.size ? 'Se senti l’eco tra le casse, tocca Allinea.' : 'Sugli altri telefoni apri Coro e scrivi il codice.');

  const devs = [{ id: 'me', name: h.name, offset: h.engine.offsetMs, volume: h.engine.volume, me: true }, ...h.guests.values()];
  const ul = $('#devs');
  for (const li of [...ul.children]) if (!devs.some((d) => d.id === li.dataset.id)) li.remove();
  for (const d of devs) {
    let li = [...ul.children].find((x) => x.dataset.id === d.id);
    if (!li) {
      li = document.createElement('li');
      li.className = 'dev';
      li.dataset.id = d.id;
      li.innerHTML = '<div class="row between"><span class="name"></span><span class="note"></span></div>';
      li.off = slider('Anticipo', -600, 600, 5, d.offset, ms, null, (v) => {
        if (d.me) { h.engine.setOffset(v); store.set('offset', v); } else h.setGuest(d.id, 'offset', v);
      });
      li.vol = slider('Volume', 0, 100, 1, d.volume * 100, (v) => `${v}%`, (v) => {
        if (d.me) h.engine.setVolume(v / 100); else h.setGuest(d.id, 'volume', v / 100);
      });
      li.append(li.off, li.vol);
      ul.append(li);
    }
    text(li.querySelector('.name'), d.name);
    const note = li.querySelector('.note');
    const warn = d.blocked || d.failed;
    note.classList.toggle('warn', !!warn);
    text(note, d.me ? 'questo telefono' : d.blocked ? 'da riattivare' : d.failed ? 'non legge il brano'
      : d.progress != null ? `riceve ${d.progress}%` : 'collegata');
    li.off.put(d.offset);
    li.vol.put(Math.round(d.volume * 100));
  }

  text($('#err'), h.error || '');
  $('#empty').hidden = h.tracks.length > 0;
  const key = h.tracks.map((t) => t.id).join() + '|' + h.current;
  const tl = $('#tracks');
  if (tl.dataset.key !== key) {
    tl.dataset.key = key;
    tl.replaceChildren(...h.tracks.map((t) => {
      const li = document.createElement('li');
      li.className = 'track' + (t.id === h.current ? ' on' : '');
      const b = document.createElement('button');
      b.className = 'name'; b.textContent = t.name; b.onclick = () => h.play(t.id);
      const x = document.createElement('button');
      x.className = 'del'; x.textContent = 'Togli'; x.setAttribute('aria-label', `Togli ${t.name}`);
      x.onclick = () => h.removeTrack(t.id);
      li.append(b, x);
      return li;
    }));
  }
  const tr = h.tracks.find((t) => t.id === h.current);
  text($('#now'), cal ? 'Allineamento' : h.loading ? 'Aspetto che tutti siano pronti…' : tr ? tr.name : 'Nessun brano in ascolto');
  const go = $('#go');
  const on = h.engine.target.playing && !cal;
  if (go.dataset.on !== String(on)) { go.dataset.on = on; go.innerHTML = on ? ICON.pause : ICON.play; go.setAttribute('aria-label', on ? 'Pausa' : 'Riproduci'); }
  go.disabled = h.loading || !h.tracks.length;
  $('#prev').disabled = $('#next').disabled = $('#seek').disabled = !tr;
  drawTime();
}

function drawTime() {
  if (!(party instanceof Host)) return;
  const real = party.current && !party.calibrating;
  const p = real ? Math.min(party.engine.position(), party.duration) : 0;
  text($('#time'), real ? `${fmt(p)} / ${fmt(party.duration)}` : '');
  const s = $('#seek');
  if (!s.dataset.drag) s.value = real && party.duration ? (p / party.duration) * 1000 : 0;
  $('#wake').hidden = !party.engine.blocked;
}

function guestView() {
  app.className = '';
  app.innerHTML = `
    <header class="row between"><h2 id="who"></h2><button class="alt" id="leave">Esci</button></header>
    <button class="wake" id="wake" hidden>Audio in pausa. Tocca per riattivarlo</button>
    ${cones()}
    <section class="stack"><p id="st" aria-live="polite"></p><h2 id="now" style="font-size:28px;line-height:1.15;overflow-wrap:anywhere"></h2></section>
    <section class="stack" id="tune"><p>Se questa cassa arriva dopo le altre, dalle più anticipo.</p></section>
    <p>Tieni Coro aperto e lo schermo acceso: se blocchi il telefono la musica può fermarsi.</p>`;
  $('#leave').onclick = () => { party.close(); home(); };
  $('#wake').onclick = async () => { await party.engine.unlock(); drawGuest(); };
  const off = slider('Anticipo', -600, 600, 5, party.engine.offsetMs, ms, null, (v) => { party.setOffset(v); store.set('offset', v); });
  $('#tune').append(off);
  party.onoffset = (v) => { off.put(v); store.set('offset', v); };
  drawGuest();
}

function drawGuest() {
  const g = party;
  if (g.status === 'ended') return home('La festa è stata chiusa.');
  if (!$('#who')) return;
  text($('#who'), g.name);
  $('#wake').hidden = !g.engine.blocked;
  const t = g.engine.target;
  const cal = t.id === CLICK_ID;
  const tr = g.tracks.find((x) => x.id === (t.id || g.wantId));
  text($('#st'), g.status === 'lost' ? 'Collegamento perso, riprovo…'
    : g.failed ? 'Questo telefono non riesce a leggere il brano'
    : g.progress != null ? `Ricevo il brano: ${g.progress}%`
    : `Alla festa di ${g.hostName}`);
  text($('#now'), cal ? 'Allineamento in corso' : t.id && tr ? tr.name : 'In attesa della musica');
}

home();
if (import.meta.env.VITE_TEST) window.__coro = () => party;
