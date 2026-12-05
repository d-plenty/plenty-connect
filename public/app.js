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
  user: [{ c: [12, 8, 4] }, 'M4 21c0-4 4-6 8-6s8 2 8 6'],
  edit: ['M4 20h4L19 9l-4-4L4 16z'],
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
const APP_NAMES = { talk: 'Plenty Talk', phone: 'Plenty Phone', messages: 'Plenty Messages', contacts: 'Plenty Contacts', calendar: 'Plenty Calendar', notes: 'Plenty Notes', todo: 'Plenty To Do', maps: 'Plenty Maps', clock: 'Plenty Clock', recorder: 'Plenty Voice Recorder', wallet: 'Plenty Wallet', recipes: 'Plenty Recipes', warranty: 'Plenty Warranty', gallery: 'Plenty Gallery', plants: 'Plenty Plants' };
const COLL_FILE = { contacts: '.vcf file', calls: 'Spreadsheet (.csv)', messages: '.json file', calendars: '.json file', events: '.ics file', notes: 'Markdown files (.zip)', todo: 'Spreadsheet (.csv)', places: '.json file', tracks: '.json file', settings: '.json file', recordings: '.zip of the audio', wallet: '.zip with photos and passes', recipes: '.zip with photos', mealplan: '.json file', warranties: '.zip with receipts and a spreadsheet', photoshares: '.json file', plants: '.zip with photos', planthomes: '.json file' };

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
  ['overview', 'Overview'], ['users', 'Users'], ['calls', 'Calls'], ['messages', 'Messages'], ['contacts', 'Contacts'],
  ['calendars', 'Calendars'], ['notes', 'Notes'], ['todo', 'To-do lists'], ['recipes', 'Recipes'], ['warranties', 'Warranties'], ['plants', 'Plants'], ['maps', 'Maps'],
  ['home-assistant', 'Home Assistant'], ['music', 'Music'], ['deleted', 'Recently deleted'], ['backups', 'Backups'], ['download', 'Download data'], ['settings', 'Settings'],
];
const tabNow = () => {
  const t = location.hash.replace(/^#\/?/, '').split('?')[0];
  if (t === 'phones') return 'users'; // the old Phones tab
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
        h('button', { class: 'btn btn-accent', onclick: () => addPhone() }, icon(I.plus, { size: 18 }), 'Add a device')),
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
    'Sign in', async (f) => {
      const r = await api('POST', '/api/v1/web/login', { name: f.name.value, passphrase: f.passphrase.value });
      if (r.twoStep) await twoStepWait(r.twoStep);
    });
  document.querySelector('main form')?.append(h('p', { class: 'muted forgot' }, h('a', { href: '#', onclick: (e) => {
    e.preventDefault();
    recoverPage();
  } }, 'Forgot your passphrase, or can\'t say yes on your phone?')));
  phoneSignIn();
}

/** Two-step sign-in: the number to pick in the Plenty Connect app, until the phone says yes (or no, or it runs out). */
function twoStepWait(t) {
  return new Promise((resolve, reject) => {
    const dlg = h('dialog', { 'aria-labelledby': 'ts-title' });
    const left = h('span', {});
    let stop = false;
    const end = (fn) => {
      stop = true;
      dlg.close();
      fn();
    };
    dlg.append(h('div', { class: 'qr-wrap' },
      h('h2', { id: 'ts-title' }, 'Say yes on your phone'),
      h('p', {}, 'Open the Plenty Connect app on ', h('b', {}, t.phones.join(' or ')), ', and tap this number:'),
      h('p', { class: 'ts-number', 'aria-live': 'polite' }, t.number),
      h('p', { class: 'muted' }, 'It asks as soon as the app is open. ', left),
      h('div', { class: 'actions center' }, h('button', { class: 'btn btn-small', onclick: () => {
        api('POST', '/api/v1/web/login/cancel', { id: t.id, poll: t.poll }).catch(() => {});
        end(() => reject(new Error('Sign-in cancelled.')));
      } }, 'Cancel'))));
    document.body.append(dlg);
    dlg.addEventListener('cancel', (e) => e.preventDefault());
    dlg.showModal();
    const poll = async () => {
      if (stop) return;
      left.textContent = `It runs out in ${Math.max(0, Math.round((t.expires - Date.now()) / 60000))} min.`;
      try {
        const r = await api('POST', '/api/v1/web/login/wait', { id: t.id, poll: t.poll });
        if (r.ok) return end(resolve);
      } catch (e) {
        return end(() => reject(e));
      }
      setTimeout(poll, 2000);
    };
    setTimeout(poll, 1500);
  });
}

/** Locked out: the recovery code from the server's log sets a new passphrase. */
function recoverPage(tried = false) {
  const how = h('div', { class: 'card-body' },
    h('p', {}, 'Another admin can set a new passphrase for you (Users, then your name). Admins can also sign in by scanning the code on the sign-in page with the Plenty Connect app, and change their passphrase in the app without the old one.'),
    h('p', {}, 'Nobody can? Whoever runs the server can make a one-time recovery code. On the server, run:'),
    h('pre', {}, h('code', {}, 'docker exec plenty-connect touch /data/reset-passphrase')),
    h('p', { class: 'muted' }, 'Within a minute, the server\'s log (in Dockge: the container\'s log) shows "RECOVERY CODE" with a code, good for an hour, once. Use your container\'s name if it isn\'t plenty-connect. Then come back here.'),
    tried ? message('error', 'There\'s no recovery code waiting yet. Give it a minute after running the command, then try again.') : null,
    h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => start() }, 'Back to sign in'), h('button', { class: 'btn btn-primary', onclick: () => recoverPage(true) }, 'I have the code')));
  if (!state.about?.recovering) {
    $app.replaceChildren(h('main', { id: 'main', class: 'welcome fade' },
      h('div', { class: 'brand' }, h('span', { class: 'logo' }, logo(40, '#16804A')), h('h1', {}, 'Forgot your passphrase?')),
      h('section', { class: 'card' }, how)));
    api('GET', '/api/v1/about').then((a) => {
      state.about = a;
      if (a.recovering) recoverPage();
    }).catch(() => {});
    return;
  }
  const off = h('input', { type: 'checkbox', id: 'f-ts-off', name: 'twoStepOff' });
  welcome('Set a new passphrase', 'With the recovery code from the server\'s log. The person becomes an admin, and every browser signed in as them is signed out.',
    [field('Recovery code', 'recoveryCode', { autocomplete: 'off', hint: 'Like 1A2B-3C4D-5E6F, from the line "RECOVERY CODE" in the server\'s log.' }),
      field('Your name', 'name', { autocomplete: 'username', hint: 'As it is on the server (the Users tab).' }),
      field('New passphrase', 'passphrase', { type: 'password', autocomplete: 'new-password', hint: 'At least 12 characters. A few random words works well.' }),
      h('label', { class: 'field check', for: 'f-ts-off' }, off, ' Also turn off two-step sign-in (if you can\'t say yes on your phone)')],
    'Set it and sign in', (f) => api('POST', '/api/v1/recover', { recoveryCode: f.recoveryCode.value, name: f.name.value, passphrase: f.passphrase.value, twoStepOff: off.checked }));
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
/** The two addresses, each on its own line, saying plainly when one isn't set. */
function addressLines(a) {
  return h('div', { class: 'addr' },
    h('div', { class: 'addr-row' }, h('span', { class: 'addr-k' }, 'Local (at home)'), h('span', { class: 'addr-v' }, a.home ?? 'Not set')),
    h('div', { class: 'addr-row' }, h('span', { class: 'addr-k' }, 'Public (away from home)'), h('span', { class: 'addr-v' }, a.away ?? 'Not set: syncs only at home')));
}
/**
 * A choice in a dialog: resolves to the picked option's value, or null if cancelled.
 * options: [{ value, label, info, danger }]
 */
function choose(title, text, options) {
  return new Promise((resolve) => {
    let picked = null;
    const dlg = h('dialog', { 'aria-labelledby': 'choose-title' });
    dlg.append(h('div', { class: 'choose' },
      h('h2', { id: 'choose-title' }, title),
      text ? h('p', {}, text) : null,
      options.map((o) => h('div', { class: 'choose-option' },
        h('button', { class: `btn ${o.danger ? 'btn-danger' : 'btn-primary'}`, onclick: () => { picked = o.value; dlg.close(); } }, o.label),
        o.info ? h('p', { class: 'muted' }, o.info) : null)),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => dlg.close() }, 'Cancel'))));
    document.body.append(dlg);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(picked); });
    dlg.showModal();
  });
}
const dateOf = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const daysTo = (t) => Math.max(0, Math.ceil((t - Date.now()) / 86400_000));

