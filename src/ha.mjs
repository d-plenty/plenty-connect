// Home Assistant, done once for the whole household: the server holds the address and a long-lived access
// token (sealed on disk), and keeps Home Assistant's to-do lists and Plenty To Do in step, both ways.
//
// Every cycle (every minute, and on "Sync now"):
//   1. Changes phones made to to-dos on Home Assistant lists go to Home Assistant (add, update, remove).
//   2. Home Assistant's lists are read back, and anything that changed there is written as a to-do record.
// Phone changes go first, so a change on a phone is never undone by an older copy from Home Assistant.
// Due dates sync; reminders and repeats stay on each phone (they're not in Home Assistant's to-do lists).
//
// Calendars (when turned on): Home Assistant's calendars are read every cycle (a month back to a year ahead) and
// shown in Plenty Calendar as household calendars. Where Home Assistant lets a calendar be changed (Local
// Calendar, CalDAV and others say so in their "supported_features"), a phone can add, change and delete its events
// too (editCalendarEvent); calendars Home Assistant can only read (holidays, most others) stay view-only, and the
// app says why. Notes have nothing to sync with: Home Assistant has no notes.

import { seal, open, b64u, sha256 } from './store.mjs';
import { HttpError } from './auth.mjs';
import { allDayDay } from './download.mjs';

const TIMEOUT = 15_000;

