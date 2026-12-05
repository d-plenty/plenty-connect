// "Download your data" on the web page: each kind of data in a file other apps can open.
//   contacts -> .vcf (vCard 3.0)      calls, todo -> .csv      events -> .ics
//   notes    -> .zip of .md files      recordings, wallet, recipes, warranties, plants -> .zip with their files
//   everything else -> .json
// The record shapes are in docs/protocol.md ("What's in a record").
// With a password, whatever it is goes in a .zip encrypted with AES-256 (zip()).

import { randomBytes, pbkdf2Sync, createCipheriv, createHmac } from 'node:crypto';

const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s;
};
const csv = (head, rows) => [head.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n') + '\r\n';
const iso = (ms) => (ms ? new Date(ms).toISOString() : '');
/**
 * An all-day event's day, as midnight UTC that day (ms). Plenty Calendar 0.10 and later send all-day days as midnight
 * UTC; earlier phones sent their own midnight (the first day) and noon (the last day), which from Australia is the
 * day before in UTC. A day that isn't midnight UTC is read in the time zone the event was sent with (its tz), as
 * Plenty Calendar's AllDay does; with no tz, the server's own (TZ), else UTC.
 */
export function allDayDay(ms, tz = null) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return n;
  if (((n % 86_400_000) + 86_400_000) % 86_400_000 === 0) return n;
  let zone = tz || process.env.TZ || 'UTC';
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(n));
  } catch {
    zone = 'UTC';
    parts = new Date(n).toISOString().slice(0, 10);
  }
  return Date.parse(`${parts}T00:00:00Z`);
}

const icsDate = (ms, allDay) => (allDay ? new Date(ms).toISOString().slice(0, 10).replace(/-/g, '') : new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''));
/** vCard and iCalendar lines are folded at 75 octets. */
const fold = (line) => {
  const b = Buffer.from(line);
  if (b.length <= 75) return line;
  const out = [];
  let start = 0;
  while (start < b.length) {
    let end = Math.min(start + (out.length ? 74 : 75), b.length);
    while (end < b.length && (b[end] & 0xc0) === 0x80) end--; // don't split a UTF-8 character
    out.push((out.length ? ' ' : '') + b.subarray(start, end).toString());
    start = end;
  }
  return out.join('\r\n');
};

function vcf(rows) {
  const out = [];
  for (const { id, data: c } of rows) {
    // a name, phone or email can be plain words (family contacts made on the web page before 0.9.3) or the phones' shape
    const n = typeof c.name === 'string' ? { display: c.name } : c.name ?? {};
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', `UID:${esc(id)}`, `FN:${esc(n.display || [n.given, n.family].filter(Boolean).join(' ') || '(no name)')}`, `N:${esc(n.family)};${esc(n.given)};${esc(n.middle)};${esc(n.prefix)};${esc(n.suffix)}`];
    for (const p of c.phones ?? []) {
      const ph = typeof p === 'string' ? { number: p } : p ?? {};
      lines.push(`TEL;TYPE=${esc((ph.type || 'cell').toUpperCase())}:${esc(ph.number)}`);
    }
    for (const e of c.emails ?? []) {
      const em = typeof e === 'string' ? { address: e } : e ?? {};
      lines.push(`EMAIL;TYPE=${esc((em.type || 'home').toUpperCase())}:${esc(em.address)}`);
    }
    for (const a of c.addresses ?? []) lines.push(`ADR;TYPE=${esc((a.type || 'home').toUpperCase())}:;;${esc(a.street)};${esc(a.city)};${esc(a.region)};${esc(a.postcode)};${esc(a.country)}`);
    if (c.org) lines.push(`ORG:${esc(c.org)}`);
    if (c.birthday) lines.push(`BDAY:${esc(c.birthday)}`);
    if (c.notes) lines.push(`NOTE:${esc(c.notes)}`);
    for (const g of c.groups ?? []) lines.push(`CATEGORIES:${esc(g)}`);
    lines.push('END:VCARD');
    out.push(...lines.map(fold));
  }
  return { bytes: Buffer.from(out.join('\r\n') + '\r\n'), type: 'text/vcard; charset=utf-8', ext: 'vcf' };
}