/** Taking someone off the server: keep their data, or have it deleted in 30 days (with a last warning). */
async function removePerson(p) {
  const how = await choose(`Remove ${p.name}?`,
    `${p.name} comes off the server: their devices stop syncing and they can't sign in. They go to the recycle bin (on this page), where you can download their data or bring them back.`, [
      { value: 'keep', label: 'Remove, keep their data', info: 'What they own stays on the server, and what they shared stays shared, until you delete it from the recycle bin.' },
      { value: 'delete', label: 'Remove and delete their data', danger: true, info: 'Everything they own is deleted from the server and from everyone\'s phones in 30 days (their own phones keep their copy).' },
    ]);
  if (!how) return;
  if (how === 'delete' && !confirm(`Are you sure? ${p.name}'s data will be deleted in 30 days. Until then it's in the recycle bin, where you can download it, keep it after all, or delete it sooner.`)) return;
  await act(() => api('DELETE', `/api/v1/web/people/${p.id}?data=${how}`));
}

/** The recycle bin: people who left or were removed, and their data. */
function recycleBin(removed) {
  if (!removed?.length) return null;
  return card('Recycle bin', h('div', {}, removed.map((p) => h('div', { class: 'item' },
    h('span', { class: 'ico', 'aria-hidden': 'true' }, icon(I.user, { size: 20 })),
    h('div', { class: 'grow' }, h('span', { class: 'name' }, p.name),
      h('span', { class: 'muted' }, [`Off the server ${ago(p.gone)}`, `${p.records} thing${p.records === 1 ? '' : 's'}`,
        p.deleteAt ? `deleted on ${dateOf(p.deleteAt)} (in ${daysTo(p.deleteAt)} day${daysTo(p.deleteAt) === 1 ? '' : 's'})` : 'data kept'].join(' · '))),
    h('div', { class: 'actions' },
      h('a', { class: 'btn btn-small', href: `#download?person=${encodeURIComponent(p.id)}` }, icon(I.down, { size: 16 }), 'Download', h('span', { class: 'sr' }, ` ${p.name}'s data`)),
      h('button', { class: 'btn btn-small', onclick: async () => {
        if (!confirm(`Bring ${p.name} back? Their data is kept, and you'll get a QR code to put them back on a device.`)) return;
        await act(() => api('POST', `/api/v1/web/people/${p.id}/back`));
        await addPhone(p.id);
      } }, 'Bring back', h('span', { class: 'sr' }, ` ${p.name}`)),
      p.deleteAt
        ? h('button', { class: 'btn btn-small', onclick: () => act(() => api('POST', `/api/v1/web/people/${p.id}/keep`)) }, 'Keep their data', h('span', { class: 'sr' }, ` (${p.name})`))
        : h('button', { class: 'btn btn-small', onclick: async () => {
          if (!confirm(`Delete ${p.name}'s data in 30 days?`)) return;
          await act(() => api('POST', `/api/v1/web/people/${p.id}/delete-later`));
        } }, 'Delete in 30 days', h('span', { class: 'sr' }, ` (${p.name})`)),
      h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
        if (!confirm(`Delete ${p.name} and everything they own for good, now? This can't be undone. Download their data first if you want it.`)) return;
        await act(() => api('DELETE', `/api/v1/web/people/${p.id}?now=1`));
      } }, 'Delete now', h('span', { class: 'sr' }, ` ${p.name}`)))))),
  { right: h('span', { class: 'muted' }, 'Deleted for good after 30 days, or when you delete it') });
}

async function addPhone(personId) {
  const dlg = h('dialog', { 'aria-labelledby': 'qr-title' });
  const body = h('div', { class: 'qr-wrap' }, h('h2', { id: 'qr-title' }, 'Add a device'));
  dlg.append(body);
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  const people = state.overview?.people ?? [];
  const who = h('select', { id: 'qr-who' }, h('option', { value: '' }, 'Someone new (they type their name)'), people.map((p) => h('option', { value: p.id, selected: p.id === personId ? true : null }, p.name)));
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
        h('p', {}, 'On the phone or tablet, open the Plenty Connect app (or any Plenty app: Settings → Plenty Connect) and scan this. It can connect the other Plenty apps on that device at the same time.'),
        addressLines(r.addresses),
        h('p', { class: 'muted' }, r.person ? `Joins as ${r.person.name}. Works once, for 15 minutes.` : 'Works once, for 15 minutes.'),
        h('div', { class: 'actions center' }, copy, h('button', { class: 'btn btn-small', onclick: make }, 'New code')),
        h('p', { class: 'link-text' }, r.link));
    } catch (e) {
      out.replaceChildren(message('error', e.message), e.code === 'address' ? h('a', { href: '#settings', onclick: () => dlg.close() }, 'Go to Settings') : null);
    }
  };
  who.addEventListener('change', make);
  body.append(h('label', { class: 'field wide', for: 'qr-who' }, 'Whose device is it?', who), out, h('button', { class: 'btn', onclick: () => dlg.close() }, 'Done'));
  make();
}

