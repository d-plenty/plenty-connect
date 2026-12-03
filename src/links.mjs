// Calendar links (like ICSx⁵), fetched by the server: a calendar record with kind "link" and a url (.ics or
// webcal://) is fetched on its refresh schedule, and its events become read-only event records shared the
// same way as the calendar. So one person adds "School terms" once, shares it with the household, and every
// phone gets it without each phone fetching the link.

import { HttpError } from './auth.mjs';
import { b64u, sha256, viewOnlyShare } from './store.mjs';

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT = 20_000;
const DAY = 86_400_000;
const REFRESH = { hourly: 3600_000, daily: 86400_000, weekly: 7 * 86400_000 };

// ---------------------------------------------------------------- a small iCalendar reader
/** Unfolds lines and splits each into { name, params, value }. */
function lines(text) {
  const raw = String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  return raw.filter(Boolean).map((l) => {
    let i = 0;
    let inQuote = false;
    for (; i < l.length; i++) {
      if (l[i] === '"') inQuote = !inQuote;
      else if (l[i] === ':' && !inQuote) break;
    }
    const head = l.slice(0, i);
    const value = l.slice(i + 1);
    const [name, ...ps] = head.split(';');
    const params = {};
    for (const p of ps) {
      const j = p.indexOf('=');
      if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, '');
    }
    return { name: name.toUpperCase(), params, value };
  });
}
const unescape = (s) => String(s ?? '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

/** The offset (ms) of a time zone at a given moment, from the system's own zone data. */
function zoneOffset(tz, utcMs) {
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utcMs;
  } catch {
    return null;
  }
}
/** A DTSTART/DTEND value as { ms, allDay }. Floating times and unknown zones are read as UTC. */
export function icsTime(value, params = {}) {
  const v = String(value).trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m || params.VALUE === 'DATE') {
    m = m ?? /^(\d{4})(\d{2})(\d{2})/.exec(v);
    if (!m) return null;
    return { ms: Date.UTC(+m[1], +m[2] - 1, +m[3]), allDay: true, date: `${m[1]}-${m[2]}-${m[3]}` };
  }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (m[7] === 'Z' || !params.TZID) return { ms: wall, allDay: false };
  // Local time in TZID: find the UTC moment whose local time is `wall` (two passes handle DST edges).
  let off = zoneOffset(params.TZID, wall);
  if (off == null) return { ms: wall, allDay: false };
  let ms = wall - off;
  const off2 = zoneOffset(params.TZID, ms);
  if (off2 != null && off2 !== off) ms = wall - off2;
  return { ms, allDay: false, tz: params.TZID };
}

/** The VEVENTs in an .ics file, as event data (see docs/protocol.md). */
export function parseIcs(text) {
  const events = [];
  let ev = null;
  let depth = 0; // skip VALARM etc. inside an event
  for (const l of lines(text)) {
    if (l.name === 'BEGIN' && l.value.toUpperCase() === 'VEVENT') {
      ev = { reminders: [] };
      depth = 0;
      continue;
    }
    if (!ev) continue;
    if (l.name === 'BEGIN') {
      depth++;
      continue;
    }
    if (l.name === 'END') {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (l.value.toUpperCase() === 'VEVENT') {
        if (ev.uid && ev.start) events.push(ev);
        ev = null;
      }
      continue;
    }
    if (depth > 0) continue;
    switch (l.name) {
      case 'UID': ev.uid = l.value.trim(); break;
      case 'SUMMARY': ev.title = unescape(l.value); break;
      case 'LOCATION': ev.location = unescape(l.value); break;
      case 'DESCRIPTION': ev.notes = unescape(l.value).slice(0, 5000); break;
      case 'RRULE': ev.rrule = l.value.trim(); break;
      case 'RECURRENCE-ID': ev.recurrenceId = l.value.trim(); break;
      case 'STATUS': if (l.value.toUpperCase() === 'CANCELLED') ev.cancelled = true; break;
      case 'DTSTART': {
        const t = icsTime(l.value, l.params);
        if (t) {
          ev.start = t.ms;
          ev.allDay = t.allDay;
          if (t.tz) ev.tz = t.tz;
        }
        break;
      }
      case 'DTEND': {
        const t = icsTime(l.value, l.params);
        if (t) ev.end = t.ms;
        break;
      }
      default:
    }
  }
  return events.filter((e) => !e.cancelled);
}

