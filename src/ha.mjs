// Home Assistant, done once for the whole household: the server holds the address and a long-lived access
// token (sealed on disk), and keeps Home Assistant's to-do lists and Plenty To Do in step, both ways.
//
// Every cycle (every minute, and on "Sync now"):
//   1. Changes phones made to to-dos on Home Assistant lists go to Home Assistant (add, update, remove).
//   2. Home Assistant's lists are read back, and anything that changed there is written as a to-do record.
// Phone changes go first, so a change on a phone is never undone by an older copy from Home Assistant.
// Due dates sync; reminders and repeats stay on each phone (they're not in Home Assistant's to-do lists).

import { seal, open, b64u, sha256 } from './store.mjs';
import { HttpError } from './auth.mjs';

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
    const t = String(tok ?? '').trim() || token(old);
    if (!t) throw new HttpError(400, 'ha-token', 'Paste a long-lived access token from your Home Assistant profile.');
    const found = await listsOf({ url: u }, t);
    const lists = {};
    for (const l of found) lists[l.entity] = { name: l.name, on: old?.lists?.[l.entity]?.on ?? true };
    saveCfg({ url: u, token: b64u(seal(S.key, Buffer.from(t), 'ha-token')), auto: !!auto, owner: owner ?? old?.owner ?? S.people()[0]?.id, lists, map: old?.map ?? {}, rev: old?.rev ?? S.rev(), lastOk: now(), error: null });
    S.note('ha-connected', { lists: found.length });
    return status();
  }
  function disconnect() {
    saveCfg(null);
    S.note('ha-disconnected');
  }
  function setLists({ lists, auto }) {
    const ha = cfg();
    if (!ha) throw new HttpError(409, 'ha-off', 'Connect Home Assistant first.');
    for (const [entity, on] of Object.entries(lists ?? {})) if (ha.lists[entity]) ha.lists[entity].on = !!on;
    if (auto != null) ha.auto = !!auto;
    saveCfg(ha);
    return status();
  }
  function status() {
    const ha = cfg();
    if (!ha) return { connected: false };
    return { connected: true, url: ha.url, auto: ha.auto, lists: Object.entries(ha.lists).map(([entity, l]) => ({ entity, name: l.name, on: l.on })), lastOk: ha.lastOk, error: ha.error };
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
    const did = { sent: 0, read: 0 };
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
            S.putRecord({ coll: 'todo', id, owner: cur?.owner ?? ha.owner, share: cur?.share ?? 'household', deleted: false, data, by: 'ha' });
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

  return { connect, disconnect, setLists, status, cycle };
}