// ------------------------------------------------------------------ Music (Plenty Music)
async function musicTab() {
  const st = await api('GET', '/api/v1/web/music');
  const cards = [];
  // Lidarr: requests
  if (!st.lidarr) {
    const err = h('div');
    const f = h('form', { class: 'card-body', novalidate: true },
      h('div', { class: 'form' },
        field('Lidarr address', 'url', { value: 'http://192.168.1.10:8686', hint: 'The address you open Lidarr with.' }),
        field('API key', 'key', { type: 'password', hint: 'In Lidarr: Settings → General → Security → API Key.' })),
      err, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Connect')));
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.replaceChildren(message('note', 'Checking Lidarr…'));
      try { await api('PUT', '/api/v1/web/music/lidarr', { url: f.url.value, key: f.key.value }); route(); } catch (ex) { err.replaceChildren(message('error', ex.message)); }
    });
    cards.push(card('Requests (Lidarr)', f, { sub: 'People ask for music from Plenty Music (a song, an album, or everything by an artist) and the server adds it to Lidarr. Lidarr\'s key stays here; phones never see it.' }));
  } else {
    const L = st.lidarr;
    const ch = L.choices ?? {};
    const select = (label, key, list, val, show) => {
      const id = `mu-${key}`;
      const s = h('select', { id, onchange: async (e) => { const v = e.target.value; await api('PATCH', '/api/v1/web/music', { [key]: key === 'rootFolder' ? v : Number(v) }); route(); } },
        (list ?? []).map((x) => h('option', { value: x.id ?? x.path, selected: String(x.id ?? x.path) === String(val) }, show(x))));
      return h('div', { class: 'setting' }, h('label', { class: 'grow name', for: id }, label), s);
    };
    const toggle = (key, name, sub) => h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name', id: `mu-${key}` }, name), h('span', { class: 'muted' }, sub)),
      switchBtn(`mu-${key}`, L[key], async () => { await api('PATCH', '/api/v1/web/music', { [key]: !L[key] }); route(); }));
    cards.push(card('Requests (Lidarr)', h('div', { class: 'card-body' },
      ch.error ? message('error', ch.error) : message('good', `Connected to Lidarr ${L.version} at ${L.url}`),
      select('Root folder', 'rootFolder', ch.roots, L.rootFolder, (r) => r.path),
      select('Quality profile', 'qualityProfileId', ch.quality, L.qualityProfileId, (q) => q.name),
      select('Metadata profile', 'metadataProfileId', ch.metadata, L.metadataProfileId, (q) => `${q.name}${q.albums?.length ? ` (${q.albums.join(', ')})` : ''}`),
      toggle('approval', 'Admins approve requests first', 'Requests from people who aren\'t admins wait here until you say yes'),
      toggle('wholeArtist', 'Allow whole-artist requests', 'Everything by an artist: every studio album, and new ones as they come out'),
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-danger', onclick: async () => { if (!confirm('Disconnect Lidarr? Requests stop working until it\'s connected again.')) return; await api('DELETE', '/api/v1/web/music/lidarr'); route(); } }, 'Disconnect'))),
    { sub: 'A song request gets its single if there is one, otherwise the album it\'s on (Lidarr gets whole releases). Only the requested release is monitored, so an artist\'s whole back catalogue doesn\'t come with it.' }));
    const rows = st.requests.map((r) => h('div', { class: 'setting' },
      h('div', { class: 'grow' }, h('span', { class: 'name' }, `${r.title} · ${r.artist}`), h('span', { class: 'muted' }, `${r.kind} · ${r.who} · ${ago(Number(r.at))} · ${r.status}${r.message ? ` · ${r.message}` : ''}`)),
      r.status === 'waiting' ? h('div', { class: 'actions' },
        h('button', { class: 'btn btn-small btn-primary', onclick: async () => { await api('POST', `/api/v1/web/music/requests/${r.id}/approve`); route(); } }, 'Approve'),
        h('button', { class: 'btn btn-small', onclick: async () => { await api('POST', `/api/v1/web/music/requests/${r.id}/refuse`); route(); } }, 'Refuse')) : null));
    cards.push(card('Requests', h('div', {}, rows.length ? rows : h('p', { class: 'empty' }, 'No requests yet.'))));
  }
  // Music Assistant
  const maErr = h('div');
  const maForm = h('form', { class: 'card-body', novalidate: true },
    st.musicAssistant ? message('good', `Shared with everyone: ${st.musicAssistant.url}`) : null,
    h('div', { class: 'form' },
      field('Music Assistant address', 'url', { value: st.musicAssistant?.url ?? 'http://homeassistant.local:8095', hint: 'Music Assistant 2.7 or newer.' }),
      field('Token', 'token', { type: 'password', hint: 'In Music Assistant: Settings → Users → Create token. Leave empty to keep the current one.' })),
    maErr, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, st.musicAssistant ? 'Save' : 'Connect'),
      st.musicAssistant ? h('button', { class: 'btn btn-danger', type: 'button', onclick: async () => { await api('DELETE', '/api/v1/web/music/assistant'); route(); } }, 'Stop sharing') : null));
  maForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    maErr.replaceChildren(message('note', 'Checking Music Assistant…'));
    try { const r = await api('PUT', '/api/v1/web/music/assistant', { url: maForm.url.value, token: maForm.token.value }); maErr.replaceChildren(message('good', `Connected: ${r.players} speakers`)); setTimeout(route, 1200); } catch (ex) { maErr.replaceChildren(message('error', ex.message)); }
  });
  cards.push(card('Speakers (Music Assistant)', maForm, { sub: 'Set up once here and every phone in the household can play on Music Assistant\'s speakers and groups from Plenty Music.' }));
  // Odesli
  const oErr = h('div');
  const oForm = h('form', { class: 'card-body', novalidate: true },
    h('div', { class: 'form' }, field('Odesli API key', 'key', { type: 'password', hint: st.odesli ? 'A key is saved. Paste a new one to change it, or clear it with a single space.' : 'Optional. Email developers@song.link for one; without it lookups are limited.' })),
    oErr, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save')));
  oForm.addEventListener('submit', async (e) => { e.preventDefault(); try { await api('PATCH', '/api/v1/web/music', { odesliKey: oForm.key.value }); route(); } catch (ex) { oErr.replaceChildren(message('error', ex.message)); } });
  cards.push(card('Open in other apps (Odesli)', oForm, { sub: 'When Listen finds a song, Plenty Music offers it in Apple Music, Spotify, YouTube Music and others. The server looks these up for the household with one key, and remembers them for a week.' }));
  return cards;
}

// ------------------------------------------------------------------ the tabs
const fresh = (t) => t && Date.now() - t < 2 * 86400_000;
/** One device (a phone or tablet), with the Plenty apps on it. */
function deviceItem(d, { actions = false } = {}) {
  const apps = d.apps.map((a) => h('span', { class: 'chip', title: `Synced ${ago(a.synced)}` },
    h('span', { class: `dot ${fresh(a.synced) ? '' : 'warn'}`, 'aria-hidden': 'true' }), `${APP_NAMES[a.app] ?? a.app ?? 'An app'}${a.version ? ' ' + a.version : ''}`,
    h('span', { class: 'muted' }, ` · ${ago(a.synced)}`)));
  const row = h('div', { class: 'item device' },
    h('span', { class: 'ico', 'aria-hidden': 'true' }, icon(I.phone, { size: 20 })),
    h('div', { class: 'grow' }, h('span', { class: 'name' }, d.name),
      h('span', { class: 'muted' }, `${d.apps.length} app${d.apps.length === 1 ? '' : 's'} · ${fresh(d.synced) ? 'up to date' : 'waiting'} · last sync ${ago(d.synced)}`)),
    h('div', { class: 'chips' }, apps));
  if (actions) {
    row.append(h('div', { class: 'actions' },
      h('button', { class: 'btn btn-small', onclick: async () => {
        const name = prompt('New name for this device (every Plenty app on it)', d.name);
        if (name) await act(() => api('PATCH', `/api/v1/web/devices/${d.id}`, { name }));
      } }, 'Rename', h('span', { class: 'sr' }, ` ${d.name}`)),
      h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
        if (!confirm(`Remove ${d.name}? Every Plenty app on it stops syncing. What it already shared stays on the server.`)) return;
        await act(() => api('DELETE', `/api/v1/web/devices/${d.id}`));
      } }, 'Remove', h('span', { class: 'sr' }, ` ${d.name}`))));
  }
  return row;
}
const deviceCount = (o) => o.users.reduce((n, u) => n + u.devices.length, 0);

function overviewTab() {
  const o = state.overview;
  const devices = o.users.flatMap((u) => u.devices.map((d) => ({ ...d, who: u.name })));
  const waiting = devices.filter((d) => !fresh(d.synced)).length;
  const last = devices.reduce((a, d) => (d.synced && (!a || d.synced > a.synced) ? d : a), null);
  const total = Object.values(o.counts).reduce((a, b) => a + b, 0);
  const people = o.users.map((u) => h('div', { class: 'person' },
    h('div', { class: 'person-head' },
      h('span', { class: 'ico', 'aria-hidden': 'true' }, icon(I.user, { size: 20 })),
      h('span', { class: 'name' }, u.name, u.id === o.me?.id ? ' (you)' : ''), u.admin ? h('span', { class: 'badge' }, 'ADMIN') : null,
      h('span', { class: 'muted' }, u.devices.length ? `${u.devices.length} device${u.devices.length === 1 ? '' : 's'}` : 'No devices yet')),
    u.devices.map((d) => deviceItem(d))));
  return [
    !o.addresses.home && !o.addresses.away ? message('note', 'Add the server\'s address at home and away from home in Settings, so phones can find it.') : null,
    h('div', { class: 'grid' },
      stat('People', String(o.users.length), `${o.users.filter((u) => u.admin).length} admin${o.users.filter((u) => u.admin).length === 1 ? '' : 's'}`),
      stat('Devices', String(devices.length), devices.length ? `${devices.length - waiting} up to date, ${waiting} waiting` : 'None yet: tap Add a device'),
      stat('Last sync', ago(o.lastSync), last ? `From ${last.name} (${last.who})` : 'Nothing yet'),
      stat('Items', total.toLocaleString(), 'Contacts, calls, texts, notes and more'),
      stat('Storage', size(o.storage.files + o.storage.records), 'Pictures and attachments are most of it')),
    card('People and devices', devices.length || o.users.length ? h('div', {}, people) : h('p', { class: 'empty' }, 'No devices yet. Tap Add a device and scan the code with a Plenty app.'), { right: h('a', { href: '#users' }, 'Manage') }),
  ];
}

