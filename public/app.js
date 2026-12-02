// Plenty Connect web page. Plain JavaScript, no outside code. Every element is built with createElement, so
// names people type (phones, people, notes) are always shown as text and can never run as code.
import { qr } from './qr.js';

// ------------------------------------------------------------------ little helpers
const $app = document.getElementById('app');
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
const SVG = 'http://www.w3.org/2000/svg';
function icon(paths, { size = 20, stroke = 'currentColor', fill = 'none', label } = {}) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('viewBox', '0 0 24 24');
  if (label) {
    s.setAttribute('role', 'img');
    s.setAttribute('aria-label', label);
  } else s.setAttribute('aria-hidden', 'true');
  for (const p of paths) {
    const el = document.createElementNS(SVG, p.c ? 'circle' : 'path');
    if (p.c) {
      el.setAttribute('cx', p.c[0]);
      el.setAttribute('cy', p.c[1]);
      el.setAttribute('r', p.c[2]);
    } else el.setAttribute('d', p);
    el.setAttribute('fill', p.c && p.fill ? p.fill : fill);
    el.setAttribute('stroke', p.c && p.fill ? 'none' : stroke);
    el.setAttribute('stroke-width', '2');
    el.setAttribute('stroke-linecap', 'round');
    el.setAttribute('stroke-linejoin', 'round');
    s.append(el);
  }
  return s;
}
const I = {
  lock: ['M5 11h14v10H5z', 'M8 11V8a4 4 0 0 1 8 0v3'],
  plus: ['M12 5v14M5 12h14'],
  down: ['M12 4v11M7 10l5 5 5-5M5 20h14'],
  phone: ['M7 3h10v18H7z', 'M11 18h2'],
};
function logo(size = 34, color = '#2FBF71') {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  for (const d of ['M20.6 8.2A9.6 9.6 0 0 0 5.2 5.2', 'M5.2 2.4v2.8H8', 'M3.4 15.8a9.6 9.6 0 0 0 15.4 3', 'M18.8 21.6v-2.8H16']) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', color);
    p.setAttribute('stroke-width', '1.6');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    s.append(p);
  }
  for (let a = 0; a < 360; a += 45) {
    const c = document.createElementNS(SVG, 'circle');
    c.setAttribute('cx', (12 + 5.2 * Math.sin((a * Math.PI) / 180)).toFixed(2));
    c.setAttribute('cy', (12 - 5.2 * Math.cos((a * Math.PI) / 180)).toFixed(2));
    c.setAttribute('r', '1.05');
    c.setAttribute('fill', color);
    s.append(c);
  }
  const c = document.createElementNS(SVG, 'circle');
  c.setAttribute('cx', '12');
  c.setAttribute('cy', '12');
  c.setAttribute('r', '2.1');
  c.setAttribute('fill', color);
  s.append(c);
  return s;
}

const ago = (ms) => {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
};
const size = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1024 ** 3 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);
const APP_NAMES = { talk: 'Plenty Talk', phone: 'Plenty Phone', messages: 'Plenty Messages', contacts: 'Plenty Contacts', calendar: 'Plenty Calendar', notes: 'Plenty Notes', todo: 'Plenty To Do', maps: 'Plenty Maps' };
const COLL_FILE = { contacts: '.vcf file', calls: 'Spreadsheet (.csv)', messages: '.json file', calendars: '.json file', events: '.ics file', notes: 'Markdown files (.zip)', todo: 'Spreadsheet (.csv)', places: '.json file', tracks: '.json file', settings: '.json file' };

// ------------------------------------------------------------------ accessibility and look (this browser only)
const PREF_KEY = 'plenty-connect-look';
const prefs = (() => {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY)) ?? {};
  } catch {
    return {};
  }
})();
function applyPrefs() {
  const r = document.documentElement;
  r.style.setProperty('--scale', String(prefs.scale ?? 1));
  if (prefs.theme && prefs.theme !== 'system') r.dataset.theme = prefs.theme;
  else delete r.dataset.theme;
  r.dataset.bold = prefs.bold ? 'on' : 'off';
  r.dataset.contrast = prefs.contrast ? 'high' : 'normal';
  r.dataset.motion = prefs.motion === false ? 'off' : 'on';
}
function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    /* private browsing: the choice lasts until the page closes */
  }
  applyPrefs();
}
applyPrefs();

// ------------------------------------------------------------------ talking to the server
async function api(method, path, body) {
  const r = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  let out = null;
  try {
    out = await r.json();
  } catch {
    out = null;
  }
  if (!r.ok) {
    const e = new Error(out?.message ?? 'The server didn\'t answer properly. Check it is running.');
    e.status = r.status;
    e.code = out?.error;
    throw e;
  }
  return out;
}

