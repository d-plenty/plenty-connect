// "Download your data" on the web page: each kind of data in a file other apps can open.
//   contacts -> .vcf (vCard 3.0)      calls, todo -> .csv      events -> .ics
//   notes    -> .zip of .md files      recordings, wallet -> .zip with their files
//   everything else -> .json
// The record shapes are in docs/protocol.md ("What's in a record").

const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s;
};
const csv = (head, rows) => [head.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n') + '\r\n';
const iso = (ms) => (ms ? new Date(ms).toISOString() : '');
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
    const n = c.name ?? {};
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', `UID:${esc(id)}`, `FN:${esc(n.display || [n.given, n.family].filter(Boolean).join(' ') || '(no name)')}`, `N:${esc(n.family)};${esc(n.given)};${esc(n.middle)};${esc(n.prefix)};${esc(n.suffix)}`];
    for (const p of c.phones ?? []) lines.push(`TEL;TYPE=${esc((p.type || 'cell').toUpperCase())}:${esc(p.number)}`);
    for (const e of c.emails ?? []) lines.push(`EMAIL;TYPE=${esc((e.type || 'home').toUpperCase())}:${esc(e.address)}`);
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
    lines.push(e.allDay ? `DTSTART;VALUE=DATE:${icsDate(e.start, true)}` : `DTSTART:${icsDate(e.start)}`);
    if (e.end) lines.push(e.allDay ? `DTEND;VALUE=DATE:${icsDate(e.end, true)}` : `DTEND:${icsDate(e.end)}`);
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

// ---- a plain .zip (stored, no compression): enough for a folder of notes ----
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
export function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, bytes } of files) {
    const nb = Buffer.from(name);
    const crc = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(nb.length, 26);
    parts.push(local, nb, bytes);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(bytes.length, 20); c.writeUInt32LE(bytes.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nb);
    offset += 30 + nb.length + bytes.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** A safe path inside a zip: no "..", no leading slash, nothing odd. */
const safePath = (p, fallback) => {
  const parts = String(p ?? '').split('/').map((s) => s.replace(/[\\:*?"<>|\x00-\x1f]/g, '_').trim()).filter((s) => s && s !== '.' && s !== '..');
  return parts.length ? parts.join('/') : fallback;
};

export function toDownload(coll, rows, getFile = () => null) {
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
    default:
      return { bytes: Buffer.from(JSON.stringify(rows.map((r) => ({ id: r.id, ...r.data })), null, 2)), type: 'application/json', ext: 'json' };
  }
}