async function usersTab() {
  const o = state.overview;
  const { users, removed } = await api('GET', '/api/v1/web/users');
  const blocks = users.map((p) => {
    const you = p.id === o.me?.id;
    const acts = h('div', { class: 'actions' },
      h('button', { class: 'btn btn-small btn-primary', onclick: () => addPhone(p.id) }, icon(I.plus, { size: 16 }), 'Add a device', h('span', { class: 'sr' }, ` for ${p.name}`)),
      h('button', { class: 'btn btn-small', onclick: async () => {
        const name = prompt('New name', p.name);
        if (name) await act(() => api('PATCH', `/api/v1/web/people/${p.id}`, { name }));
      } }, 'Rename', h('span', { class: 'sr' }, ` ${p.name}`)),
      !you ? h('button', { class: 'btn btn-small', onclick: async () => {
        if (!p.admin && !confirm(`Make ${p.name} an admin? Admins can open this page and change everything on the server, from here or from their phone, and look after the household's calendars, notes, lists and contacts.`)) return;
        await act(() => api('PATCH', `/api/v1/web/people/${p.id}`, { admin: !p.admin }));
      } }, p.admin ? 'Stop being admin' : 'Make admin', h('span', { class: 'sr' }, ` ${p.name}`)) : null,
      p.admin && !you ? h('button', { class: 'btn btn-small', onclick: async () => {
        const pass = prompt(`A passphrase for ${p.name} to sign in to this page with their name (at least 12 characters). Tell them in person.`);
        if (pass) await act(() => api('PATCH', `/api/v1/web/people/${p.id}`, { passphrase: pass }));
      } }, 'Set passphrase', h('span', { class: 'sr' }, ` for ${p.name}`)) : null,
      h('a', { class: 'btn btn-small', href: `#download?person=${encodeURIComponent(p.id)}` }, icon(I.down, { size: 16 }), 'Download their data', h('span', { class: 'sr' }, ` (${p.name})`)),
      !you ? h('button', { class: 'btn btn-small btn-danger', onclick: () => removePerson(p) }, 'Remove', h('span', { class: 'sr' }, ` ${p.name}`)) : null);
    const facts = [p.admin ? 'Admin' : 'Member', p.admin && !p.hasPassphrase ? 'signs in with their phone' : null,
      p.homeAssistant == null ? null : p.homeAssistant ? 'Home Assistant: yes' : 'Home Assistant: no', `on the server since ${ago(p.added)}`].filter(Boolean).join(' · ');
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'head-title' }, h('span', { class: 'ico', 'aria-hidden': 'true' }, icon(I.user, { size: 22 })),
          h('div', {}, h('h2', {}, p.name, you ? ' (you)' : ''), h('p', {}, facts))),
        acts),
      p.devices.length ? p.devices.map((d) => deviceItem(d, { actions: true })) : h('p', { class: 'empty' }, `No devices yet. Tap Add a device and scan the code on ${p.name}'s phone or tablet.`));
  });
  return [
    h('div', { class: 'bar' },
      h('p', { class: 'muted grow' }, 'Each person, with each of their phones and tablets once, and the Plenty apps on it. Everyone\'s devices share their things. Admins can open this page and look after the household\'s things.'),
      h('button', { class: 'btn', onclick: async () => {
        const name = prompt('Their name');
        if (name) await act(() => api('POST', '/api/v1/web/people', { name }));
      } }, icon(I.user, { size: 18 }), 'Add a person'),
      h('button', { class: 'btn btn-primary', onclick: () => addPhone() }, icon(I.plus, { size: 18 }), 'Add a device')),
    ...blocks,
    recycleBin(removed),
  ];
}

// ------------------------------------------------------------------ sharing, the same words everywhere
const SHARES = [['private', 'Only admins'], ['household:view', 'Everyone in the household (view only)'], ['household', 'Everyone in the household (can edit)'], ['people', 'Pick people…']];
const EDIT_INFO = 'Can edit: they can add, change and delete what\'s in it. View only: they can see it, nothing else. Only the owner can change who it\'s shared with, or delete it.';
/** Splits a share into its parts (the same rules as the server's parseShare). */
function shareParts(share) {
  const [base0, extra = ''] = String(share || 'private').split(';');
  let base = base0;
  let view = false;
  if (base.endsWith(':view')) { view = true; base = base.slice(0, -5); }
  const rights = {};
  const add = (part, dflt) => { const [id, r] = part.split('='); if (id) rights[id] = r === 'view' || r === 'edit' ? r : dflt; };
  if (base === 'household') { extra.split(',').filter(Boolean).forEach((p) => add(p, view ? 'view' : 'edit')); return { kind: 'household', view, rights }; }
  if (base.startsWith('people:')) { base.slice(7).split(',').filter(Boolean).forEach((p) => add(p, view ? 'view' : 'edit')); return { kind: 'people', view, rights }; }
  return { kind: 'private', view: false, rights };
}
/**
 * A share picker: only admins, everyone (view only or can edit), or picked people, each with their own
 * rights (Sarah can edit, Dad can only view). value() gives the share.
 */
function sharePicker(cur = 'household:view', id = 'share') {
  const people = state.overview?.people ?? [];
  const parts = shareParts(cur);
  const isPeople = parts.kind === 'people';
  const sel = h('select', { id, name: 'share' }, SHARES.map(([v, t]) => h('option', { value: v, selected: (isPeople ? v === 'people' : v === cur.split(';')[0]) ? true : null }, t)));
  const rows = people.map((p) => {
    const r = parts.rights[p.id] ?? (parts.kind === 'household' ? (parts.view ? 'view' : 'edit') : 'none');
    const pick = h('select', { 'data-person': p.id, 'aria-label': `What ${p.name} can do` },
      [['none', 'Not shared'], ['view', 'View only'], ['edit', 'Can edit']].map(([v, t]) => h('option', { value: v, selected: v === r ? true : null }, t)));
    return h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name' }, p.name)), pick);
  });
  const more = h('div', { class: 'pick', hidden: !isPeople }, h('p', { class: 'muted' }, EDIT_INFO), h('div', { class: 'checks' }, rows));
  sel.addEventListener('change', () => { more.hidden = sel.value !== 'people'; });
  const wrap = h('div', { class: 'field wide' }, h('label', { for: id }, 'Who can see it'), sel, h('span', { class: 'hint', title: EDIT_INFO }, 'ⓘ Can edit means adding, changing and deleting. View only means just seeing it.'), more);
  wrap.value = () => {
    if (sel.value !== 'people') return sel.value;
    const picked = [...more.querySelectorAll('select[data-person]')].filter((x) => x.value !== 'none').map((x) => `${x.dataset.person}=${x.value}`);
    if (!picked.length) throw Object.assign(new Error('Pick at least one person, or another choice.'), { code: 'share' });
    return `people:${picked.join(',')}`;
  };
  return wrap;
}

// ------------------------------------------------------------------ the household's own things
const KINDS = {
  calendars: { one: 'calendar', title: 'New household calendar', fields: (d) => [field('Name', 'name', { value: d.name ?? '', hint: 'Like "Family" or "Bins".' }), colourField(d.color ?? '#3A8F5C', 'Everyone sees this colour to start with, and can change it on their own phone.')] },
  todo: { one: 'list', title: 'New household to-do list', fields: (d) => [field('Name', 'name', { value: d.name ?? '', hint: 'Like "Groceries" or "Weekend jobs".' }), colourField(d.color ?? '#2FBF71', 'Shown next to the list in Plenty To Do.')] },
  notes: { one: 'note', title: 'New household note', fields: (d) => [field('Title', 'title', { value: d.title ?? '', hint: 'In Plenty Notes, it\'s in the Household folder.' }), textArea('Note', 'text', d.text ?? '')] },
  contacts: { one: 'contact', title: 'New family contact', fields: (d) => [field('Name', 'name', { value: d.name ?? '' }), field('Phone numbers', 'phones', { value: (d.phones ?? []).join(', '), hint: 'Separate more than one with commas.' }), field('Email addresses', 'emails', { value: (d.emails ?? []).join(', ') }), textArea('Notes', 'notes', d.notes ?? '')] },
};
function colourField(v, hint) {
  return h('label', { class: 'field', for: 'f-color' }, 'Colour', h('input', { id: 'f-color', name: 'color', type: 'color', value: v }), h('span', { class: 'hint' }, hint));
}
function textArea(label, name, v) {
  return h('label', { class: 'field wide', for: `f-${name}` }, label, h('textarea', { id: `f-${name}`, name, rows: 8, text: v }));
}
const listOf = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
/** Make or change one of the household's things, in a dialog. */
async function itemDialog(coll, id) {
  const k = KINDS[coll];
  let cur = { data: {}, share: coll === 'notes' || coll === 'todo' ? 'household' : 'household:view' };
  if (id) cur = await api('GET', `/api/v1/web/items/${coll}/${id}`);
  const dlg = h('dialog', { 'aria-labelledby': 'item-title', class: 'wide' });
  const err = h('div');
  const share = sharePicker(cur.share, 'item-share');
  const form = h('form', { class: 'card-body', novalidate: true },
    h('h2', { id: 'item-title' }, id ? `Change ${cur.data.name ?? cur.data.title ?? 'this'}` : k.title),
    h('div', { class: 'form' }, k.fields(cur.data), share),
    h('p', { class: 'muted' }, 'It belongs to the household: every admin can change, rename, delete or re-share it, and it stays if an admin leaves.'),
    err,
    h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, id ? 'Save' : 'Make it'), h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.replaceChildren();
    try {
      const f = form.elements;
      const body = { share: share.value() };
      for (const n of ['name', 'title', 'text', 'color', 'notes']) if (f[n]) body[n] = f[n].value;
      if (f.phones) body.phones = listOf(f.phones.value);
      if (f.emails) body.emails = listOf(f.emails.value);
      await api(id ? 'PATCH' : 'POST', `/api/v1/web/items/${coll}${id ? `/${id}` : ''}`, body);
      dlg.close();
      await route();
    } catch (ex) {
      err.replaceChildren(message('error', ex.message));
    }
  });
  dlg.append(form);
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  form.querySelector('input')?.focus();
}