const state = { about: null, overview: null };
const TABS = [
  ['overview', 'Overview'], ['phones', 'Phones'], ['calendars', 'Calendars'], ['notes', 'Notes'], ['maps', 'Maps'],
  ['home-assistant', 'Home Assistant'], ['backups', 'Backups'], ['download', 'Download data'], ['settings', 'Settings'],
];
const tabNow = () => {
  const t = location.hash.replace(/^#\/?/, '');
  return TABS.some(([k]) => k === t) ? t : 'overview';
};

function shell(content) {
  const tab = tabNow();
  const h_ = state.overview;
  const top = h('header', { class: 'top' },
    h('div', { class: 'top-in' },
      h('div', { class: 'brand' },
        h('span', { class: 'logo' }, logo()),
        h('span', { class: 'brand-text' }, h('strong', {}, 'Plenty Connect'), h('span', {}, `${h_?.house ?? ''} · version ${h_?.version ?? ''}`)),
        h('span', { class: 'lockline' }, icon(I.lock, { size: 15 }), 'Encrypted connection and storage'),
        h('button', { class: 'btn btn-accent', onclick: () => addPhone() }, icon(I.plus, { size: 18 }), 'Add a phone')),
      h('nav', { class: 'tabs', 'aria-label': 'Sections' },
        TABS.map(([k, label]) => h('a', { class: 'tab', href: `#${k}`, 'aria-current': k === tab ? 'page' : null }, label)))));
  const main = h('main', { id: 'main', tabindex: '-1', class: 'fade' }, content);
  $app.replaceChildren(top, main);
  document.title = `${TABS.find(([k]) => k === tab)[1]} · Plenty Connect`;
}

function card(title, body, { sub, right } = {}) {
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, title), sub ? h('p', {}, sub) : null), right ?? null),
    body);
}
function stat(label, big, sub) {
  return h('div', { class: 'card stat' }, h('span', { class: 'label' }, label), h('span', { class: 'big' }, big), h('span', { class: 'sub' }, sub));
}
function message(kind, text) {
  return h('p', { class: kind, role: kind === 'error' ? 'alert' : 'status' }, text);
}

// ------------------------------------------------------------------ first visit: set up, or sign in
function welcome(title, intro, fields, button, submit) {
  const err = h('div');
  const form = h('form', { class: 'card-body', novalidate: true },
    fields, err, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, button)));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.replaceChildren();
    for (const i of form.querySelectorAll('input')) i.removeAttribute('aria-invalid');
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await submit(form);
      await start();
    } catch (ex) {
      err.replaceChildren(message('error', ex.message));
      const bad = ex.code && form.querySelector(`[name="${ex.code}"]`);
      if (bad) {
        bad.setAttribute('aria-invalid', 'true');
        bad.focus();
      }
    } finally {
      btn.disabled = false;
    }
  });
  $app.replaceChildren(h('main', { id: 'main', class: 'welcome fade' },
    h('div', { class: 'brand' }, h('span', { class: 'logo', style: null }, logo(40, '#16804A')), h('h1', {}, title)),
    h('p', { class: 'muted' }, intro),
    h('section', { class: 'card' }, form)));
  form.querySelector('input')?.focus();
}
const field = (label, name, { type = 'text', hint, autocomplete, value } = {}) => {
  const id = `f-${name}`;
  return h('label', { class: 'field', for: id }, label,
    h('input', { id, name, type, autocomplete, value, 'aria-describedby': hint ? `${id}-hint` : null }),
    hint ? h('span', { class: 'hint', id: `${id}-hint` }, hint) : null);
};

function setupPage() {
  welcome('Set up Plenty Connect', 'Free · No ads · No account. Everything stays on this server. Set up your household, then add phones with a QR code.',
    [field('Setup code', 'setupCode', { autocomplete: 'off', hint: 'From the server\'s log: in Dockge, open the container and look for "setup code". It keeps anyone else from claiming your server first.' }),
      field('Household name', 'houseName', { value: 'Home', hint: 'Shown on every phone, like "Home" or "The Plentys".' }),
      field('Your name', 'yourName', { autocomplete: 'name' }),
      field('Your passphrase', 'passphrase', { type: 'password', autocomplete: 'new-password', hint: 'At least 12 characters. A few random words works well. You sign in to this page with your name and this. You can make other people admins later, each with their own.' })],
    'Set up', (f) => api('POST', '/api/v1/setup', { setupCode: f.setupCode.value, houseName: f.houseName.value, yourName: f.yourName.value, passphrase: f.passphrase.value }));
}
function loginPage() {
  welcome(`Sign in to ${state.about.house}`, 'For admins: your name and passphrase, or scan the code with the Plenty Connect app on your phone.',
    [field('Your name', 'name', { autocomplete: 'username' }),
      field('Passphrase', 'passphrase', { type: 'password', autocomplete: 'current-password' })],
    'Sign in', (f) => api('POST', '/api/v1/web/login', { name: f.name.value, passphrase: f.passphrase.value }));
  phoneSignIn();
}

/** Sign in with your phone, like WhatsApp Web: the app scans this code and asks you to say yes. */
async function phoneSignIn() {
  const box = h('section', { class: 'card' }, h('div', { class: 'card-body qr-wrap' },
    h('h2', {}, 'Or sign in with your phone'),
    h('p', { class: 'muted' }, 'Open Plenty Connect on an admin\'s phone, tap Sign in to the web page, and scan this.')));
  document.querySelector('main')?.append(box);
  const inner = box.firstChild;
  let stop = false;
  const show = async () => {
    if (stop || !document.body.contains(box)) return;
    try {
      const q = await api('POST', '/api/v1/web/qr');
      inner.querySelector('.qr')?.remove();
      inner.append(h('div', { class: 'qr' }, qrSvg(q.link)));
      const poll = async () => {
        if (stop || !document.body.contains(box)) return;
        if (Date.now() > q.expires) return show();
        try {
          const r = await api('POST', `/api/v1/web/qr/${q.id}`, { poll: q.poll });
          if (r.ok) {
            stop = true;
            return start();
          }
        } catch (e) {
          if (e.status === 404) return show();
          if (e.status === 403) return inner.append(message('error', e.message));
        }
        setTimeout(poll, 2000);
      };
      setTimeout(poll, 2000);
    } catch (e) {
      inner.append(message('error', e.message));
    }
  };
  show();
}