// ---------------------------------------------------------------- fetching
export function makeLinks(S, { now = () => Date.now(), log = () => {}, fetchFn = fetch } = {}) {
  async function fetchIcs(url) {
    let u;
    try {
      u = new URL(String(url).trim().replace(/^webcals?:\/\//i, 'https://'));
    } catch {
      throw new HttpError(400, 'url', "That doesn't look like a calendar link.");
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new HttpError(400, 'url', 'Use an https://, http:// or webcal:// link.');
    if (u.username || u.password) throw new HttpError(400, 'url', 'Leave the sign-in out of the link.');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const r = await fetchFn(u.toString(), { signal: ctl.signal, headers: { Accept: 'text/calendar, */*' }, redirect: 'follow' });
      if (!r.ok) throw new HttpError(502, 'link', `The calendar link answered ${r.status}.`);
      const len = Number(r.headers.get('content-length') ?? 0);
      if (len > MAX_BYTES) throw new HttpError(413, 'link', 'That calendar is too big (over 5 MB).');
      // Read it a piece at a time and stop at 5 MB, whatever the link says its size is.
      const chunks = [];
      let size = 0;
      if (r.body?.getReader) {
        const reader = r.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_BYTES) {
            ctl.abort();
            throw new HttpError(413, 'link', 'That calendar is too big (over 5 MB).');
          }
          chunks.push(Buffer.from(value));
        }
      } else {
        chunks.push(Buffer.from(await r.arrayBuffer()));
      }
      const buf = Buffer.concat(chunks);
      if (buf.length > MAX_BYTES) throw new HttpError(413, 'link', 'That calendar is too big (over 5 MB).');
      const text = buf.toString('utf8');
      if (!/BEGIN:VCALENDAR/i.test(text)) throw new HttpError(422, 'link', "That link isn't a calendar (.ics).");
      return text;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, 'link', e?.name === 'AbortError' ? 'The calendar link didn\'t answer in time.' : "Couldn't reach that calendar link.");
    } finally {
      clearTimeout(timer);
    }
  }

  /** Refreshes one link calendar: writes its events, removes ones that are gone. */
  async function refresh(calId) {
    const row = S.getRecord('calendars', calId);
    const cal = row && !row.deleted ? S.readData(row) : null;
    if (!cal || cal.kind !== 'link' || !cal.url) return null;
    const share = viewOnlyShare(row.share);
    const base = `link_${b64u(sha256(calId)).slice(0, 10)}_`;
    try {
      const events = parseIcs(await fetchIcs(cal.url));
      const keep = new Set();
      // one transaction for the whole refresh: thousands of events written at once, and all or nothing
      S.tx(() => {
        for (const e of events.slice(0, 20000)) {
          const id = base + b64u(sha256(`${e.uid}\n${e.recurrenceId ?? ''}`)).slice(0, 20);
          keep.add(id);
          // an all-day event's DTEND is the day after it ends; Plenty keeps the day it ends on (as Home Assistant's
          // are kept, and as the phones keep them), or a one-day event showed as two
          const end = e.allDay && e.end != null ? Math.max(e.start, e.end - DAY) : (e.end ?? null);
          const data = { calendar: calId, title: e.title ?? '', start: e.start, end, allDay: !!e.allDay, tz: e.tz ?? null, location: e.location ?? null, notes: e.notes ?? null, rrule: e.rrule ?? null, readOnly: true };
          const cur = S.getRecord('events', id);
          const curData = cur && !cur.deleted ? S.readData(cur) : null;
          if (!curData || JSON.stringify(curData) !== JSON.stringify(data) || cur.share !== share) {
            S.putRecord({ coll: 'events', id, owner: row.owner, share, deleted: false, data, by: 'link' });
          }
        }
        const old = S.db.prepare("SELECT id FROM records WHERE coll = 'events' AND id LIKE ? AND deleted = 0").all(`${base}%`);
        for (const o of old) if (!keep.has(o.id)) S.putRecord({ coll: 'events', id: o.id, owner: row.owner, share, deleted: true, data: null, by: 'link' });
      });
      state[calId] = { at: now(), ok: true, count: keep.size };
      return { ok: true, count: keep.size };
    } catch (e) {
      state[calId] = { at: now(), ok: false, error: e.message };
      if (!(e instanceof HttpError)) log('plenty-connect: calendar link failed', e);
      return { ok: false, error: e.message };
    } finally {
      S.meta.set('links', state);
    }
  }
  const state = S.meta.get('links', {});

  /** Run from a timer: refreshes each link calendar when it's due. */
  async function tick() {
    const cals = S.allVisible('*', 'calendars').filter((c) => c.data.kind === 'link' && c.data.url);
    for (const c of cals) {
      const every = REFRESH[c.data.refresh] ?? REFRESH.daily;
      const last = state[c.id]?.at ?? 0;
      if (now() - last >= every) await refresh(c.id);
    }
  }
  function forget(calId) {
    delete state[calId];
    S.meta.set('links', state);
  }
  return { refresh, tick, status: () => state, fetchIcs, forget };
}