/** Which phone something came from: " · from Pixel 8", and whether that phone's copy is waiting to come back. */
function phoneWords(it) {
  if (!it.phone) return '';
  if (it.phoneGone === 'replaced') return ` · from an old install on ${it.phone} (comes back when the app is updated)`;
  if (it.phoneGone === 'removed') return ` · from ${it.phone}, which is off the server`;
  return ` · from ${it.phone}`;
}

async function listTab(title, colls, { sub, emptyText, groupWord, make, keep }) {
  const parts = [];
  for (const [coll, heading] of colls) {
    let items = [];
    try {
      items = (await api('GET', `/api/v1/web/list/${coll}`)).items;
    } catch (e) {
      parts.push(message('error', e.message));
      continue;
    }
    if (make && coll === make) items = items.filter((it) => !(coll === 'calendars' && it.kind === 'link'));
    if (keep) items = items.filter(keep);
    const rows = items.map((it) => {
      const dot = it.color ? h('span', { class: 'dot', 'aria-hidden': 'true' }) : null;
      if (dot) dot.style.background = it.color;
      const mine = make === coll && it.household;
      return h('div', { class: 'item' },
        h('div', { class: 'grow' },
          h('span', { class: 'name' }, dot, it.label || '(no name)', it.locked ? h('span', { class: 'badge' }, 'LOCKED') : null, it.household ? h('span', { class: 'badge' }, 'HOUSEHOLD') : null),
          it.group && groupWord && !it.household ? h('span', { class: 'muted' }, `${groupWord}: ${it.group}`) : null,
          it.sub ? h('span', { class: 'muted' }, it.sub) : null),
        h('div', { class: 'grow' }, h('span', {}, it.share), h('span', { class: 'muted' }, `${it.owner}${phoneWords(it)} · changed ${ago(it.updated)}`)),
        mine ? h('div', { class: 'actions' },
          h('button', { class: 'btn btn-small', onclick: () => itemDialog(coll, it.id) }, icon(I.edit, { size: 16 }), 'Change', h('span', { class: 'sr' }, ` ${it.label}`)),
          h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
            const what = coll === 'calendars' ? ' and its events' : coll === 'todo' ? ' and its to-dos' : '';
            if (!confirm(`Delete ${it.label}${what}? It goes from every phone. You can put it back from Recently deleted for 30 days.`)) return;
            await act(() => api('DELETE', `/api/v1/web/items/${coll}/${it.id}`));
          } }, 'Delete', h('span', { class: 'sr' }, ` ${it.label}`))) : null);
    });
    const right = make === coll ? h('button', { class: 'btn btn-primary btn-small', onclick: () => itemDialog(coll) }, icon(I.plus, { size: 16 }), `New ${KINDS[coll].one}`) : null;
    parts.push(card(heading, rows.length ? rows : h('p', { class: 'empty' }, emptyText), { sub, right }));
  }
  return parts;
}