// ------------------------------------------------------------------ add a phone (the QR code)
function qrSvg(text) {
  const q = qr(text);
  const quiet = 2;
  const n = q.size + quiet * 2;
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', `0 0 ${n} ${n}`);
  s.setAttribute('role', 'img');
  s.setAttribute('aria-label', 'QR code to join this server');
  s.setAttribute('shape-rendering', 'crispEdges');
  let d = '';
  for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.get(x, y)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  const bg = document.createElementNS(SVG, 'rect');
  bg.setAttribute('width', n);
  bg.setAttribute('height', n);
  bg.setAttribute('fill', '#ffffff');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  p.setAttribute('fill', '#13233F');
  s.append(bg, p);
  return s;
}
async function addPhone(personId) {
  const dlg = h('dialog', { 'aria-labelledby': 'qr-title' });
  const body = h('div', { class: 'qr-wrap' }, h('h2', { id: 'qr-title' }, 'Add a phone'));
  dlg.append(body);
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  const people = state.overview?.people ?? [];
  const who = h('select', { 'aria-label': 'Whose phone is it?' }, h('option', { value: '' }, 'Someone new (they type their name)'), people.map((p) => h('option', { value: p.id, selected: p.id === personId ? true : null }, p.name)));
  const out = h('div', { class: 'qr-wrap' });
  const make = async () => {
    out.replaceChildren(h('p', { class: 'muted' }, 'Making a code…'));
    try {
      const r = await api('POST', '/api/v1/web/invite', { person: who.value || null });
      const copy = h('button', { class: 'btn btn-small', onclick: async () => {
        try {
          await navigator.clipboard.writeText(r.link);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Couldn\'t copy';
        }
      } }, 'Copy link');
      out.replaceChildren(
        h('div', { class: 'qr-box' }, qrSvg(r.link)),
        h('p', {}, 'In a Plenty app, open Settings → Accounts and sync → Plenty Connect, and scan this.'),
        h('p', { class: 'muted' }, `Works once, for 15 minutes. At home: ${r.addresses.home ?? 'not set'} · Away: ${r.addresses.away ?? 'not set'}`),
        h('div', { class: 'actions' }, copy, h('button', { class: 'btn btn-small', onclick: make }, 'New code')),
        h('p', { class: 'link-text' }, r.link));
    } catch (e) {
      out.replaceChildren(message('error', e.message), e.code === 'address' ? h('a', { href: '#settings', onclick: () => dlg.close() }, 'Go to Settings') : null);
    }
  };
  who.addEventListener('change', make);
  body.append(h('label', { class: 'field' }, 'Whose phone is it?', who), out, h('button', { class: 'btn', onclick: () => dlg.close() }, 'Done'));
  make();
}

// ------------------------------------------------------------------ the tabs
function phoneItem(d, people) {
  const person = people.find((p) => p.id === d.person)?.name ?? 'Someone';
  const fresh = d.synced && Date.now() - d.synced < 2 * 86400_000;
  const apps = Object.entries(d.apps ?? {}).map(([a, v]) => h('span', { class: 'chip' }, `${APP_NAMES[a] ?? a}${v ? ' ' + v : ''}`));
  return h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('span', { class: 'name' }, d.name), h('span', { class: 'muted' }, person)),
    h('span', { class: 'grow' }, h('span', {}, h('span', { class: `dot ${fresh ? '' : 'warn'}` }), ' ', fresh ? 'Up to date' : 'Waiting', h('span', { class: 'muted' }, ` · synced ${ago(d.synced)}`))),
    h('div', { class: 'chips' }, apps));
}

function overviewTab() {
  const o = state.overview;
  const waiting = o.phones.filter((d) => !d.synced || Date.now() - d.synced > 2 * 86400_000).length;
  const last = o.phones.reduce((a, d) => (d.synced && (!a || d.synced > a.synced) ? d : a), null);
  const total = Object.values(o.counts).reduce((a, b) => a + b, 0);
  return [
    !o.addresses.home && !o.addresses.away ? message('note', 'Add the server\'s address at home and away from home in Settings, so phones can find it.') : null,
    h('div', { class: 'grid' },
      stat('Phones', String(o.phones.length), o.phones.length ? `${o.phones.length - waiting} up to date, ${waiting} waiting` : 'None yet: tap Add a phone'),
      stat('Last sync', ago(o.lastSync), last ? `From ${last.name}` : 'Nothing yet'),
      stat('Items', total.toLocaleString(), 'Contacts, calls, texts, notes and more'),
      stat('Storage', size(o.storage.files + o.storage.records), 'Pictures and attachments are most of it')),
    card('Phones in this household', o.phones.length ? o.phones.map((d) => phoneItem(d, o.people)) : h('p', { class: 'empty' }, 'No phones yet. Tap Add a phone and scan the code with a Plenty app.'), { right: h('a', { href: '#phones' }, 'Manage') }),
  ];
}