export function ics(rows, name = null) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Plenty//Plenty Connect//EN'];
  if (name) lines.push(`X-WR-CALNAME:${esc(name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H');
  for (const { id, data: e } of rows) {
    lines.push('BEGIN:VEVENT', `UID:${esc(id)}@plenty`, `DTSTAMP:${icsDate(e.updated ?? Date.now())}`);
    const first = e.allDay ? allDayDay(e.start, e.tz) : e.start;
    lines.push(e.allDay ? `DTSTART;VALUE=DATE:${icsDate(first, true)}` : `DTSTART:${icsDate(e.start)}`);
    // all day: Plenty keeps the day it ends on; a calendar file wants the day after (DTEND isn't part of the event)
    if (e.allDay) lines.push(`DTEND;VALUE=DATE:${icsDate(Math.max(allDayDay(e.end ?? e.start, e.tz), first) + 86_400_000, true)}`);
    else if (e.end) lines.push(`DTEND:${icsDate(e.end)}`);
    lines.push(`SUMMARY:${esc(e.title)}`);
    if (e.location) lines.push(`LOCATION:${esc(e.location)}`);
    if (e.notes) lines.push(`DESCRIPTION:${esc(e.notes)}`);
    if (e.rrule && /^[A-Z0-9=;,:+-]+$/i.test(e.rrule)) lines.push(`RRULE:${e.rrule}`);
    if (e.calendar) lines.push(`CATEGORIES:${esc(e.calendar)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { bytes: Buffer.from(lines.map(fold).join('\r\n') + '\r\n'), type: 'text/calendar; charset=utf-8', ext: 'ics' };
}

// ---- a .zip (stored, no compression): a folder of notes, or anything with a password ----
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
/**
 * WinZip AES-256 (AE-2) for one entry's bytes: salt (16) | password check (2) | AES-256-CTR data | HMAC-SHA1 (10).
 * Opens with a password in 7-Zip, most Android file managers, and the zip tools on Mac and Linux.
 */
function aesEntry(bytes, password) {
  const salt = randomBytes(16);
  const k = pbkdf2Sync(Buffer.from(String(password).normalize('NFC')), salt, 1000, 66, 'sha1');
  const encKey = k.subarray(0, 32);
  const macKey = k.subarray(32, 64);
  const check = k.subarray(64, 66);
  // WinZip's CTR: a 16-byte little-endian counter starting at 1, each block encrypted with AES-256-ECB
  const ecb = createCipheriv('aes-256-ecb', encKey, null);
  ecb.setAutoPadding(false);
  const blocks = Math.ceil(bytes.length / 16);
  const counters = Buffer.alloc(blocks * 16);
  for (let i = 0; i < blocks; i++) {
    let n = i + 1;
    for (let j = 0; j < 8 && n > 0; j++) {
      counters[i * 16 + j] = n % 256;
      n = Math.floor(n / 256);
    }
  }
  const stream = ecb.update(counters);
  const out = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ stream[i];
  const mac = createHmac('sha1', macKey).update(out).digest().subarray(0, 10);
  return Buffer.concat([salt, check, out, mac]);
}

/** A .zip of [files]; with [password], every file in it is encrypted (AES-256). */
export function zip(files, { password = null } = {}) {
  const aes = !!password;
  const extra = () => {
    const e = Buffer.alloc(11);
    e.writeUInt16LE(0x9901, 0); e.writeUInt16LE(7, 2); e.writeUInt16LE(2, 4); e.write('AE', 6, 'latin1'); e.writeUInt8(3, 8); e.writeUInt16LE(0, 9);
    return e;
  };
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, bytes } of files) {
    const nb = Buffer.from(name);
    // AE-2 leaves the CRC out (the HMAC checks the data instead)
    const crc = aes ? 0 : crc32(bytes);
    const data = aes ? aesEntry(bytes, password) : bytes;
    const ex = aes ? extra() : Buffer.alloc(0);
    const flags = 0x0800 | (aes ? 1 : 0); // UTF-8 names; encrypted
    const method = aes ? 99 : 0;
    const version = aes ? 51 : 20;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(version, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(nb.length, 26); local.writeUInt16LE(ex.length, 28);
    parts.push(local, nb, ex, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(version, 4); c.writeUInt16LE(version, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(bytes.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt16LE(ex.length, 30); c.writeUInt32LE(offset, 42);
    central.push(c, nb, ex);
    offset += 30 + nb.length + ex.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** The files in a .zip made by zip() without a password (stored, not compressed), to put them in an encrypted one. */
export function unzipStored(buf) {
  const files = [];
  let at = 0;
  while (at + 30 <= buf.length && buf.readUInt32LE(at) === 0x04034b50) {
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extraLen = buf.readUInt16LE(at + 28);
    const start = at + 30 + nameLen + extraLen;
    files.push({ name: buf.subarray(at + 30, at + 30 + nameLen).toString('utf8'), bytes: buf.subarray(start, start + size) });
    at = start + size;
  }
  return files;
}

/** A safe path inside a zip: no "..", no leading slash, nothing odd. */
const safePath = (p, fallback) => {
  const parts = String(p ?? '').split('/').map((s) => s.replace(/[\\:*?"<>|\x00-\x1f]/g, '_').trim()).filter((s) => s && s !== '.' && s !== '..');
  return parts.length ? parts.join('/') : fallback;
};

/** [ownerOf]: an owner's id in words (for the spreadsheets that say whose each row is). */
export function toDownload(coll, rows, getFile = () => null, ownerOf = (o) => o) {
  switch (coll) {
    case 'contacts':
      return vcf(rows);
    case 'events':
      return ics(rows);
    case 'calls':
      return { bytes: Buffer.from(csv(['Date', 'Type', 'Number', 'Name', 'Seconds', 'SIM'], rows.map(({ data: c }) => [iso(c.start), c.type, c.number, c.name, c.duration, c.sim]))), type: 'text/csv; charset=utf-8', ext: 'csv' };
    case 'todo':
      return { bytes: Buffer.from(csv(['List', 'To-do', 'Done', 'Due', 'Notes'], rows.map(({ data: t }) => [t.list, t.title, t.done ? 'yes' : 'no', t.due ? iso(t.due) : '', t.notes]))), type: 'text/csv; charset=utf-8', ext: 'csv' };
    case 'notes': {
      const used = new Set();
      const files = rows.filter((r) => !r.data.locked).map(({ id, data: n }) => {
        let name = safePath(n.path, `${id}.md`);
        if (!/\.md$/i.test(name)) name += '.md';
        while (used.has(name)) name = name.replace(/\.md$/i, ' (2).md');
        used.add(name);
        return { name, bytes: Buffer.from(String(n.text ?? '')) };
      });
      return { bytes: zip(files), type: 'application/zip', ext: 'zip' };
    }
    case 'recordings': {
      // the audio itself, named after each recording (the list of them is in recordings.json)
      const used = new Set();
      const files = [];
      for (const { id, data: r } of rows) {
        const f = r.file ? getFile(r.file) : null;
        if (!f) continue;
        const ext = String(r.ext || 'm4a').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'm4a';
        let name = safePath(r.name, id) + '.' + ext;
        while (used.has(name)) name = name.replace(/(\.[a-z0-9]+)$/i, ' (2)$1');
        used.add(name);
        files.push({ name, bytes: f.bytes });
      }
      files.push({ name: 'recordings.json', bytes: Buffer.from(JSON.stringify(rows.map((r) => ({ id: r.id, ...r.data })), null, 2)) });
      return { bytes: zip(files), type: 'application/zip', ext: 'zip' };
    }
    case 'wallet': {
      // each card's photos and each pass's .pkpass, in a folder named after it, and the list in wallet.json
      const used = new Set();
      const files = [];
      const list = [];
      for (const { id, data: w } of rows) {
        let folder = safePath(w.name, id).replace(/\//g, '_');
        while (used.has(folder)) folder += ' (2)';
        used.add(folder);
        const entry = { id, ...w };
        for (const [key, name] of [['front', 'front.jpg'], ['back', 'back.jpg'], ['pass', 'pass.pkpass']]) {
          const f = w[key] ? getFile(w[key]) : null;
          if (!f) continue;
          files.push({ name: `${folder}/${name}`, bytes: f.bytes });
          entry[key + 'File'] = `${folder}/${name}`;
        }
        list.push(entry);
      }
      files.push({ name: 'wallet.json', bytes: Buffer.from(JSON.stringify(list, null, 2)) });
      return { bytes: zip(files), type: 'application/zip', ext: 'zip' };
    }
    case 'recipes': {
      // recipes.json (Plenty Recipes reads it back in), and each recipe's photo beside it, named after the recipe
      const used = new Set();
      const files = [];
      const list = [];
      for (const { id, data: r } of rows) {
        const entry = { id, ...r };
        const f = r.photoFile ? getFile(r.photoFile) : null;
        if (f) {
          let name = safePath(r.name, id).replace(/\//g, '_');
          while (used.has(name)) name += ' (2)';
          used.add(name);
          files.push({ name: `photos/${name}.jpg`, bytes: f.bytes });
          entry.photo = `photos/${name}.jpg`;
        }
        delete entry.photoFile;
        list.push(entry);
      }
      files.push({ name: 'recipes.json', bytes: Buffer.from(JSON.stringify({ app: 'Plenty Recipes', recipes: list }, null, 2)) });
      return { bytes: zip(files), type: 'application/zip', ext: 'zip' };
    }
    case 'plants': {
      // plants.json (each plant with its care journal), and every plant and journal photo beside it in photos/,
      // named after the plant; the photo fields then name those files instead of the server's hashes
      const used = new Set();
      const files = [];
      const list = [];
      const photo = (hash, base) => {
        const f = hash ? getFile(hash) : null;
        if (!f) return '';
        let name = base;
        let n = 2;
        while (used.has(name)) name = `${base} (${n++})`;
        used.add(name);
        files.push({ name: `photos/${name}.jpg`, bytes: f.bytes });
        return `photos/${name}.jpg`;
      };
      for (const { id, data: p } of rows) {
        const base = safePath(p.name, id).replace(/\//g, '_');
        const entry = { id, ...p };
        entry.photos = (Array.isArray(p.photos) ? p.photos : []).map((h) => photo(h, base)).filter(Boolean);
        entry.log = (Array.isArray(p.log) ? p.log : []).map((l) => (l && l.photo ? { ...l, photo: photo(l.photo, `${base} ${l.kind ?? 'journal'}`) } : l));
        list.push(entry);
      }
      files.push({ name: 'plants.json', bytes: Buffer.from(JSON.stringify({ app: 'Plenty Plants', plants: list }, null, 2)) });
      return { bytes: zip(files), type: 'application/zip', ext: 'zip' };
    }
    case 'warranties': {
      // Plenty Warranty's own backup (warranties.json and files/, which the app reads back in), and a spreadsheet in
      // Warracker's columns (warranties.csv, which Warracker reads in). The household's reminder settings and people's
      // own reminder settings are kept on the server too, but aren't warranties: they're left out.
      const list = rows.filter((r) => (r.data.kind ?? 'warranty') === 'warranty');
      const files = [];
      const done = new Set();
      const ext = (a) => {
        const fromName = String(a.name ?? '').split('.').pop().toLowerCase();
        if (/^[a-z0-9]{1,5}$/.test(fromName) && String(a.name).includes('.')) return fromName;
        return { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'text/plain': 'txt' }[a.mime] ?? 'bin';
      };
      const take = (a) => {
        const path = `files/${String(a.id ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 36) || 'file'}.${ext(a)}`;
        const out = { ...a, path };
        delete out.hash;
        if (!done.has(path) && typeof a.hash === 'string') {
          const f = getFile(a.hash);
          if (f) {
            files.push({ name: path, bytes: f.bytes });
            done.add(path);
          }
        }
        return out;
      };
      const out = list.map(({ id, share, data: w }) => ({
        ...w, id, share,
        files: (Array.isArray(w.files) ? w.files : []).map(take),
        claims: (Array.isArray(w.claims) ? w.claims : []).map((c) => ({ ...c, files: (Array.isArray(c.files) ? c.files : []).map(take) })),
      }));
      files.push({ name: 'warranties.json', bytes: Buffer.from(JSON.stringify({ app: 'warranty', version: 1, warranties: out }, null, 2)) });
      const list2 = (v) => (Array.isArray(v) ? (v.some((x) => String(x).includes(',')) ? JSON.stringify(v) : v.join(',')) : '');
      const yes = (b) => (b ? 'TRUE' : 'FALSE');
      const head = ['ProductName', 'PurchaseDate', 'WarrantyDurationYears', 'WarrantyDurationMonths', 'WarrantyDurationDays', 'ExpirationDate', 'IsLifetime',
        'PurchasePrice', 'SerialNumber', 'ProductURL', 'Vendor', 'Tags', 'Notes', 'Currency', 'ModelNumber', 'WarrantyType', 'Brand', 'Category', 'Archived', 'Owner'];
      const sheet = list.map(({ owner, data: w }) => [
        w.name, w.purchaseDate, w.lifetime ? '' : w.years ?? 0, w.lifetime ? '' : w.months ?? 0, w.lifetime ? '' : w.days ?? 0,
        w.expires === 'lifetime' ? '' : w.expires ?? '', yes(w.lifetime), typeof w.price === 'number' ? w.price.toFixed(2) : '',
        list2(w.serials), w.url, w.vendor, list2(w.tags), w.notes, w.currency, w.model, w.type, w.brand, w.category, yes(w.archived), ownerOf(owner),
      ]);
      files.push({ name: 'warranties.csv', bytes: Buffer.from(csv(head, sheet)) });
      return { bytes: zip(files), type: 'application/zip', ext: 'zip' };
    }
    default:
      return { bytes: Buffer.from(JSON.stringify(rows.map((r) => ({ id: r.id, ...r.data })), null, 2)), type: 'application/json', ext: 'json' };
  }
}