function downloadTab() {
  const o = state.overview;
  const want = new URLSearchParams(location.hash.split('?')[1] ?? '').get('person');
  const who = h('select', { id: 'dl-who' }, h('option', { value: '*' }, 'Everyone'), [...o.people, ...(o.removed ?? [])].map((p) => h('option', { value: p.id, selected: p.id === want ? true : null }, p.gone ? `${p.name} (recycle bin)` : p.name)));
  // a password on the file: recommended (it may be copied to a phone, emailed or left in Downloads), but it can be skipped
  const protect = h('input', { type: 'checkbox', id: 'dl-protect', checked: true });
  const pass = h('input', { type: 'password', id: 'dl-pass', autocomplete: 'new-password', 'aria-describedby': 'dl-pass-hint' });
  const passField = h('label', { class: 'field wide', for: 'dl-pass' }, 'Password for the file', pass,
    h('span', { class: 'hint', id: 'dl-pass-hint' }, 'At least 8 characters. The file comes as an encrypted .zip: open it with this password in 7-Zip, a phone\'s file manager, or the zip tools on a Mac or Linux. Windows\' own File Explorer can\'t open it: use 7-Zip.'));
  protect.addEventListener('change', () => {
    passField.hidden = !protect.checked;
  });
  const out = h('div');
  const go = async (coll) => {
    out.replaceChildren();
    const q = who.value === '*' ? '' : `?person=${encodeURIComponent(who.value)}`;
    if (!protect.checked) {
      if (!confirm('Download without a password? Anyone who gets the file can read it. A password is recommended if it will be copied, emailed or shared.')) return;
      location.href = `/api/v1/web/download/${coll}${q}`;
      return;
    }
    if (pass.value.length < 8) {
      out.replaceChildren(message('error', 'Choose a password of at least 8 characters, or untick Protect with a password.'));
      pass.focus();
      return;
    }
    try {
      const r = await fetch(`/api/v1/web/download/${coll}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ person: who.value, password: pass.value }) });
      if (!r.ok) {
        const e = await r.json().catch(() => null);
        throw new Error(e?.message ?? 'The server didn\'t answer properly. Check it is running.');
      }
      const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? `plenty-${coll}.zip`;
      const url = URL.createObjectURL(await r.blob());
      const a = h('a', { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      out.replaceChildren(message('good', `Downloaded ${name}, protected with your password.`));
    } catch (ex) {
      out.replaceChildren(message('error', ex.message));
    }
  };
  const buttons = [...Object.entries(o.collections), ['music', 'Music: song finds and requests']].map(([coll, name]) => h('button', { class: 'btn', onclick: () => go(coll) },
    icon(I.down, { size: 18 }), h('span', {}, name, h('span', { class: 'sr' }, ', '), h('span', { class: 'muted' }, ` · ${COLL_FILE[coll] ?? '.json file'}`))));
  return [card('Download your data', h('div', { class: 'card-body' },
    h('label', { class: 'field wide', for: 'dl-who' }, 'Whose data', who),
    h('label', { class: 'check', for: 'dl-protect' }, protect, ' Protect with a password (recommended)'),
    passField,
    h('div', { class: 'actions' }, buttons),
    out,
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

  // updating the server, from here (the updater container does the work)
  const upd = h('div', { class: 'card-body' }, h('p', { class: 'muted' }, 'Checking for a newer version…'));
  api('GET', '/api/v1/web/update').then((u) => {
    const line = u.available ? `Version ${u.latest} is out. This server is on ${u.version}.` : u.latest ? `Up to date (${u.version}).` : `This server is on ${u.version}. Couldn't check for a newer one just now.`;
    const out = h('div');
    const btn = h('button', { class: 'btn btn-primary', disabled: !u.canUpdate ? true : null, onclick: async () => {
      if (!confirm('Update Plenty Connect now? It restarts, and phones sync again in a minute or two.')) return;
      btn.disabled = true;
      try {
        await api('POST', '/api/v1/web/update', {});
        out.replaceChildren(h('p', {}, 'Updating… this page comes back by itself.'));
        const from = u.version;
        const wait = async (tries = 0) => {
          if (tries > 90) { out.replaceChildren(h('p', { class: 'error' }, 'It\'s taking a while. Check the updater\'s log in Dockge.')); return; }
          try {
            const r = await fetch('/api/v1/health', { cache: 'no-store' });
            const j = await r.json();
            if (j.version && j.version !== from) { location.reload(); return; }
          } catch { /* restarting */ }
          setTimeout(() => wait(tries + 1), 4000);
        };
        setTimeout(() => wait(), 8000);
      } catch (e) {
        btn.disabled = false;
        out.replaceChildren(h('p', { class: 'error' }, e.message));
      }
    } }, u.available ? `Update to ${u.latest}` : 'Update now');
    upd.replaceChildren(h('p', {}, line), u.canUpdate ? null : h('p', { class: 'muted' }, u.how), h('div', { class: 'actions' }, btn), out);
  }).catch((e) => upd.replaceChildren(h('p', { class: 'error' }, e.message)));

  const ts = o.twoStep ?? { on: false, home: false, away: true, yours: false, adminsWithout: [] };
  const sw = (id, label, info, on, change) => h('div', { class: 'setting' },
    h('div', { class: 'grow' }, h('span', { class: 'name', id }, label), h('span', { class: 'muted' }, info)),
    h('button', { class: 'btn btn-small', role: 'switch', 'aria-checked': String(!!on), 'aria-labelledby': id, onclick: () => act(change) }, on ? 'On' : 'Off'));
  const twoStepCard = card('Sign-in and security', h('div', {},
    sw('t-2step', 'Two-step sign-in (recommended)', 'Signing in to this page with a name and passphrase also needs a yes in the Plenty Connect app: the page shows a number, and you tap the same one on your phone. Only for this web page; phones keep syncing as they are.',
      ts.on, () => api('PUT', '/api/v1/web/two-step', { on: !ts.on, away: true })),
    ts.on ? sw('t-2step-away', 'Away from home (https)', 'Signing in from outside your home network, like your Cloudflare or other https address. On when two-step is on.', ts.away, () => api('PUT', '/api/v1/web/two-step', { away: !ts.away })) : null,
    ts.on ? sw('t-2step-home', 'At home (http)', 'Signing in on your own network too. Off: at home the passphrase alone is enough, so a lost phone can\'t lock you out at home.', ts.home, () => api('PUT', '/api/v1/web/two-step', { home: !ts.home })) : null,
    !ts.yours ? h('p', { class: 'muted setting-note' }, 'To turn it on, join the Plenty Connect app on your phone first: it\'s where you say yes.') : null,
    ts.on && ts.adminsWithout?.length ? h('p', { class: 'error setting-note' }, `${ts.adminsWithout.join(', ')} ${ts.adminsWithout.length === 1 ? 'is an admin' : 'are admins'} without the Plenty Connect app, so can't sign in with a passphrase where two-step asks. Add a device for them, or they can sign in at home.`) : null,
    h('p', { class: 'muted setting-note' }, 'Locked out? See "Forgot your passphrase?" on the sign-in page.')),
  { sub: 'How admins sign in to this page.' });

  return [
    twoStepCard,
    card('Signing in with a phone', h('div', { class: 'setting' },
      h('div', { class: 'grow' }, h('span', { class: 'name', id: 't-signin-away' }, 'From away from home too'),
        h('span', { class: 'muted' }, 'Off: the sign-in QR code only shows when this page is opened at home. Someone outside can\'t then send an admin a sign-in link to tap. Signing in with your name and passphrase works anywhere either way.')),
      h('button', { class: 'btn btn-small', role: 'switch', 'aria-checked': String(!!o.signInAway), 'aria-labelledby': 't-signin-away', onclick: async () => {
        await act(() => api('PUT', '/api/v1/web/signin-away', { on: !o.signInAway }));
      } }, o.signInAway ? 'On' : 'Off'))),
    card('Update', upd, { sub: 'Pulls the newest Plenty Connect and restarts it. Your data stays as it is.' }),
    card('Server address', addrForm, { sub: 'Phones try the home address first, then away from home. Same as Restock.' }),
    card('Accessibility', access, { sub: 'These are saved in this browser only.' }),
    card('Your passphrase', passForm, { sub: `For signing in as ${o.me?.name ?? 'you'}. Changing it signs you out of every browser. Phones keep syncing.` }),
    card('Signed in', h('div', { class: 'card-body' }, h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: async () => {
      await api('POST', '/api/v1/web/logout');
      await start();
    } }, 'Sign out')))),
    h('p', { class: 'muted' }, `Plenty Connect ${o.version} · Free and open source (GPL-3.0) · `, h('a', { href: 'https://github.com/plentysoftware/plenty-connect', rel: 'noopener', target: '_blank' }, 'GitHub')),
  ];
}


// ------------------------------------------------------------------ Home Assistant
const switchBtn = (labelId, on, onclick) => h('button', { class: 'btn btn-small', role: 'switch', 'aria-checked': String(on), 'aria-labelledby': labelId, onclick }, on ? 'On' : 'Off');
// ------------------------------------------------------------------ Plenty Warranty
/** Everyone's warranties (what they share with the household or keep to themselves, as admins see them), and when
 * reminders come for everyone until each person picks their own. */