function phonesTab() {
  const o = state.overview;
  const list = o.phones.map((d) => {
    const row = phoneItem(d, o.people);
    row.append(h('div', { class: 'actions' },
      h('button', { class: 'btn btn-small', onclick: async () => {
        const name = prompt('New name for this phone', d.name);
        if (!name) return;
        await act(() => api('PATCH', `/api/v1/web/phones/${d.id}`, { name }));
      } }, 'Rename', h('span', { class: 'sr' }, ` ${d.name}`)),
      h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
        if (!confirm(`Remove ${d.name}? It stops syncing. What it already shared stays on the server.`)) return;
        await act(() => api('DELETE', `/api/v1/web/phones/${d.id}`));
      } }, 'Remove', h('span', { class: 'sr' }, ` ${d.name}`))));
    return row;
  });
  const people = o.people.map((p) => h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('span', { class: 'name' }, p.name, p.id === o.me?.id ? ' (you)' : ''),
      h('span', { class: 'muted' }, `${o.phones.filter((d) => d.person === p.id).length} phone(s)${p.admin ? ' · admin' : ''}${p.admin && !p.hasPassphrase ? ' · signs in with their phone' : ''}`)),
    h('div', { class: 'actions' },
      h('button', { class: 'btn btn-small', onclick: () => addPhone(p.id) }, 'Add a phone for ', p.name),
      h('button', { class: 'btn btn-small', onclick: async () => {
        const name = prompt('New name', p.name);
        if (!name) return;
        await act(() => api('PATCH', `/api/v1/web/people/${p.id}`, { name }));
      } }, 'Rename', h('span', { class: 'sr' }, ` ${p.name}`)),
      p.id === o.me?.id ? null : h('button', { class: 'btn btn-small', onclick: async () => {
        if (!p.admin && !confirm(`Make ${p.name} an admin? Admins can open this page and change everything on the server, from here or from their phone.`)) return;
        await act(() => api('PATCH', `/api/v1/web/people/${p.id}`, { admin: !p.admin }));
      } }, p.admin ? 'Stop being admin' : 'Make admin', h('span', { class: 'sr' }, ` ${p.name}`)),
      p.admin && p.id !== o.me?.id ? h('button', { class: 'btn btn-small', onclick: async () => {
        const pass = prompt(`A passphrase for ${p.name} to sign in to this page with their name (at least 12 characters). Tell them in person.`);
        if (!pass) return;
        await act(() => api('PATCH', `/api/v1/web/people/${p.id}`, { passphrase: pass }));
      } }, 'Set passphrase', h('span', { class: 'sr' }, ` for ${p.name}`)) : null,
      p.id === o.me?.id ? null : h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
        if (!confirm(`Take ${p.name} off the server? Their phones stop syncing, and everything they own goes from the server and from other phones (their own phones keep their copy). Download their data first if you want it (Download, Whose).`)) return;
        await act(() => api('DELETE', `/api/v1/web/people/${p.id}`));
      } }, 'Remove', h('span', { class: 'sr' }, ` ${p.name}`)))));
  return [
    card('Phones', list.length ? list : h('p', { class: 'empty' }, 'No phones yet.'), { right: h('button', { class: 'btn btn-primary', onclick: () => addPhone() }, icon(I.plus, { size: 18 }), 'Add a phone') }),
    card('People', people, { sub: 'Each person\'s phones share their things. People choose what to share with the household. Admins can open this page (with their name and passphrase, or their phone) and do everything here from the Plenty Connect app.' }),
  ];
}

async function listTab(title, colls, { sub, emptyText, groupWord }) {
  const parts = [];
  for (const [coll, heading] of colls) {
    let items = [];
    try {
      items = (await api('GET', `/api/v1/web/list/${coll}`)).items;
    } catch (e) {
      parts.push(message('error', e.message));
      continue;
    }
    const rows = items.map((it) => h('div', { class: 'item' },
      h('div', { class: 'grow' },
        h('span', { class: 'name' }, it.color ? h('span', { class: 'dot', 'aria-hidden': 'true', style: null, ref: null }) : null, ' ', it.label || '(no name)', it.locked ? ' ' : null, it.locked ? h('span', { class: 'badge' }, 'LOCKED') : null),
        it.group ? h('span', { class: 'muted' }, `${groupWord}: ${it.group}`) : null),
      h('span', { class: 'grow muted' }, `${it.owner} · ${it.share}${it.view ? ' · view only' : ''}`),
      h('span', { class: 'muted' }, ago(it.updated))));
    rows.forEach((r, i) => {
      const dot = r.querySelector('.dot');
      if (dot && items[i].color) dot.style.background = items[i].color;
    });
    parts.push(card(heading, rows.length ? rows : h('p', { class: 'empty' }, emptyText), { sub }));
  }
  return parts;
}