export function makeHA(S, { now = () => Date.now(), log = () => {}, fetchFn = fetch } = {}) {
  const cfg = () => S.house()?.ha ?? null;
  const saveCfg = (ha) => {
    const h = S.house();
    h.ha = ha;
    S.setHouse(h);
  };
  const token = (ha) => (ha?.token ? open(S.key, Buffer.from(ha.token, 'base64url'), 'ha-token').toString('utf8') : null);

  async function call(ha, method, path, body, tok = token(ha)) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const r = await fetchFn(ha.url + path, {
        method,
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctl.signal,
      });
      if (r.status === 401) throw new HttpError(400, 'ha-token', 'Home Assistant didn\'t accept that token. Make a new long-lived access token in your Home Assistant profile.');
      if (!r.ok) throw new HttpError(502, 'ha', `Home Assistant answered ${r.status}.`);
      const text = await r.text();
      return text ? JSON.parse(text) : null;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, 'ha', e?.name === 'AbortError' ? 'Home Assistant didn\'t answer in time.' : 'Couldn\'t reach Home Assistant at that address.');
    } finally {
      clearTimeout(timer);
    }
  }
  const listsOf = async (ha, tok) => {
    const states = await call(ha, 'GET', '/api/states', null, tok);
    return (states ?? []).filter((s) => /^todo\.[a-z0-9_]+$/.test(s.entity_id)).map((s) => ({ entity: s.entity_id, name: s.attributes?.friendly_name ?? s.entity_id }));
  };
  const itemsOf = async (ha, entity) => {
    const r = await call(ha, 'POST', '/api/services/todo/get_items?return_response', { entity_id: entity });
    const resp = r?.service_response ?? r;
    return resp?.[entity]?.items ?? [];
  };

  /** Saves the address and token (after checking them) and finds the to-do lists. */
  async function connect({ url, token: tok, auto = true, owner }) {
    const u = (() => {
      try {
        const x = new URL(String(url ?? '').trim().replace(/\/+$/, ''));
        if (x.protocol !== 'http:' && x.protocol !== 'https:') throw new Error();
        return `${x.protocol}//${x.host}${x.pathname.replace(/\/+$/, '')}`;
      } catch {
        throw new HttpError(400, 'ha-url', 'Use your Home Assistant address, like http://homeassistant.local:8123.');
      }
    })();
    const old = cfg();
    // the token saved for one address is never sent to another: a new address needs the token pasted again
    const t = String(tok ?? '').trim() || (old?.url === u ? token(old) : null);
    if (!String(tok ?? '').trim() && old?.token && old.url !== u) throw new HttpError(400, 'ha-token', 'That\'s a new Home Assistant address: paste the long-lived access token again.');
    if (!t) throw new HttpError(400, 'ha-token', 'Paste a long-lived access token from your Home Assistant profile.');
    const found = await listsOf({ url: u }, t);
    const lists = {};
    for (const l of found) lists[l.entity] = { name: l.name, on: old?.lists?.[l.entity]?.on ?? true };
    saveCfg({ ...(old ?? {}), url: u, token: b64u(seal(S.key, Buffer.from(t), 'ha-token')), auto: !!auto, owner: owner ?? old?.owner ?? S.people()[0]?.id, lists, map: old?.map ?? {}, rev: old?.rev ?? S.rev(), lastOk: now(), error: null });
    S.note('ha-connected', { lists: found.length });
    applyAccess();
    return status();
  }
  function disconnect() {
    saveCfg(null);
    S.note('ha-disconnected');
  }
  function setLists({ lists, auto, calendars, calendarSync }) {
    const ha = cfg();
    if (!ha) throw new HttpError(409, 'ha-off', 'Connect Home Assistant first.');
    for (const [entity, on] of Object.entries(lists ?? {})) if (ha.lists[entity]) ha.lists[entity].on = !!on;
    if (auto != null) ha.auto = !!auto;
    ha.calendars ??= {};
    for (const [entity, on] of Object.entries(calendars ?? {})) if (ha.calendars[entity]) ha.calendars[entity].on = !!on;
    if (calendarSync != null) {
      ha.calendarSync = !!calendarSync;
      // turning it off takes the calendars off the phones
      if (!ha.calendarSync) for (const entity of Object.keys(ha.calendars)) dropCalendar(entity);
    }
    for (const [entity, c] of Object.entries(ha.calendars)) if (!c.on) dropCalendar(entity);
    saveCfg(ha);
    return status();
  }
  // ---------------------------------------------------------------- who can use Home Assistant
  // access: { everyone: true } or { everyone: false, people: [ids], newUsers: bool }. Everything that comes from Home
  // Assistant (to-do items, calendars, their events) is owned by "ha" and shared with exactly those people.
  const accessOf = (ha) => ({ everyone: ha?.access?.everyone ?? true, people: ha?.access?.people ?? [], newUsers: ha?.access?.newUsers ?? true });
  function shareFor(ha, view) {
    const a = accessOf(ha);
    const live = a.people.filter((id) => S.person(id));
    const base = a.everyone ? 'household' : live.length ? `people:${live.join(',')}` : 'private';
    return view && base !== 'private' ? `${base}:view` : base;
  }
  /** Can this person use Home Assistant (see its lists and calendars, and change them where allowed)? */
  const canUse = (person) => {
    const a = accessOf(cfg());
    return a.everyone || a.people.includes(person);
  };
  /** Shares everything from Home Assistant with whoever has access now (phones that lost it drop it). */
  function applyAccess() {
    const ha = cfg();
    const rows = S.db.prepare("SELECT coll, id FROM records WHERE owner = 'ha' AND deleted = 0").all();
    for (const r of rows) S.reshare(r.coll, r.id, shareFor(ha, r.coll !== 'todo'));
    // to-dos Home Assistant made before 0.6 were owned by whoever connected it: they're Home Assistant's now
    if (ha && !ha.access?.moved) {
      for (const id of Object.values(ha.map ?? {})) {
        const cur = S.getRecord('todo', id);
        if (cur && !cur.deleted && cur.owner === ha.owner && cur.by === 'ha') S.reshare('todo', id, shareFor(ha, false), HA_OWNER);
      }
      ha.access = { ...accessOf(ha), moved: true };
      saveCfg(ha);
    }
  }
  function setAccess({ everyone, people, newUsers }) {
    const ha = cfg();
    if (!ha) throw new HttpError(409, 'ha-off', 'Connect Home Assistant first.');
    const a = accessOf(ha);
    if (everyone != null) a.everyone = !!everyone;
    if (Array.isArray(people)) {
      for (const id of people) if (!S.person(String(id))) throw new HttpError(400, 'person', "One of those people isn't on this server any more.");
      a.people = [...new Set(people.map(String))];
    }
    if (newUsers != null) a.newUsers = !!newUsers;
    ha.access = { ...a, moved: ha.access?.moved ?? false };
    saveCfg(ha);
    applyAccess();
    return status();
  }
  /** Someone new: they get Home Assistant if "new users get access" is on. */
  function personAdded(id) {
    const ha = cfg();
    if (!ha) return;
    const a = accessOf(ha);
    if (a.everyone || !a.newUsers || a.people.includes(id)) return;
    a.people.push(id);
    ha.access = { ...a, moved: ha.access?.moved ?? false };
    saveCfg(ha);
    applyAccess();
  }
  function personRemoved(id) {
    const ha = cfg();
    if (!ha?.access?.people?.includes(id)) return;
    ha.access.people = ha.access.people.filter((p) => p !== id);
    saveCfg(ha);
    applyAccess();
  }

  function status() {
    const ha = cfg();
    if (!ha) return { connected: false };
    return {
      access: accessOf(ha),
      connected: true, url: ha.url, auto: ha.auto, lists: Object.entries(ha.lists).map(([entity, l]) => ({ entity, name: l.name, on: l.on })),
      calendarSync: !!ha.calendarSync, calendars: Object.entries(ha.calendars ?? {}).map(([entity, c]) => ({ entity, name: c.name, on: c.on, count: c.count ?? 0 })),
      lastOk: ha.lastOk, error: ha.error,
    };
  }

  // ---------------------------------------------------------------- calendars
  // Records the phones already know how to show: a calendar "ha.<cal>" and events "ha.<event>" whose data.calendar
  // is "<cal>", owned by "ha" and shared view-only with the household.
  const HA_OWNER = 'ha';
  const share = (view) => shareFor(cfg(), view);
  const calKey = (entity) => `c${b64u(sha256(`cal\n${entity}`)).slice(0, 14)}`;
  const calRecord = (entity) => `ha.${calKey(entity)}`;
  const eventPrefix = (entity) => `ha.e${calKey(entity).slice(1, 9)}`;
  const DAY = 86_400_000;

  function dropCalendar(entity) {
    const id = calRecord(entity);
    const cur = S.getRecord('calendars', id);
    if (cur && !cur.deleted) S.putRecord({ coll: 'calendars', id, owner: HA_OWNER, share: share(true), deleted: true, data: null, by: 'ha' });
    const old = S.db.prepare("SELECT id FROM records WHERE coll = 'events' AND id LIKE ? AND deleted = 0").all(`${eventPrefix(entity)}%`);
    for (const o of old) S.putRecord({ coll: 'events', id: o.id, owner: HA_OWNER, share: share(true), deleted: true, data: null, by: 'ha' });
  }

  const when = (x) => {
    if (!x) return { ms: null, allDay: false };
    if (typeof x === 'string') return x.length === 10 ? { ms: Date.parse(`${x}T00:00:00Z`), allDay: true } : { ms: Date.parse(x), allDay: false };
    if (x.date) return { ms: Date.parse(`${x.date}T00:00:00Z`), allDay: true };
    if (x.dateTime) return { ms: Date.parse(x.dateTime), allDay: false };
    return { ms: null, allDay: false };
  };

  async function syncCalendars(ha, did) {
    const found = (await call(ha, 'GET', '/api/calendars')) ?? [];
    for (const c of found) {
      if (!/^calendar\.[a-z0-9_]+$/.test(c.entity_id ?? '')) continue;
      ha.calendars[c.entity_id] ??= { name: c.name ?? c.entity_id, on: true };
      ha.calendars[c.entity_id].name = c.name ?? ha.calendars[c.entity_id].name;
    }
    // what Home Assistant lets each calendar do: 1 add, 2 delete, 4 change (CalendarEntityFeature)
    try {
      const states = (await call(ha, 'GET', '/api/states')) ?? [];
      for (const st of states) {
        if (ha.calendars[st.entity_id]) ha.calendars[st.entity_id].features = Number(st.attributes?.supported_features ?? 0) | 0;
      }
    } catch {
      /* read-only, then */
    }
    const from = new Date(now() - 31 * DAY).toISOString();
    const to = new Date(now() + 366 * DAY).toISOString();
    for (const [entity, c] of Object.entries(ha.calendars)) {
      if (!c.on || !found.some((f) => f.entity_id === entity)) {
        dropCalendar(entity);
        continue;
      }
      const calId = calRecord(entity);
      const f = c.features ?? 0;
      const calData = { name: c.name, color: c.color ?? null, kind: 'ha', entity, canAdd: !!(f & 1), canDelete: !!(f & 2), canChange: !!(f & 4) };
      const cur = S.getRecord('calendars', calId);
      const curData = cur && !cur.deleted ? S.readData(cur) : null;
      if (!curData || JSON.stringify(curData) !== JSON.stringify(calData)) S.putRecord({ coll: 'calendars', id: calId, owner: HA_OWNER, share: share(true), deleted: false, data: calData, by: 'ha' });
      const events = (await call(ha, 'GET', `/api/calendars/${encodeURIComponent(entity)}?start=${encodeURIComponent(from)}&end=${encodeURIComponent(to)}`)) ?? [];
      const keep = new Set();
      const prefix = eventPrefix(entity);
      for (const ev of events.slice(0, 20000)) {
        const s = when(ev.start);
        const e = when(ev.end);
        if (s.ms == null || Number.isNaN(s.ms)) continue;
        const id = `${prefix}${b64u(sha256(`${ev.uid ?? ev.summary}\n${ev.recurrence_id ?? ''}\n${ev.uid ? '' : s.ms}`)).slice(0, 20)}`;
        keep.add(id);
        // all-day ends are the day after in Home Assistant; Plenty Calendar keeps the last day
        const end = e.ms == null || Number.isNaN(e.ms) ? s.ms : (s.allDay ? Math.max(s.ms, e.ms - DAY) : e.ms);
        const data = { calendar: calKey(entity), title: String(ev.summary ?? ''), start: s.ms, end, allDay: s.allDay, tz: null, location: ev.location ?? null, notes: ev.description ?? null,
          readOnly: !(f & 4) && !(f & 2), uid: ev.uid ?? null, recurrenceId: ev.recurrence_id ?? null, rrule: ev.rrule ?? null };
        const old = S.getRecord('events', id);
        const oldData = old && !old.deleted ? S.readData(old) : null;
        if (!oldData || JSON.stringify(oldData) !== JSON.stringify(data)) {
          S.putRecord({ coll: 'events', id, owner: HA_OWNER, share: share(true), deleted: false, data, by: 'ha' });
          did.calendar++;
        }
      }
      const gone = S.db.prepare("SELECT id FROM records WHERE coll = 'events' AND id LIKE ? AND deleted = 0").all(`${prefix}%`);
      for (const o of gone) {
        if (keep.has(o.id)) continue;
        S.putRecord({ coll: 'events', id: o.id, owner: HA_OWNER, share: share(true), deleted: true, data: null, by: 'ha' });
        did.calendar++;
      }
      c.count = keep.size;
    }
  }

  const recordId = (entity, uid) => `ha_${b64u(sha256(`${entity}\n${uid}`)).slice(0, 22)}`;
  const toData = (entity, name, it) => ({
    list: name,
    title: String(it.summary ?? ''),
    done: it.status === 'completed',
    due: it.due ? Date.parse(it.due.length === 10 ? `${it.due}T00:00:00` : it.due) || null : null,
    dueDate: it.due && it.due.length === 10 ? it.due : null,
    notes: it.description ?? null,
    ha: it.uid,
    haList: entity,
  });
  const same = (a, b) => a && b && a.title === b.title && !!a.done === !!b.done && (a.notes ?? null) === (b.notes ?? null) && (a.due ?? null) === (b.due ?? null);

  let running = false;
  /** One sync cycle. Returns what it did. */
  async function cycle() {
    const ha = cfg();
    if (!ha || running) return null;
    running = true;
    const did = { sent: 0, read: 0, calendar: 0 };
    try {
      // 0. new lists in Home Assistant
      if (ha.auto) {
        for (const l of await listsOf(ha)) if (!ha.lists[l.entity]) ha.lists[l.entity] = { name: l.name, on: true };
      }
      const on = Object.entries(ha.lists).filter(([, l]) => l.on);
      const byName = Object.fromEntries(on.map(([e, l]) => [l.name.toLowerCase(), e]));
      // 1. phone changes -> Home Assistant
      let since = ha.rev ?? 0;
      for (;;) {
        const { changes, until, more } = S.changes('*', ['todo'], since, 500, { all: true });
        for (const ch of changes) {
          const row = S.getRecord('todo', ch.id);
          if (row?.by === 'ha') continue;
          const prev = Object.entries(ha.map).find(([, id]) => id === ch.id)?.[0] ?? null;
          const [prevEntity, prevUid] = prev ? prev.split('\n') : [null, null];
          if (ch.deleted) {
            if (prevUid) {
              await call(ha, 'POST', '/api/services/todo/remove_item', { entity_id: prevEntity, item: [prevUid] });
              delete ha.map[prev];
              did.sent++;
            }
            continue;
          }
          const d = ch.data;
          const entity = d.haList && ha.lists[d.haList]?.on ? d.haList : byName[String(d.list ?? '').toLowerCase()];
          if (!entity) continue;
          const due = d.dueDate ? { due_date: d.dueDate } : d.due ? { due_datetime: new Date(d.due).toISOString() } : {};
          if (prevUid && prevEntity === entity) {
            await call(ha, 'POST', '/api/services/todo/update_item', { entity_id: entity, item: prevUid, rename: d.title, status: d.done ? 'completed' : 'needs_action', description: d.notes ?? '', ...due });
          } else {
            if (prevUid) {
              await call(ha, 'POST', '/api/services/todo/remove_item', { entity_id: prevEntity, item: [prevUid] });
              delete ha.map[prev];
            }
            await call(ha, 'POST', '/api/services/todo/add_item', { entity_id: entity, item: d.title, ...(d.notes ? { description: d.notes } : {}), ...due });
            // Home Assistant doesn't say the new item's uid: find it (the newest one with this title we don't know yet).
            const items = await itemsOf(ha, entity);
            const known = new Set(Object.keys(ha.map));
            const it = [...items].reverse().find((x) => x.summary === d.title && !known.has(`${entity}\n${x.uid}`));
            if (it) {
              ha.map[`${entity}\n${it.uid}`] = ch.id;
              if (d.done) await call(ha, 'POST', '/api/services/todo/update_item', { entity_id: entity, item: it.uid, status: 'completed' });
            }
          }
          did.sent++;
        }
        since = until;
        if (!more) break;
      }
      // 2. Home Assistant -> records
      for (const [entity, l] of on) {
        const items = await itemsOf(ha, entity);
        const seen = new Set();
        for (const it of items) {
          const key = `${entity}\n${it.uid}`;
          seen.add(key);
          const id = ha.map[key] ?? recordId(entity, it.uid);
          ha.map[key] = id;
          const cur = S.getRecord('todo', id);
          const curData = cur && !cur.deleted ? S.readData(cur) : null;
          const data = { ...(curData ?? {}), ...toData(entity, l.name, it) };
          if (!curData || !same(curData, data) || curData.haList !== entity) {
            S.putRecord({ coll: 'todo', id, owner: cur?.owner ?? HA_OWNER, share: cur?.share ?? share(false), deleted: false, data, by: 'ha' });
            did.read++;
          }
        }
        for (const [key, id] of Object.entries(ha.map)) {
          if (!key.startsWith(`${entity}\n`) || seen.has(key)) continue;
          const cur = S.getRecord('todo', id);
          if (cur && !cur.deleted) {
            S.putRecord({ coll: 'todo', id, owner: cur.owner, share: cur.share, deleted: true, data: null, by: 'ha' });
            did.read++;
          }
          delete ha.map[key];
        }
      }
      // 3. Home Assistant calendars -> household calendars (view-only)
      ha.calendars ??= {};
      if (ha.calendarSync) await syncCalendars(ha, did);
      ha.rev = S.rev();
      ha.lastOk = now();
      ha.error = null;
      saveCfg(ha);
      return did;
    } catch (e) {
      const h = cfg();
      if (h) {
        h.error = e instanceof HttpError ? e.message : 'Syncing with Home Assistant failed.';
        saveCfg(h);
      }
      if (!(e instanceof HttpError)) log('plenty-connect: Home Assistant sync failed', e);
      return { error: e.message };
    } finally {
      running = false;
    }
  }

  // ---------------------------------------------------------------- changing Home Assistant calendars from a phone

  /** Home Assistant's WebSocket API, for what its REST API can't do (changing and deleting calendar events). */
  async function ws(ha, message) {
    if (typeof WebSocket !== 'function') throw new HttpError(501, 'ha-ws', 'This server\'s Node can\'t talk to Home Assistant that way. Update the image.');
    const url = ha.url.replace(/^http/, 'ws') + '/api/websocket';
    return await new Promise((resolve, reject) => {
      const sock = new WebSocket(url);
      const timer = setTimeout(() => {
        sock.close();
        reject(new HttpError(502, 'ha', 'Home Assistant didn\'t answer in time.'));
      }, TIMEOUT);
      sock.onerror = () => {
        clearTimeout(timer);
        reject(new HttpError(502, 'ha', 'Couldn\'t reach Home Assistant at that address.'));
      };
      sock.onmessage = (e) => {
        let m;
        try {
          m = JSON.parse(String(e.data));
        } catch {
          return;
        }
        if (m.type === 'auth_required') sock.send(JSON.stringify({ type: 'auth', access_token: token(ha) }));
        else if (m.type === 'auth_invalid') {
          clearTimeout(timer);
          sock.close();
          reject(new HttpError(400, 'ha-token', 'Home Assistant didn\'t accept that token.'));
        } else if (m.type === 'auth_ok') sock.send(JSON.stringify({ id: 1, ...message }));
        else if (m.type === 'result' && m.id === 1) {
          clearTimeout(timer);
          sock.close();
          if (m.success) resolve(m.result ?? null);
          else reject(new HttpError(422, 'ha-calendar', m.error?.message ? `Home Assistant said: ${m.error.message}` : 'Home Assistant wouldn\'t make that change.'));
        }
      };
    });
  }

  const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
  const timesOf = (d) => {
    const start = Number(d.start);
    const end = Number(d.end ?? d.start);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new HttpError(400, 'times', 'An event needs a start before its end.');
    // Home Assistant's all-day ends are the day after; Plenty Calendar keeps the last day
    // (an all-day day from before Calendar 0.10 is the phone's own midnight or noon: read in the event's tz)
    if (d.allDay) {
      const first = allDayDay(start, d.tz);
      return { start: isoDay(first), end: isoDay(Math.max(allDayDay(end, d.tz), first) + DAY) };
    }
    return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
  };
  const text = (v, max) => (v == null ? undefined : String(v).slice(0, max));

  /**
   * A phone adds, changes or deletes an event in a Home Assistant calendar it can change. [calendar] is the
   * calendar's record id ("ha.c…"), [id] the event's ("ha.e…", for change and delete). Afterwards the calendars
   * are read again, so every phone gets Home Assistant's own copy.
   */
  async function editCalendarEvent({ op, calendar, id, event, person = null }) {
    const ha = cfg();
    if (!ha || !ha.calendarSync) throw new HttpError(409, 'ha-off', 'Home Assistant calendars aren\'t turned on.');
    if (person && !canUse(person)) throw new HttpError(403, 'ha-access', 'An admin hasn\'t given you Home Assistant on this server.');
    const entity = Object.keys(ha.calendars ?? {}).find((e) => calRecord(e) === calendar && ha.calendars[e].on);
    if (!entity) throw new HttpError(404, 'not-found', 'That isn\'t a Home Assistant calendar on this server.');
    const f = ha.calendars[entity].features ?? 0;
    const why = 'Home Assistant can only read this calendar, so it can\'t be changed from here.';
    const d = event ?? {};
    if (op === 'create') {
      if (!(f & 1)) throw new HttpError(403, 'ha-read-only', why);
      const t = timesOf(d);
      const body = { entity_id: entity, summary: text(d.title, 500) || 'Event', description: text(d.notes, 20000), location: text(d.location, 500) };
      if (d.allDay) Object.assign(body, { start_date: t.start, end_date: t.end });
      else Object.assign(body, { start_date_time: t.start, end_date_time: t.end });
      await call(ha, 'POST', '/api/services/calendar/create_event', body);
    } else {
      const cur = S.getRecord('events', String(id ?? ''));
      const data = cur && !cur.deleted ? S.readData(cur) : null;
      if (!data || !String(id).startsWith(eventPrefix(entity)) || !data.uid) throw new HttpError(404, 'not-found', 'That event isn\'t in Home Assistant any more.');
      const which = { entity_id: entity, uid: data.uid, ...(data.recurrenceId ? { recurrence_id: data.recurrenceId } : {}) };
      if (op === 'delete') {
        if (!(f & 2)) throw new HttpError(403, 'ha-read-only', why);
        await ws(ha, { type: 'calendar/event/delete', ...which });
      } else if (op === 'update') {
        if (!(f & 4)) throw new HttpError(403, 'ha-read-only', why);
        const t = timesOf(d);
        await ws(ha, { type: 'calendar/event/update', ...which, event: { summary: text(d.title, 500) || 'Event', dtstart: t.start, dtend: t.end, description: text(d.notes, 20000) ?? '', location: text(d.location, 500) ?? '' } });
      } else {
        throw new HttpError(400, 'op', 'Say create, update or delete.');
      }
    }
    const did = { sent: 0, read: 0, calendar: 0 };
    await syncCalendars(ha, did);
    saveCfg(ha);
    return { ok: true };
  }

  // after an update: move old Home Assistant to-dos to "ha" and share everything the 0.6 way
  try {
    if (cfg()) applyAccess();
  } catch (e) {
    log('plenty-connect: sharing Home Assistant things failed', e);
  }

  /** Every entity's state (for Plenty Plants' soil sensors). Null when Home Assistant isn't connected. */
  async function states() {
    const ha = cfg();
    if (!ha?.url || !ha?.token) return null;
    const all = await call(ha, 'GET', '/api/states');
    return Array.isArray(all) ? all : [];
  }

  return { connect, disconnect, setLists, status, cycle, editCalendarEvent, setAccess, canUse, personAdded, personRemoved, states };
}