async function warrantiesTab() {
  let items = [];
  let d = null;
  try {
    items = (await api('GET', '/api/v1/web/list/warranties')).items.filter((it) => (it.kind ?? 'warranty') === 'warranty');
    d = (await api('GET', '/api/v1/web/warranty-defaults')).defaults;
  } catch (e) {
    return [message('error', e.message)];
  }
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const today = day(0);
  const soon = day(d.soonDays);
  const stateOf = (it) => (it.archived ? 'Archived' : it.ends === 'lifetime' ? 'For life' : !it.ends ? 'No end date' : it.ends < today ? 'Ended' : it.ends <= soon ? 'Ending soon' : 'Covered');
  const order = { 'Ending soon': 0, Covered: 1, 'For life': 2, 'No end date': 3, Ended: 4, Archived: 5 };
  const show = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  items.sort((a, b) => order[stateOf(a)] - order[stateOf(b)] || String(a.ends || '9').localeCompare(String(b.ends || '9')) || a.label.localeCompare(b.label));
  const rows = items.map((it) => {
    const st = stateOf(it);
    const line = [it.vendor, it.ends && it.ends !== 'lifetime' ? `${it.ends < today ? 'ended' : 'ends'} ${show(it.ends)}` : null,
      it.files ? `${it.files} file${it.files === 1 ? '' : 's'}` : null, it.openClaims ? `${it.openClaims} open claim${it.openClaims === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
    return h('div', { class: 'item' },
      h('div', { class: 'grow' },
        h('span', { class: 'name' }, it.label || '(no name)', h('span', { class: 'badge' }, st.toUpperCase())),
        line ? h('span', { class: 'muted' }, line) : null),
      h('div', { class: 'grow' }, h('span', {}, it.share), h('span', { class: 'muted' }, `${it.owner}${phoneWords(it)} · changed ${ago(it.updated)}`)));
  });
  const n = (k) => items.filter((it) => stateOf(it) === k).length;
  const list = card('Warranties', rows.length ? rows : h('p', { class: 'empty' }, 'No warranties yet. They show up once Plenty Warranty syncs.'), {
    sub: rows.length ? `${n('Covered') + n('For life')} covered, ${n('Ending soon')} ending soon, ${n('Ended')} ended. Receipts, photos and claims are kept with each one; Download data has them all.` : 'From Plenty Warranty, with their receipts, photos and claims.',
  });

  // when reminders come, for everyone (each person can still pick their own in the app)
  const err = h('div');
  const days = [90, 60, 30, 14, 7, 3, 1, 0];
  const checks = days.map((v) => h('label', { class: 'setting' }, h('input', { type: 'checkbox', name: `d${v}`, checked: d.remind.includes(v) ? true : null }), ` ${v === 0 ? 'On the day it ends' : `${v} day${v === 1 ? '' : 's'} before`}`));
  const select = (label, name, opts, val) => {
    const id = `wd-${name}`;
    return h('div', { class: 'setting' }, h('label', { class: 'grow name', for: id }, label),
      h('select', { id, name }, opts.map(([v, t]) => h('option', { value: v, selected: String(v) === String(val) ? true : null }, t))));
  };
  const hours = Array.from({ length: 16 }, (_, i) => i + 6).map((x) => [x, new Date(2000, 0, 1, x).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })]);
  const f = h('form', { class: 'card-body', novalidate: true },
    h('fieldset', { class: 'plain' }, h('legend', { class: 'name' }, 'Remind people'), checks),
    select('At about', 'hour', hours, d.hour),
    select('"Ending soon" means', 'soonDays', [7, 14, 30, 60, 90].map((x) => [x, `${x} days or less`]), d.soonDays),
    h('label', { class: 'setting' }, h('input', { type: 'checkbox', name: 'expired', checked: d.expired ? true : null }), ' A reminder on the day a warranty ends'),
    select('Nudge about open claims', 'claimDays', [[0, 'Never'], [7, 'Every 7 days'], [14, 'Every 14 days'], [30, 'Every 30 days']], d.claimDays),
    select('New warranties go', 'newPlace', [['private', 'To the person who adds them'], ['household', 'To the household']], d.newPlace),
    err, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save for everyone')));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      remind: days.filter((v) => f[`d${v}`].checked), hour: Number(f.hour.value), soonDays: Number(f.soonDays.value),
      expired: f.expired.checked, claimDays: Number(f.claimDays.value), newPlace: f.newPlace.value,
    };
    try {
      await api('PUT', '/api/v1/web/warranty-defaults', body);
      err.replaceChildren(message('good', 'Saved. Phones pick it up at their next sync.'));
    } catch (ex) {
      err.replaceChildren(message('error', ex.message));
    }
  });
  const defaults = card('Reminders for everyone', f, { sub: 'When Plenty Warranty reminds people before their warranties end, until they pick their own in the app (Settings › Notification settings). Admins can change these in the app too.' });
  return [list, defaults];
}

/** Plants and plant homes from Plenty Plants, and what the server does for it: identifying plants with one Pl@ntNet
 * key for everyone, and the household's own AI. Soil sensors come from Home Assistant (the Home Assistant tab). */
async function plantsTab() {
  const parts = await listTab('Plants', [['plants', 'Plants'], ['planthomes', 'Homes and spots']], { sub: 'Plants people keep in Plenty Plants, with their care journals and photos, and the homes and spots they\'re in.', emptyText: 'Nothing yet. It shows up once Plenty Plants syncs.' });
  let st;
  try {
    st = await api('GET', '/api/v1/web/plants');
  } catch (e) {
    return [...parts, message('error', e.message)];
  }
  // identify: one Pl@ntNet key for the household
  const idErr = h('div');
  const idForm = h('form', { class: 'card-body', novalidate: true },
    st.identify.set ? message('good', 'Phones can identify plants through this server.') : null,
    h('div', { class: 'form' },
      field('Pl@ntNet API key', 'key', { type: 'password', hint: st.identify.set ? 'Leave empty and tap Save to keep the current key, or tap Stop to take it off.' : 'Free from my.plantnet.org (Settings › API key): 500 identifications a day, shared by everyone here.' })),
    idErr, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'),
      st.identify.set ? h('button', { class: 'btn btn-danger', type: 'button', onclick: async () => { await api('PUT', '/api/v1/web/plants/identify', { plantnetKey: '' }); route(); } }, 'Stop') : null));
  idForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!idForm.key.value.trim()) { if (st.identify.set) idErr.replaceChildren(message('good', 'Kept the current key.')); return; }
    try { await api('PUT', '/api/v1/web/plants/identify', { plantnetKey: idForm.key.value }); route(); } catch (ex) { idErr.replaceChildren(message('error', ex.message)); }
  });
  // the household's AI
  const aiErr = h('div');
  const aiForm = h('form', { class: 'card-body', novalidate: true },
    st.ai.set ? message('good', `Using ${st.ai.model} at ${st.ai.url}`) : null,
    h('div', { class: 'form' },
      field('AI address', 'url', { value: st.ai.url ?? 'http://192.168.1.10:11434', hint: 'An Ollama server on your network (or one that works like it).' }),
      field('Model', 'model', { value: st.ai.model ?? '', hint: 'A model it already has. One that understands photos (like llava or gemma3) can look at plant photos too.' }),
      field('Key', 'key', { type: 'password', hint: 'Only if your AI needs one. Leave empty to keep the current one.' })),
    aiErr, h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, st.ai.set ? 'Save' : 'Connect'),
      st.ai.set ? h('button', { class: 'btn btn-danger', type: 'button', onclick: async () => { await api('PUT', '/api/v1/web/plants/ai', { url: '' }); route(); } }, 'Stop') : null));
  aiForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    aiErr.replaceChildren(message('note', 'Checking the AI…'));
    try { await api('PUT', '/api/v1/web/plants/ai', { url: aiForm.url.value, model: aiForm.model.value, key: aiForm.key.value }); route(); } catch (ex) { aiErr.replaceChildren(message('error', ex.message)); }
  });
  const sensors = h('div', { class: 'card-body' }, st.sensors.haConnected
    ? message('good', 'Home Assistant is connected: people allowed to use it can link a plant to a soil moisture sensor.')
    : message('note', 'Connect Home Assistant (the Home Assistant tab) to water plants by their soil moisture sensors.'));
  return [...parts,
    card('Identify plants', idForm, { sub: 'Phones send their photos here and the server asks Pl@ntNet, so nobody needs a key of their own. The key stays on the server.' }),
    card('Household AI', aiForm, { sub: 'Lets Plenty Plants ask your own AI about a plant (choose "My Plenty Connect server" in the app\'s Sources and AI). Nothing goes to an AI company.' }),
    card('Soil sensors', sensors)];
}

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
    haAccessCard(st),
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

/** Who gets Home Assistant: everyone, or the people picked (and whether new people get it). */
function haAccessCard(st) {
  const a = st.access ?? { everyone: true, people: [], newUsers: true };
  const people = state.overview?.people ?? [];
  const save = (x) => act(() => api('PATCH', '/api/v1/web/ha', { access: x }));
  const rows = [
    h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name', id: 'ha-all' }, 'Everyone in the household'), h('span', { class: 'muted' }, 'Turn off to pick who gets Home Assistant\'s lists and calendars')),
      switchBtn('ha-all', a.everyone, () => save({ everyone: !a.everyone, people: a.everyone && !a.people.length ? people.map((p) => p.id) : a.people }))),
  ];
  if (!a.everyone) {
    for (const p of people) {
      const on = a.people.includes(p.id);
      rows.push(h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name', id: `ha-p-${p.id}` }, p.name), h('span', { class: 'muted' }, on ? 'Has Home Assistant' : 'Doesn\'t see Home Assistant\'s lists or calendars')),
        switchBtn(`ha-p-${p.id}`, on, () => save({ people: on ? a.people.filter((x) => x !== p.id) : [...a.people, p.id] }))));
    }
    rows.push(h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', { class: 'name', id: 'ha-new' }, 'New people get access'), h('span', { class: 'muted' }, 'Someone added to the server gets Home Assistant straight away')),
      switchBtn('ha-new', a.newUsers, () => save({ newUsers: !a.newUsers }))));
  }
  return card('Who gets Home Assistant', h('div', {}, rows), { sub: 'Taking it away takes Home Assistant\'s lists and calendars off that person\'s phones.' });
}

// ------------------------------------------------------------------ backups
/** Recently deleted (0.11.1): everything deleted in the last 30 days, with Put back. */
async function deletedTab() {
  const d = await api('GET', '/api/v1/web/deleted');
  const day = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const groups = new Map();
  for (const it of d.items) {
    const k = day(it.deleted);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const sub = `Anything deleted from a phone or this page is kept here for ${d.days} days, then it goes for good. Put back brings it back on every phone it was on (with its calendar, list or folder, if that was deleted too).`;
  if (!d.items.length) return [card('Recently deleted', h('p', { class: 'empty' }, `Nothing deleted in the last ${d.days} days.`), { sub })];
  return [...groups].map(([k, items], i) => card(i ? k : `Recently deleted · ${k}`, items.map((it) => h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('span', { class: 'name' }, it.name, it.oldInstall ? h('span', { class: 'badge' }, 'OLD INSTALL') : null), h('span', { class: 'muted' }, it.oldInstall ? `${it.kind} · an old install's copy, so it may be on your phone already` : it.kind)),
    h('div', { class: 'grow' }, h('span', {}, it.owner), h('span', { class: 'muted' }, `deleted ${ago(it.deleted)}${it.by ? ` by ${it.by}` : ''}`)),
    h('div', { class: 'actions' }, h('button', { class: 'btn btn-small btn-primary', onclick: async () => {
      await act(() => api('POST', '/api/v1/web/deleted/restore', { c: it.c, id: it.id }));
    } }, 'Put back', h('span', { class: 'sr' }, ` ${it.name}`))))), i ? {} : { sub }));
}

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