function downloadTab() {
  const o = state.overview;
  const who = h('select', { 'aria-label': 'Whose data' }, h('option', { value: '*' }, 'Everyone'), o.people.map((p) => h('option', { value: p.id }, p.name)));
  const buttons = Object.entries(o.collections).map(([coll, name]) => h('button', { class: 'btn', onclick: () => {
    const q = who.value === '*' ? '' : `?person=${encodeURIComponent(who.value)}`;
    location.href = `/api/v1/web/download/${coll}${q}`;
  } }, icon(I.down, { size: 18 }), h('span', {}, name, h('span', { class: 'sr' }, ', '), h('span', { class: 'muted' }, ` · ${COLL_FILE[coll] ?? '.json file'}`))));
  return [card('Download your data', h('div', { class: 'card-body' },
    h('label', { class: 'field' }, 'Whose data', who),
    h('div', { class: 'actions' }, buttons),
    h('p', { class: 'muted' }, 'Files go straight to this computer. Locked notes are left out.')))];
}

function settingsTab() {
  const o = state.overview;
  // Server address at home and away
  const err = h('div');
  const home = field('At home', 'home', { type: 'text', value: o.addresses.home ?? '', hint: 'Like 192.168.1.20:8787, a .local name or a Tailscale address. http:// is fine at home.' });
  const away = field('Away from home', 'away', { type: 'text', value: o.addresses.away ?? '', hint: 'An https:// address, like a domain behind Cloudflare Tunnel. Leave empty if phones only sync at home.' });
  const addrForm = h('form', { class: 'card-body', novalidate: true }, h('div', { class: 'form' }, home, away), err, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save addresses')));
  addrForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.replaceChildren();
    try {
      await api('PUT', '/api/v1/web/addresses', { home: addrForm.home.value, away: addrForm.away.value });
      err.replaceChildren(message('good', 'Saved. New QR codes use these addresses.'));
      await refresh(false);
    } catch (ex) {
      err.replaceChildren(message('error', ex.message));
      addrForm[ex.code]?.setAttribute('aria-invalid', 'true');
      addrForm[ex.code]?.focus();
    }
  });

  // Passphrase
  const perr = h('div');
  const passForm = h('form', { class: 'card-body', novalidate: true },
    h('div', { class: 'form' }, field('Current passphrase', 'current', { type: 'password', autocomplete: 'current-password' }), field('New passphrase', 'passphrase', { type: 'password', autocomplete: 'new-password', hint: 'At least 12 characters.' })),
    perr, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Change passphrase')));
  passForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    perr.replaceChildren();
    try {
      await api('POST', '/api/v1/web/passphrase', { current: passForm.current.value, passphrase: passForm.passphrase.value });
      await start();
    } catch (ex) {
      perr.replaceChildren(message('error', ex.message));
    }
  });

  // Accessibility (this browser)
  const seg = (name, options, cur, onpick) => h('div', { class: 'seg', role: 'group', 'aria-label': name },
    options.map(([v, label]) => h('button', { type: 'button', 'aria-pressed': String(cur === v), onclick: () => {
      onpick(v);
      savePrefs();
      route();
    } }, label)));
  const toggle = (name, desc, key, defaultOn = false) => {
    const on = prefs[key] ?? defaultOn;
    return h('div', { class: 'setting' },
      h('div', { class: 'grow' }, h('span', { class: 'name', id: `t-${key}` }, name), h('span', { class: 'muted' }, desc)),
      h('button', { class: 'btn btn-small', role: 'switch', 'aria-checked': String(on), 'aria-labelledby': `t-${key}`, onclick: () => {
        prefs[key] = !on;
        savePrefs();
        route();
      } }, on ? 'On' : 'Off'));
  };
  const access = h('div', {},
    h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name' }, 'Text size'), h('span', { class: 'muted' }, 'Bigger text on this page')),
      seg('Text size', [[1, 'Normal'], [1.15, 'Large'], [1.3, 'Larger'], [1.5, 'Largest']], prefs.scale ?? 1, (v) => { prefs.scale = v; })),
    h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name' }, 'Dark mode'), h('span', { class: 'muted' }, 'True black, easy on the eyes at night')),
      seg('Dark mode', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], prefs.theme ?? 'system', (v) => { prefs.theme = v; })),
    toggle('Bold text', 'Heavier text that\'s easier to read', 'bold'),
    toggle('High contrast', 'Darker text and stronger borders', 'contrast'),
    toggle('Animations', 'Turn off to stop things moving', 'motion', true));

  return [
    card('Server address', addrForm, { sub: 'Phones try the home address first, then away from home. Same as Restock.' }),
    card('Accessibility', access, { sub: 'These are saved in this browser only.' }),
    card('Your passphrase', passForm, { sub: `For signing in as ${o.me?.name ?? 'you'}. Changing it signs you out of every browser. Phones keep syncing.` }),
    card('Signed in', h('div', { class: 'card-body' }, h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: async () => {
      await api('POST', '/api/v1/web/logout');
      await start();
    } }, 'Sign out')))),
    h('p', { class: 'muted' }, `Plenty Connect ${o.version} · Free and open source (GPL-3.0) · `, h('a', { href: 'https://github.com/d-plenty/plenty-connect', rel: 'noopener', target: '_blank' }, 'GitHub')),
  ];
}


// ------------------------------------------------------------------ Home Assistant
const switchBtn = (labelId, on, onclick) => h('button', { class: 'btn btn-small', role: 'switch', 'aria-checked': String(on), 'aria-labelledby': labelId, onclick }, on ? 'On' : 'Off');
async function haTab() {
  const st = await api('GET', '/api/v1/web/ha');
  if (!st.connected) {
    const err = h('div');
    const f = h('form', { class: 'card-body', novalidate: true },
      h('div', { class: 'form' },
        field('Home Assistant address', 'url', { value: 'http://homeassistant.local:8123', hint: 'The address you open Home Assistant with.' }),
        field('Long-lived access token', 'token', { type: 'password', hint: 'In Home Assistant: your profile → Security → Long-lived access tokens → Create token.' })),
      h('label', { class: 'setting' }, h('input', { type: 'checkbox', name: 'auto', checked: true }), ' Add new Home Assistant to-do lists by themselves'),
      err, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Connect')));
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.replaceChildren(message('note', 'Checking Home Assistant…'));
      try {
        await api('PUT', '/api/v1/web/ha', { url: f.url.value, token: f.token.value, auto: f.auto.checked });
        route();
      } catch (ex) {
        err.replaceChildren(message('error', ex.message));
      }
    });
    return [card('Home Assistant', f, { sub: 'The server talks to Home Assistant for the whole household, so phones don\'t each need a token, and lists keep syncing when you\'re away from home.' })];
  }
  const lists = st.lists.map((l) => h('div', { class: 'setting' },
    h('div', { class: 'grow' }, h('span', { class: 'name', id: `ha-${l.entity}` }, l.name), h('span', { class: 'muted' }, l.entity)),
    switchBtn(`ha-${l.entity}`, l.on, async () => {
      await api('PATCH', '/api/v1/web/ha', { lists: { [l.entity]: !l.on } });
      route();
    })));
  const out = h('div');
  return [
    card('Home Assistant', h('div', { class: 'card-body' },
      st.error ? message('error', st.error) : message('good', `Connected to ${st.url} · last synced ${ago(st.lastOk)}`),
      out,
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-primary', onclick: async () => {
          out.replaceChildren(message('note', 'Syncing…'));
          try {
            const r = await api('POST', '/api/v1/web/ha/sync');
            out.replaceChildren(r.result?.error ? message('error', r.result.error) : message('good', `Done: ${r.result?.sent ?? 0} sent to Home Assistant, ${r.result?.read ?? 0} read back.`));
          } catch (e) {
            out.replaceChildren(message('error', e.message));
          }
        } }, 'Sync now'),
        h('button', { class: 'btn btn-danger', onclick: async () => {
          if (!confirm('Disconnect Home Assistant? To-dos already on phones stay there.')) return;
          await api('DELETE', '/api/v1/web/ha');
          route();
        } }, 'Disconnect'))), { sub: 'Syncs every minute. Due dates sync; reminders and repeats stay on each phone.' }),
    card('To-do lists', h('div', {},
      h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name', id: 'ha-auto' }, 'Add new lists by themselves'), h('span', { class: 'muted' }, 'New Home Assistant to-do lists appear in Plenty To Do')),
        switchBtn('ha-auto', st.auto, async () => {
          await api('PATCH', '/api/v1/web/ha', { auto: !st.auto });
          route();
        })),
      lists.length ? lists : h('p', { class: 'empty' }, 'Home Assistant has no to-do lists.')), { sub: 'Lists that are on are shared with the whole household in Plenty To Do.' }),
    card('Calendars', h('div', {},
      h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name', id: 'ha-cal' }, 'Show Home Assistant calendars'), h('span', { class: 'muted' }, 'In Plenty Calendar for everyone in the household. Two-way where Home Assistant allows it')),
        switchBtn('ha-cal', st.calendarSync, async () => {
          await api('PATCH', '/api/v1/web/ha', { calendarSync: !st.calendarSync });
          if (!st.calendarSync) await api('POST', '/api/v1/web/ha/sync');
          route();
        })),
      ...(st.calendarSync ? (st.calendars.length ? st.calendars.map((c) => h('div', { class: 'setting' },
        h('div', { class: 'grow' }, h('span', { class: 'name', id: `hac-${c.entity}` }, c.name), h('span', { class: 'muted' }, `${c.entity} · ${c.count} events`)),
        switchBtn(`hac-${c.entity}`, c.on, async () => {
          await api('PATCH', '/api/v1/web/ha', { calendars: { [c.entity]: !c.on } });
          route();
        }))) : [h('p', { class: 'empty' }, 'No calendars yet: press Sync now.')]) : [])),
      { sub: 'A month back to a year ahead, read every minute. Calendars Home Assistant can change (Local Calendar, CalDAV) can be changed from Plenty Calendar too; the ones it can only read (holidays, Google and others) stay view-only. Notes don\'t sync with Home Assistant: it has no notes.' }),
  ];
}