/**
 * Who sees a calendar link: everyone in the household (the default), or just the people picked. Always view only,
 * as its events come from the website.
 */
function linkShareDialog(c) {
  const people = state.overview?.people ?? [];
  const parts = shareParts(c.shareRaw ?? 'household:view');
  const everyone = parts.kind === 'household';
  const dlg = h('dialog', { 'aria-labelledby': 'ls-title' });
  const all = h('input', { type: 'radio', name: 'ls-who', id: 'ls-all', checked: everyone ? true : null });
  const some = h('input', { type: 'radio', name: 'ls-who', id: 'ls-some', checked: everyone ? null : true });
  const ticks = people.map((p) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', 'data-person': p.id, checked: everyone || parts.rights[p.id] ? true : null }), ` ${p.name}`));
  const list = h('div', { class: 'checks', hidden: everyone }, ticks);
  all.addEventListener('change', () => { list.hidden = true; });
  some.addEventListener('change', () => { list.hidden = false; });
  const err = h('div');
  dlg.append(h('div', { class: 'choose' },
    h('h2', { id: 'ls-title' }, `Who sees ${c.label}`),
    h('p', { class: 'muted' }, 'It shows on their phones as its own calendar, view only (its events come from the website).'),
    h('label', { class: 'check', for: 'ls-all' }, all, ' Everyone in the household'),
    h('label', { class: 'check', for: 'ls-some' }, some, ' Just these people'),
    list, err,
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: 'btn btn-primary', onclick: async () => {
        let share = 'household:view';
        if (some.checked) {
          const picked = [...list.querySelectorAll('input[data-person]')].filter((x) => x.checked).map((x) => `${x.dataset.person}=view`);
          share = picked.length ? `people:${picked.join(',')}` : 'private';
        }
        try {
          await api('PATCH', `/api/v1/web/links/${c.id}`, { share });
          dlg.close();
          await refresh();
        } catch (e) {
          err.replaceChildren(message('error', e.message));
        }
      } }, 'Save'))));
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

/** The calendar links the server checks: check now, how often, who sees it, rename, remove. */
async function linksCard() {
  const [{ items }, { status }] = await Promise.all([api('GET', '/api/v1/web/list/calendars'), api('GET', '/api/v1/web/links')]);
  const links = items.filter((c) => c.kind === 'link');
  if (!links.length) return null;
  return card('Calendar links', links.map((c) => {
    const st = status[c.id] ?? {};
    const often = h('select', { 'aria-label': `How often to check ${c.label}` }, [['hourly', 'Every hour'], ['daily', 'Every day'], ['weekly', 'Every week']].map(([v, t]) => h('option', { value: v, selected: v === (c.refresh ?? 'daily') ? true : null }, t)));
    often.addEventListener('change', () => act(() => api('PATCH', `/api/v1/web/links/${c.id}`, { refresh: often.value })));
    return h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('span', { class: 'name' }, c.label), h('span', { class: 'muted' }, (st.error ? `Problem: ${st.error}` : `${st.count ?? 0} events · checked ${ago(st.at)}`) + ` · ${c.share}`)),
      h('div', { class: 'actions' }, often,
        h('button', { class: 'btn btn-small', onclick: () => act(() => api('POST', `/api/v1/web/links/${c.id}/refresh`)) }, 'Check now', h('span', { class: 'sr' }, ` ${c.label}`)),
        h('button', { class: 'btn btn-small', title: c.share, onclick: () => linkShareDialog(c) }, 'Who sees it', h('span', { class: 'sr' }, ` (${c.label}: ${c.share})`)),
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
  const parts = await listTab('Calendars', [['calendars', 'Calendars on this server']], { make: 'calendars', sub: 'The household\'s calendars (every admin can change them) and the ones people share. Each person can pick their own colour for any calendar on their phone.', emptyText: 'No calendars yet. Tap New calendar, or they show up once Plenty Calendar syncs.', groupWord: 'Group' });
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

// ------------------------------------------------------------------ to-do lists
/** The household's lists (made here), and every other list people sync, with how many to-dos are on each. */
async function todoTab() {
  const [made] = await listTab('To-do lists', [['todo', 'Household lists']], { make: 'todo', keep: (it) => it.kind === 'list', sub: 'Lists the household owns: they show in Plenty To Do for everyone they\'re shared with, and every admin can change them.', emptyText: 'No household lists yet. Tap New list.' });
  const { items } = await api('GET', '/api/v1/web/list/todo');
  const lists = new Map();
  for (const it of items) {
    if (it.kind === 'list') continue;
    const name = it.group || 'To do';
    const k = `${name}\n${it.share}`;
    if (!lists.has(k)) lists.set(k, { name, share: it.share, owner: it.owner, n: 0, updated: 0 });
    const l = lists.get(k);
    l.n++;
    l.updated = Math.max(l.updated, it.updated ?? 0);
  }
  const rows = [...lists.values()].sort((a, b) => a.name.localeCompare(b.name)).map((l) => h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('span', { class: 'name' }, l.name), h('span', { class: 'muted' }, `${l.n} to-do${l.n === 1 ? '' : 's'}`)),
    h('div', { class: 'grow' }, h('span', {}, l.share), h('span', { class: 'muted' }, `${l.owner} · changed ${ago(l.updated)}`))));
  return [made, card('All lists', rows.length ? rows : h('p', { class: 'empty' }, 'No to-dos yet. They show up once Plenty To Do syncs.'), { sub: 'Every list with to-dos on the server, and who they\'re shared with. Lists from Home Assistant are set on the Home Assistant tab.' })];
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
    case 'users': content = await usersTab(); break;
    case 'calls': content = await listTab('Calls', [['calls', 'Call history']], { sub: 'Calls people sync from Plenty Talk or Plenty Phone. Only who has them and who they\'re shared with show here.', emptyText: 'No calls yet. They show up once Plenty Talk or Plenty Phone syncs calls.', groupWord: 'Number' }); break;
    case 'messages': content = await listTab('Messages', [['messages', 'Text messages']], { sub: 'Texts people sync from Plenty Talk or Plenty Messages.', emptyText: 'No messages yet. They show up once Plenty Talk or Plenty Messages syncs texts.', groupWord: 'Conversation' }); break;
    case 'contacts': content = await listTab('Contacts', [['contacts', 'Contacts']], { make: 'contacts', sub: 'Family contacts belong to the household and show in Plenty Talk and Plenty Contacts on everyone\'s phone they\'re shared with. People\'s own contacts show too, if they sync them.', emptyText: 'No contacts yet. Tap New contact to add one for the whole family.', groupWord: 'Group' }); break;
    case 'calendars': content = await calendarsTab(); break;
    case 'notes': content = await listTab('Notes', [['notes', 'Notes on this server']], { make: 'notes', sub: 'Household notes are in a Household folder in Plenty Notes. Locked notes stay locked here.', emptyText: 'No notes yet. Tap New note, or they show up once Plenty Notes syncs.', groupWord: 'Folder' }); break;
    case 'todo': content = await todoTab(); break;
    case 'recipes': content = await listTab('Recipes', [['recipes', 'Recipes on this server'], ['mealplan', 'Meal plan']], { sub: 'Recipes from Plenty Recipes, and the meals on everyone\'s plan. Photos are kept with each recipe.', emptyText: 'Nothing yet. It shows up once Plenty Recipes syncs.' }); break;
    case 'warranties': content = await warrantiesTab(); break;
    case 'plants': content = await plantsTab(); break;
    case 'maps': content = await mapsTab(); break;
    case 'home-assistant': content = await haTab(); break;
    case 'music': content = await musicTab(); break;
    case 'deleted': content = await deletedTab(); break;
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