// ------------------------------------------------------------------ backups
async function backupsTab() {
  const b = await api('GET', '/api/v1/web/backups');
  const keep = h('select', { id: 'keep', 'aria-label': 'Keep server backups for' }, b.choices.map((m) => h('option', { value: m, selected: m === b.keepMonths ? true : null }, m ? `${m} month${m > 1 ? 's' : ''}` : 'Until deleted')));
  keep.addEventListener('change', () => act(() => api('PUT', '/api/v1/web/backups', { keepMonths: Number(keep.value) })));
  const out = h('div');
  return [
    card('Server backups', h('div', {},
      h('div', { class: 'card-body' },
        message('note', 'Backups don\'t include data/keys.json, the key that unlocks them. Keep a copy of keys.json somewhere safe, away from the server.'),
        h('div', { class: 'form' }, h('label', { class: 'field', for: 'keep' }, 'Keep server backups for', keep)),
        out,
        h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', onclick: async () => {
          out.replaceChildren(message('note', 'Backing up…'));
          try {
            await api('POST', '/api/v1/web/backups');
            route();
          } catch (e) {
            out.replaceChildren(message('error', e.message));
          }
        } }, 'Back up now'))),
      b.server.length ? b.server.map((x) => {
        const day = new Date(`${x.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
        return h('div', { class: 'item' }, h('div', { class: 'grow' }, h('span', { class: 'name' }, day), h('span', { class: 'muted' }, size(x.size))),
          h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
            if (!confirm(`Put back the backup from ${day}? Everything on the server goes back to how it was then: changes since are set aside (in a before-restore folder next to the data, not deleted), and phones added since will need adding again. The server restarts to do it, which takes a few seconds.`)) return;
            try {
              await api('POST', '/api/v1/web/backups/restore', { date: x.date, confirm: x.date });
              out.replaceChildren(message('note', 'Restarting with that backup… this page reloads by itself.'));
              const back = async () => {
                try {
                  await api('GET', '/api/v1/about');
                  location.reload();
                } catch {
                  setTimeout(back, 1500);
                }
              };
              setTimeout(back, 2500);
            } catch (e) {
              out.replaceChildren(message('error', e.message));
            }
          } }, 'Put back', h('span', { class: 'sr' }, ` the backup from ${day}`)));
      }) : h('p', { class: 'empty' }, 'No backups yet. The first one runs tonight after 3 am, or tap Back up now.')),
      { sub: `A copy of everything every night after 3 am. Last backup: ${ago(b.last)}. Put back puts the server back to that night (the server restarts itself to do it; with Docker it comes straight back).` }),
    card('Phone backups', b.phones.length ? b.phones.map((x) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('span', { class: 'name' }, x.phone), h('span', { class: 'muted' }, `${APP_NAMES[x.app] ?? x.app} · ${size(x.size)}`)), h('span', { class: 'muted' }, ago(x.made)))) : h('p', { class: 'empty' }, 'No phone backups yet.'),
      { sub: 'Backup files phones keep here (the last 10 for each app on each phone).' }),
  ];
}

// ------------------------------------------------------------------ maps
async function mapsTab() {
  const parts = await listTab('Maps', [['places', 'Saved places'], ['tracks', 'Tracks']], { sub: 'Places and tracks people have synced or shared.', emptyText: 'Nothing yet. This fills in once Plenty Maps syncs.', groupWord: 'List' });
  const m = await api('GET', '/api/v1/web/maps');
  const rows = m.regions.map((r) => h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('span', { class: 'name' }, r.name.replace(/\.mwm$/, '').replace(/_/g, ' ')), h('span', { class: 'muted' }, `${size(r.size)}${r.version ? ` · map data ${r.version}` : ''}`)),
    h('span', { class: 'muted' }, `added ${ago(r.added)}`),
    h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
      if (!confirm(`Remove ${r.name} from the server? Phones that already have it keep it.`)) return;
      await act(() => api('DELETE', `/api/v1/web/maps/${encodeURIComponent(r.name)}`));
    } }, 'Remove', h('span', { class: 'sr' }, ` ${r.name}`))));
  parts.push(card('Maps stored on this server', h('div', {},
    h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name', id: 'maps-prefer' }, 'Phones get maps from this server first'), h('span', { class: 'muted' }, 'Saves mobile data and works when CoMaps\' servers are busy')),
      switchBtn('maps-prefer', m.preferServer, async () => {
        await api('PUT', '/api/v1/web/maps', { preferServer: !m.preferServer });
        route();
      })),
    rows.length ? rows : h('p', { class: 'empty' }, 'No maps here yet. When a phone downloads a map, it can save a copy here for the others.'),
    mapUpload())));
  return parts;
}

/** Add a map region file (.mwm, from Plenty Maps or CoMaps) from this computer. */
function mapUpload() {
  const out = h('div');
  const input = h('input', { type: 'file', id: 'map-file', accept: '.mwm', class: 'sr' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    if (!/^[A-Za-z0-9_.\-]+\.mwm$/.test(file.name)) {
      out.replaceChildren(message('error', 'Pick a map region file: a name like Australia_Queensland.mwm.'));
      return;
    }
    out.replaceChildren(message('note', `Sending ${file.name} (${size(file.size)})…`));
    try {
      const r = await fetch(`/api/v1/web/maps/${encodeURIComponent(file.name)}`, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? 'That didn\'t work. Try again.');
      route();
    } catch (e) {
      out.replaceChildren(message('error', e.message));
    }
  });
  return h('div', { class: 'card-body' }, out, h('div', { class: 'actions' }, input,
    h('label', { class: 'btn', for: 'map-file' }, icon(I.plus, { size: 18 }), 'Add a map file')),
  h('p', { class: 'muted' }, 'A region file (.mwm) from Plenty Maps or CoMaps. Phones in the household can then get it from here.'));
}

/** The calendar links the server checks: check now, how often, rename, remove. */
async function linksCard() {
  const [{ items }, { status }] = await Promise.all([api('GET', '/api/v1/web/list/calendars'), api('GET', '/api/v1/web/links')]);
  const links = items.filter((c) => c.kind === 'link');
  if (!links.length) return null;
  return card('Calendar links', links.map((c) => {
    const st = status[c.id] ?? {};
    const often = h('select', { 'aria-label': `How often to check ${c.label}` }, [['hourly', 'Every hour'], ['daily', 'Every day'], ['weekly', 'Every week']].map(([v, t]) => h('option', { value: v, selected: v === (c.refresh ?? 'daily') ? true : null }, t)));
    often.addEventListener('change', () => act(() => api('PATCH', `/api/v1/web/links/${c.id}`, { refresh: often.value })));
    return h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('span', { class: 'name' }, c.label), h('span', { class: 'muted' }, st.error ? `Problem: ${st.error}` : `${st.count ?? 0} events · checked ${ago(st.at)}`)),
      h('div', { class: 'actions' }, often,
        h('button', { class: 'btn btn-small', onclick: () => act(() => api('POST', `/api/v1/web/links/${c.id}/refresh`)) }, 'Check now', h('span', { class: 'sr' }, ` ${c.label}`)),
        h('button', { class: 'btn btn-small', onclick: async () => {
          const name = prompt('New name', c.label);
          if (name) await act(() => api('PATCH', `/api/v1/web/links/${c.id}`, { name }));
        } }, 'Rename', h('span', { class: 'sr' }, ` ${c.label}`)),
        h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
          if (!confirm(`Remove ${c.label}? It goes from every phone.`)) return;
          await act(() => api('DELETE', `/api/v1/web/links/${c.id}`));
        } }, 'Remove', h('span', { class: 'sr' }, ` ${c.label}`))));
  }), { sub: 'Links the server checks for the household.' });
}

// ------------------------------------------------------------------ calendars (with links the server subscribes to)
async function calendarsTab() {
  const parts = await listTab('Calendars', [['calendars', 'Calendars on this server']], { sub: 'Shared calendars and subscribed links. Phones can subscribe to any calendar shared with them.', emptyText: 'No calendars yet. They show up once Plenty Calendar syncs, or add a link below.', groupWord: 'Group' });
  const err = h('div');
  const f = h('form', { class: 'card-body', novalidate: true },
    h('div', { class: 'form' },
      field('Calendar link', 'url', { type: 'url', hint: 'An .ics or webcal:// link, like school terms, sports fixtures or bin days.' }),
      field('Name', 'calname', { hint: 'What everyone sees, like "School terms (Qld)".' }),
      h('label', { class: 'field', for: 'refresh' }, 'Check for changes', h('select', { id: 'refresh', name: 'refresh' }, h('option', { value: 'hourly' }, 'Every hour'), h('option', { value: 'daily', selected: true }, 'Every day'), h('option', { value: 'weekly' }, 'Every week')))),
    err, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Add for the household')));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.replaceChildren(message('note', 'Checking the link…'));
    try {
      const r = await api('POST', '/api/v1/web/links', { url: f.url.value, name: f.calname.value, refresh: f.refresh.value });
      err.replaceChildren(message('good', `Added: ${r.count} events. Everyone can subscribe to it in Plenty Calendar.`));
      setTimeout(route, 1200);
    } catch (ex) {
      err.replaceChildren(message('error', ex.message));
    }
  });
  const lc = await linksCard();
  if (lc) parts.push(lc);
  parts.push(card('Add a calendar link', f, { sub: 'The server fetches it, so every phone gets it without each phone fetching the link. Shared view-only.' }));
  return parts;
}

// ------------------------------------------------------------------ routing
async function act(fn) {
  try {
    await fn();
    await refresh();
  } catch (e) {
    alert(e.message);
  }
}
async function refresh(rerender = true) {
  state.overview = await api('GET', '/api/v1/web/overview');
  if (rerender) await route();
}
async function route() {
  const tab = tabNow();
  let content;
  switch (tab) {
    case 'phones': content = phonesTab(); break;
    case 'calendars': content = await calendarsTab(); break;
    case 'notes': content = await listTab('Notes', [['notes', 'Notes on this server']], { sub: 'Stored as plain .md files, the same as on the phones. Locked notes stay locked here.', emptyText: 'No notes yet. They show up once Plenty Notes syncs.', groupWord: 'Folder' }); break;
    case 'maps': content = await mapsTab(); break;
    case 'home-assistant': content = await haTab(); break;
    case 'backups': content = await backupsTab(); break;
    case 'download': content = downloadTab(); break;
    case 'settings': content = settingsTab(); break;
    default: content = overviewTab();
  }
  shell(content);
}

async function start() {
  try {
    state.about = await api('GET', '/api/v1/about');
  } catch (e) {
    $app.replaceChildren(h('main', { class: 'welcome' }, message('error', e.message)));
    return;
  }
  if (!state.about.setUp) return setupPage();
  try {
    await refresh(false);
  } catch (e) {
    if (e.status === 401) return loginPage();
    $app.replaceChildren(h('main', { class: 'welcome' }, message('error', e.message)));
    return;
  }
  await route();
}
window.addEventListener('hashchange', () => {
  if (state.overview) route().then(() => document.getElementById('main')?.focus());
});
start();
