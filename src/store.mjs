// Everything Plenty Connect keeps: one SQLite file (DATA_DIR/plenty.db, Node's own node:sqlite) plus
// DATA_DIR/keys.json (the server's id and its data key) and DATA_DIR/files/ (pictures, attachments).
//
// Encrypted at rest: every record's data and every file is sealed with AES-256-GCM under the data key.
// This is not end-to-end encryption (the server can read the household's data, so its web page can show
// it and let people download it); it keeps a copied disk or a copied backup from being readable without
// keys.json. Keep keys.json out of shared folders, or give the key in PLENTY_DATA_KEY_FILE instead.

import { newBoxKey } from './box.mjs';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, mkdirSync, rmSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { atomicWriteSync } from './files.mjs';

export const b64u = (b) => Buffer.from(b).toString('base64url');
export const sha256 = (b) => createHash('sha256').update(b).digest();
export const newId = (prefix, bytes = 9) => `${prefix}_${b64u(randomBytes(bytes))}`;

/** The apps that sync through Plenty Connect, and the collections each one uses. */
export const COLLECTIONS = {
  contacts: 'Contacts',
  calls: 'Call history',
  messages: 'Messages',
  calendars: 'Calendars',
  events: 'Calendar events',
  notes: 'Notes',
  todo: 'To-do lists',
  places: 'Saved places and lists',
  tracks: 'Tracks',
  settings: 'Settings and colours',
  alarms: 'Alarms, timers and world clocks',
  recordings: 'Voice recordings',
  wallet: 'Wallet cards, passes and tickets',
  recipes: 'Recipes',
  mealplan: 'Meal plan',
  warranties: 'Warranties, their receipts and claims',
  photoshares: 'Photos sent to family (until they have them)',
  planthomes: 'Plant homes and spots',
  plants: 'Plants and their care journals',
};
/**
 * How a record is shared:
 *   'private'                          only its owner
 *   'household' / 'household:view'     everyone on the server, who can change it / only see it
 *   'people:<id>,<id>' (':view')       just those people (the old form: everyone listed gets the same)
 *   'people:<id>=edit,<id>=view'       just those people, each with their own rights
 *   'household:view;<id>=edit'         everyone, with exceptions for some people ('household;<id>=view' too)
 * The owner can always change it, delete it and change who it's shared with.
 */
export function parseShare(share) {
  const raw = String(share ?? 'private');
  const [base, extra = ''] = raw.split(';');
  let s = base;
  let view = false;
  if (s.endsWith(':view')) {
    view = true;
    s = s.slice(0, -5);
  }
  /** person id -> 'edit' | 'view' */
  const rights = {};
  const people = [];
  const add = (part, dflt) => {
    const [id, r] = part.split('=');
    if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    rights[id] = r === 'view' ? 'view' : r === 'edit' ? 'edit' : dflt;
    if (!people.includes(id)) people.push(id);
  };
  if (s === 'household') {
    extra.split(',').filter(Boolean).forEach((p) => add(p, view ? 'view' : 'edit'));
    return { kind: 'household', view, people, rights };
  }
  if (s.startsWith('people:')) {
    s.slice(7).split(',').filter(Boolean).forEach((p) => add(p, view ? 'view' : 'edit'));
    // view: true only when nobody listed can change it
    return { kind: 'people', view: people.length > 0 && people.every((p) => rights[p] === 'view'), people, rights };
  }
  return { kind: 'private', view: false, people: [], rights: {} };
}

/** What a person can do with something shared this way (not counting owning it): 'edit', 'view' or null. */
export function rightOf(share, person) {
  const s = parseShare(share);
  if (s.kind === 'household') return s.rights[person] ?? (s.view ? 'view' : 'edit');
  if (s.kind === 'people') return s.rights[person] ?? null;
  return null;
}

/** The tidy form of a share (what's kept): the old 'people:a,b:view' form becomes 'people:a=view,b=view'. */
/** The same people, but every one of them view only (a calendar link's events come from its website: nobody edits them). */
export function viewOnlyShare(share) {
  const s = parseShare(share);
  if (s.kind === 'private') return 'private';
  s.view = true;
  for (const p of s.people) s.rights[p] = 'view';
  return formatShare(s);
}

export function formatShare(s) {
  if (s.kind === 'household') {
    const base = s.view ? 'view' : 'edit';
    const ex = s.people.filter((p) => s.rights[p] && s.rights[p] !== base).map((p) => `${p}=${s.rights[p]}`);
    return `household${s.view ? ':view' : ''}${ex.length ? ';' + ex.join(',') : ''}`;
  }
  if (s.kind === 'people') return s.people.length ? `people:${s.people.map((p) => `${p}=${s.rights[p] ?? 'edit'}`).join(',')}` : 'private';
  return 'private';
}

/**
 * Things the household owns rather than one person (calendars, notes, to-do lists and family contacts made on the
 * server's web page or by an admin): every admin can change, rename, delete and re-share them, and they stay when
 * an admin is taken off the server. Others get what the share says.
 */
export const HOUSEHOLD = 'household';
/**
 * Things inside other things: events in a calendar, to-dos on a list, notes in a shared folder, places on a list,
 * contacts in a group. [child collection, the field naming the parent]. A child is shared the way its parent is, and
 * belongs to the parent's owner when someone the parent is shared with "can edit" adds it.
 */
export const CHILDREN = {
  calendars: ['events', 'calendar'],
  todo: ['todo', 'listId'],
  notes: ['notes', 'folder'],
  places: ['places', 'listId'],
  contacts: ['contacts', 'group'],
};
/** The field naming the parent, for each collection that has children: child collection -> field. */
const PARENT_FIELD = Object.fromEntries(Object.values(CHILDREN).map(([cc, field]) => [cc, field]));

/**
 * What points at a record of each collection by its id, for moving a record (store.moveRecord): its children, and
 * the meals on the meal plan that use a recipe. collection -> [[collection, field], ...]
 */
export const REFERS = {
  ...Object.fromEntries(Object.entries(CHILDREN).map(([pc, ref]) => [pc, [ref]])),
  recipes: [['mealplan', 'recipe']],
  // Plenty Plants: a plant's home, and the plant a cutting came from
  planthomes: [['plants', 'homeId']],
  plants: [['plants', 'parentId']],
};
/** Big files come and are kept in pieces of this size (4 MiB). */
export const PIECE = 4 * 1024 * 1024;
const pieceName = (hash, i) => `${hash}.p${String(i).padStart(6, '0')}`;

/** The start of the ids of the records a device sends (ConnectPush: the device id's first 12 characters and a dot). */
export const prefixOf = (deviceId) => `${String(deviceId).slice(0, 12)}.`;

/** The parent of a child record: [collection, id], or null. */
export function parentRef(coll, data) {
  for (const [pc, [cc, field]] of Object.entries(CHILDREN)) {
    if (cc === coll && data && typeof data[field] === 'string' && data[field] && data.kind !== 'list' && data.kind !== 'folder' && data.kind !== 'group') return [pc, data[field]];
  }
  return null;
}
/** The files a record's data points at: every string anywhere in it that is a file hash (sha256, base64url). */
export function fileHashesIn(data, out = new Set(), depth = 0) {
  if (depth > 20 || data == null) return out;
  if (typeof data === 'string') {
    if (/^[A-Za-z0-9_-]{43}$/.test(data)) out.add(data);
  } else if (Array.isArray(data)) {
    for (const v of data) fileHashesIn(v, out, depth + 1);
  } else if (typeof data === 'object') {
    for (const v of Object.values(data)) fileHashesIn(v, out, depth + 1);
  }
  return out;
}

/** Collections whose old versions are kept (Notes: roll a note back to how it was). */
export const HISTORY = new Set(['notes']);
export const isCollection = (c) => Object.prototype.hasOwnProperty.call(COLLECTIONS, c);

/** keys.json: made on the first start, written atomically, 0600. */
function openKeys(dataDir, tmpDir, env) {
  const file = join(dataDir, 'keys.json');
  let data = {};
  if (existsSync(file)) {
    try {
      data = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new Error(`${file} is damaged. Restore it from a backup: without it the server can't read its data.`);
    }
  }
  let changed = false;
  if (!data.serverId) {
    data.serverId = newId('srv', 12);
    changed = true;
  }
  if (env.PLENTY_DATA_KEY_FILE) {
    const k = readFileSync(env.PLENTY_DATA_KEY_FILE, 'utf8').trim();
    const key = Buffer.from(k, 'base64url');
    if (key.length !== 32) throw new Error('PLENTY_DATA_KEY_FILE must hold a 32-byte key in base64url.');
    // Moving an existing server's key out: the file must hold the key keys.json has (copy its dataKey there),
    // and then keys.json stops holding it, so the data disk alone can't be read. A different key is refused:
    // it couldn't read anything already on the server.
    if (data.dataKey) {
      if (data.dataKey !== key.toString('base64url')) throw new Error(`PLENTY_DATA_KEY_FILE holds a different key from ${file}. To move the key off the data disk, put keys.json's dataKey in that file.`);
      delete data.dataKey;
      changed = true;
    }
    data.dataKeyFromFile = true;
    data._key = key;
  } else {
    if (!data.dataKey) {
      data.dataKey = b64u(randomBytes(32));
      changed = true;
    }
    data._key = Buffer.from(data.dataKey, 'base64url');
  }
  // The key for the encrypted link with phones (box.mjs). 0.2.0.
  if (!data.boxKey) {
    data.boxKey = newBoxKey();
    changed = true;
  }
  if (!data.loginSecret) {
    data.loginSecret = b64u(randomBytes(32));
    changed = true;
  }
  const save = () => {
    const { _key, ...out } = data;
    atomicWriteSync(file, JSON.stringify(out), tmpDir);
  };
  if (changed) save();
  return { data, save };
}

/** AES-256-GCM: iv (12) | tag (16) | ciphertext. `aad` ties a sealed blob to where it belongs. */
export function seal(key, plain, aad) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  if (aad) c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}
export function open(key, blob, aad) {
  const b = Buffer.from(blob);
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  if (aad) d.setAAD(Buffer.from(aad));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, person TEXT NOT NULL, name TEXT NOT NULL, pub TEXT NOT NULL, app TEXT, version TEXT,
  apps TEXT NOT NULL DEFAULT '{}', added INTEGER NOT NULL, seen INTEGER, ip TEXT, synced INTEGER, removed INTEGER);
CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, person TEXT, made INTEGER NOT NULL, expires INTEGER NOT NULL, used_by TEXT);
CREATE TABLE IF NOT EXISTS records (
  coll TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, share TEXT NOT NULL DEFAULT 'private',
  rev INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL, by TEXT, data BLOB,
  PRIMARY KEY (coll, id));
CREATE INDEX IF NOT EXISTS records_rev ON records (rev);
CREATE TABLE IF NOT EXISTS files (hash TEXT PRIMARY KEY, size INTEGER NOT NULL, type TEXT, owner TEXT NOT NULL, added INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, made INTEGER NOT NULL, expires INTEGER NOT NULL, label TEXT);
CREATE TABLE IF NOT EXISTS log (ts INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS versions (coll TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, saved INTEGER NOT NULL, by TEXT, data BLOB NOT NULL, PRIMARY KEY (coll, id, rev));
CREATE TABLE IF NOT EXISTS nonces (k TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hidden (coll TEXT NOT NULL, id TEXT NOT NULL, person TEXT NOT NULL, rev INTEGER NOT NULL, PRIMARY KEY (coll, id, person));
CREATE INDEX IF NOT EXISTS hidden_rev ON hidden (rev);
CREATE TABLE IF NOT EXISTS feeds (token TEXT PRIMARY KEY, coll TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, made INTEGER NOT NULL, used INTEGER);
CREATE TABLE IF NOT EXISTS phone_backups (id TEXT PRIMARY KEY, device TEXT NOT NULL, app TEXT NOT NULL, made INTEGER NOT NULL, size INTEGER NOT NULL, name TEXT);
CREATE TABLE IF NOT EXISTS file_refs (hash TEXT NOT NULL, coll TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (hash, coll, id));
CREATE INDEX IF NOT EXISTS file_refs_record ON file_refs (coll, id);
CREATE TABLE IF NOT EXISTS parents (coll TEXT NOT NULL, id TEXT NOT NULL, parent TEXT NOT NULL, PRIMARY KEY (coll, id));
CREATE INDEX IF NOT EXISTS parents_parent ON parents (coll, parent);
`;

export function openStore(dataDir, { env = process.env, now = () => Date.now() } = {}) {
  const tmpDir = join(dataDir, 'tmp');
  mkdirSync(tmpDir, { recursive: true });
  mkdirSync(join(dataDir, 'files'), { recursive: true });
  const keys = openKeys(dataDir, tmpDir, env);
  const key = keys.data._key;
  const db = new DatabaseSync(join(dataDir, 'plenty.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // 0.4: everyone has their own passphrase (admins sign in to the web page with it), and a session belongs to a person
  const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!hasColumn('people', 'pass')) db.exec('ALTER TABLE people ADD COLUMN pass TEXT');
  if (!hasColumn('sessions', 'person')) db.exec('ALTER TABLE sessions ADD COLUMN person TEXT');
  // 0.6: a phone's apps are grouped as one device (the same Android ID, hashed with this server's id)
  if (!hasColumn('devices', 'grp')) db.exec('ALTER TABLE devices ADD COLUMN grp TEXT');
  // 0.9.1: someone who left and asked for their data to go: when it's deleted (30 days later, or sooner by an admin)
  if (!hasColumn('people', 'leave_at')) db.exec('ALTER TABLE people ADD COLUMN leave_at INTEGER');
  // 0.9.1: someone who left, or was removed by an admin, with their data kept (or waiting to be deleted)
  if (!hasColumn('people', 'gone')) db.exec('ALTER TABLE people ADD COLUMN gone INTEGER');
  // 0.11: which install of an app a device is (a random id the app makes once, lost when it's uninstalled), and the
  // device that took over from it (a reinstall or the new app ID on the same phone)
  if (!hasColumn('devices', 'install')) db.exec('ALTER TABLE devices ADD COLUMN install TEXT');
  if (!hasColumn('devices', 'replaced_by')) db.exec('ALTER TABLE devices ADD COLUMN replaced_by TEXT');
  // 0.9.4: when a file stopped being used by anything (null while something uses it), so it waits 30 days, as long as
  // the phones' recycle bins: a card or recording put back from a bin still has its picture or sound
  if (!hasColumn('files', 'unused')) {
    db.exec('ALTER TABLE files ADD COLUMN unused INTEGER');
    db.prepare('UPDATE files SET unused = ? WHERE hash NOT IN (SELECT hash FROM file_refs)').run(now());
  }

  // 0.12: big files (a long recording) come in pieces and are kept in pieces: files/<hash>.p000000, .p000001, ...
  // (flat, so backups and restores copy them like any other file). [pieces]: how many (null: one sealed file).
  if (!hasColumn('files', 'pieces')) db.exec('ALTER TABLE files ADD COLUMN pieces INTEGER');
  db.exec(`CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY, device TEXT NOT NULL, person TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL,
    type TEXT, received INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL, updated INTEGER NOT NULL)`);
  mkdirSync(join(dataDir, 'uploads'), { recursive: true });

  const meta = {
    get(k, d = null) {
      const r = db.prepare('SELECT v FROM meta WHERE k = ?').get(k);
      return r ? JSON.parse(r.v) : d;
    },
    set(k, v) {
      db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
    },
  };
  const nextRev = () => {
    const r = meta.get('rev', 0) + 1;
    meta.set('rev', r);
    return r;
  };
  const note = (kind, detail = {}) => {
    db.prepare('INSERT INTO log (ts, kind, detail) VALUES (?, ?, ?)').run(now(), kind, JSON.stringify(detail));
  };
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  // 0.6: calendar links made on the web page belong to the household (they stayed with whoever set the server up,
  // and went if that person was taken off). Their events go with them.
  if (!meta.get('household-links', false)) {
    db.exec("UPDATE records SET owner = 'household' WHERE coll = 'calendars' AND id LIKE 'cal\\_%' ESCAPE '\\' AND by = 'web'");
    db.exec("UPDATE records SET owner = 'household' WHERE coll = 'events' AND by = 'link'");
    meta.set('household-links', true);
  }
  // 0.9.3: which files each record points at, for every record already on the server
  if (!meta.get('file-refs', false)) {
    const add = db.prepare('INSERT OR IGNORE INTO file_refs (hash, coll, id) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM files WHERE hash = ?)');
    for (const r of db.prepare('SELECT coll, id, data FROM records WHERE deleted = 0 AND data IS NOT NULL').all()) {
      try {
        const d = JSON.parse(open(key, r.data, `${r.coll}/${r.id}`).toString('utf8'));
        for (const h of fileHashesIn(d)) add.run(h, r.coll, r.id, h);
      } catch {
        // a record that can't be opened points at nothing
      }
    }
    db.prepare('UPDATE files SET unused = ? WHERE hash NOT IN (SELECT hash FROM file_refs)').run(now());
    meta.set('file-refs', true);
  }
  // 0.9.3: what each record is in, for every record already on the server
  if (!meta.get('parents', false)) {
    const add = db.prepare('INSERT OR REPLACE INTO parents (coll, id, parent) VALUES (?, ?, ?)');
    for (const [cc, field] of Object.entries(PARENT_FIELD)) {
      for (const r of db.prepare('SELECT coll, id, data FROM records WHERE coll = ? AND deleted = 0 AND data IS NOT NULL').all(cc)) {
        try {
          const p = JSON.parse(open(key, r.data, `${r.coll}/${r.id}`).toString('utf8'))[field];
          if (typeof p === 'string' && p) add.run(r.coll, r.id, p);
        } catch {
          // a record that can't be opened is in nothing
        }
      }
    }
    meta.set('parents', true);
  }
  /** A record's old versions, given to another id: each is sealed to its record's id, so it's sealed again. */
  const moveVersions = (coll, from, to) => {
    const put = db.prepare('INSERT OR IGNORE INTO versions (coll, id, rev, saved, by, data) VALUES (?, ?, ?, ?, ?, ?)');
    for (const v of db.prepare('SELECT rev, saved, by, data FROM versions WHERE coll = ? AND id = ?').all(coll, from)) {
      try {
        put.run(coll, to, v.rev, v.saved, v.by, seal(key, open(key, v.data, `${coll}/${from}`), `${coll}/${to}`));
      } catch {
        // one that can't be opened stays behind (and goes with the rest in 30 days)
      }
    }
    db.prepare('DELETE FROM versions WHERE coll = ? AND id = ?').run(coll, from);
  };
  const isAdmin = (person) => !!db.prepare('SELECT admin FROM people WHERE id = ?').get(person)?.admin;
  /** Does this person own it? Its owner does; for the household's things, every admin does. */
  const owns = (person, owner) => owner === person || (owner === HOUSEHOLD && isAdmin(person));
  /** Can this person see a record shared this way? (See parseShare.) */
  const canSee = (person, owner, share) => owns(person, owner) || rightOf(share, person) != null;
  /** Can this person change it? Its owners always; others only if it's shared with them "can edit". */
  const canEdit = (person, owner, share) => owns(person, owner) || rightOf(share, person) === 'edit';

  const S = {
    db,
    dataDir,
    tmpDir,
    key,
    serverId: keys.data.serverId,
    boxKey: keys.data.boxKey,
    loginSecret: Buffer.from(keys.data.loginSecret, 'base64url'),
    meta,
    note,
    tx,
    canSee,
    canEdit,
    owns,
    isAdmin,
    close: () => db.close(),

    // ---- the household ----
    house() {
      return meta.get('house', null);
    },
    setHouse(h) {
      meta.set('house', h);
    },
    /**
     * Servers from before 0.4 had one household passphrase. It becomes the passphrase of whoever set the server
     * up (the first admin), and the household one is dropped. Old sign-ins end: sign in again with your name.
     */
    migratePassphrase() {
      const h = meta.get('house', null);
      if (!h?.pass) return false;
      const first = db.prepare('SELECT id FROM people WHERE admin = 1 ORDER BY added LIMIT 1').get() ?? db.prepare('SELECT id FROM people ORDER BY added LIMIT 1').get();
      if (first) {
        db.prepare('UPDATE people SET pass = COALESCE(pass, ?), admin = 1 WHERE id = ?').run(JSON.stringify(h.pass), first.id);
      }
      delete h.pass;
      meta.set('house', h);
      db.exec('DELETE FROM sessions WHERE person IS NULL');
      note('passphrase-moved', { to: first?.id ?? null });
      return true;
    },

    // ---- people ----
    people() {
      return db.prepare('SELECT id, name, admin, added, pass IS NOT NULL AS hasPass, leave_at AS leaveAt, gone FROM people ORDER BY added').all();
    },
    person(id) {
      return db.prepare('SELECT id, name, admin, added, pass IS NOT NULL AS hasPass, leave_at AS leaveAt, gone FROM people WHERE id = ?').get(id) ?? null;
    },
    /** For signing in: the person with this name (any case), with their passphrase hash. */
    personByName(name) {
      const r = db.prepare('SELECT id, name, admin, added, pass FROM people WHERE lower(name) = lower(?) ORDER BY added LIMIT 1').get(String(name ?? '').trim());
      return r ? { ...r, pass: r.pass ? JSON.parse(r.pass) : null } : null;
    },
    passOf(id) {
      const p = db.prepare('SELECT pass FROM people WHERE id = ?').get(id)?.pass;
      return p ? JSON.parse(p) : null;
    },
    setPass(id, hash) {
      db.prepare('UPDATE people SET pass = ? WHERE id = ?').run(JSON.stringify(hash), id);
    },
    setAdmin(id, admin) {
      db.prepare('UPDATE people SET admin = ? WHERE id = ?').run(admin ? 1 : 0, id);
    },
    admins() {
      return db.prepare('SELECT id FROM people WHERE admin = 1').all().map((r) => r.id);
    },
    addPerson(name, admin = false) {
      const id = newId('per', 6);
      db.prepare('INSERT INTO people (id, name, admin, added) VALUES (?, ?, ?, ?)').run(id, name, admin ? 1 : 0, now());
      return S.person(id);
    },
    /** Their data is deleted at [at] (null: kept). */
    setLeaving(id, at) {
      db.prepare('UPDATE people SET leave_at = ? WHERE id = ?').run(at ?? null, id);
    },
    /**
     * Someone left the server, or an admin removed them: off every phone, signed out, no admin, no passphrase, no
     * join codes. Their data stays (things they shared stay shared) until [deleteAt], or for good if that's null.
     */
    setGone(id, deleteAt = null) {
      for (const d of db.prepare('SELECT id FROM devices WHERE person = ? AND removed IS NULL').all(id)) S.removeDevice(d.id);
      db.prepare('UPDATE people SET gone = ?, leave_at = ?, admin = 0, pass = NULL WHERE id = ?').run(now(), deleteAt ?? null, id);
      db.prepare('DELETE FROM invites WHERE person = ?').run(id);
      S.dropSessionsOf(id);
    },
    /** How many things someone owns on the server (not deleted). */
    ownedCount(id) {
      return db.prepare('SELECT COUNT(*) AS n FROM records WHERE owner = ? AND deleted = 0').get(id).n;
    },
    /** Back from the recycle bin: on the server again (with a new QR code), their data kept. */
    bringBack(id) {
      db.prepare('UPDATE people SET gone = NULL, leave_at = NULL WHERE id = ?').run(id);
    },
    /** Deletes everyone whose 30 days are up (see setLeaving). Returns who went. */
    purgeLeavers() {
      const due = db.prepare('SELECT id FROM people WHERE leave_at IS NOT NULL AND leave_at <= ?').all(now()).map((p) => p.id);
      return due.map((id) => ({ person: id, ...S.removePerson(id) }));
    },
    renamePerson(id, name) {
      db.prepare('UPDATE people SET name = ? WHERE id = ?').run(name, id);
    },
    /**
     * Takes someone off the server: their phones, sign-ins, join codes, phone backups and everything they own
     * (phones that could see it are told it's gone; old versions go too). Others' things shared with them stay.
     */
    removePerson(id) {
      const owned = db.prepare('SELECT coll, id, share FROM records WHERE owner = ? AND deleted = 0').all(id);
      for (const r of owned) S.putRecord({ coll: r.coll, id: r.id, owner: id, share: r.share, deleted: true, data: null, by: 'web' });
      db.prepare('DELETE FROM versions WHERE (coll, id) IN (SELECT coll, id FROM records WHERE owner = ?)').run(id);
      const devs = db.prepare('SELECT id FROM devices WHERE person = ?').all(id).map((d) => d.id);
      for (const d of devs) {
        for (const b of db.prepare('SELECT id FROM phone_backups WHERE device = ?').all(d)) rmSync(join(dataDir, 'phone-backups', b.id), { force: true });
        db.prepare('DELETE FROM phone_backups WHERE device = ?').run(d);
        S.removeDevice(d);
      }
      db.prepare('DELETE FROM invites WHERE person = ?').run(id);
      db.prepare('DELETE FROM hidden WHERE person = ?').run(id);
      S.dropSessionsOf(id);
      db.prepare('DELETE FROM people WHERE id = ?').run(id);
      return { records: owned.length, phones: devs.length };
    },

    // ---- phones ----
    devices({ all = false } = {}) {
      return db.prepare(`SELECT * FROM devices ${all ? '' : 'WHERE removed IS NULL'} ORDER BY added`).all().map((d) => ({ ...d, apps: JSON.parse(d.apps) }));
    },
    device(id) {
      const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
      return d ? { ...d, apps: JSON.parse(d.apps) } : null;
    },
    /**
     * [grp]: the phone's group (its Android ID, which every Plenty app on it shares), hashed with this server's id.
     * [install]: which install of the app this is (0.11 apps; null from older ones).
     */
    addDevice({ person, name, pub, app, version, grp = null, install = null }) {
      const id = newId('dev', 9);
      db.prepare('INSERT INTO devices (id, person, name, pub, app, version, apps, added, grp, install) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, person, name, pub, app ?? null, version ?? null, JSON.stringify(app ? { [app]: version ?? null } : {}), now(), grp, install);
      // the phone already has a name here (another of its apps joined first): use that one
      const named = grp ? db.prepare('SELECT name FROM devices WHERE grp = ? AND person = ? AND id != ? AND removed IS NULL ORDER BY added LIMIT 1').get(grp, person, id) : null;
      if (named) db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(named.name, id);
      return S.device(id);
    },
    /**
     * An app joining again on a phone it was on before (it was removed, or left): its old record comes back with the
     * new key, so what it already put on the server is still its own (no copies). The old key stays shut out.
     */
    reviveDevice({ person, app, grp, pub, install = null }) {
      if (!grp || !app) return null;
      // 0.11: only the same install. A reinstall (or the new app ID) starts its own ids again from 1, so giving it
      // the old device's name for its records would have it write over what the old install sent. It gets a device
      // of its own instead, and takes the old one's things over with ConnectRestore (see replaceDevices, move).
      // Apps from before 0.11 don't say which install they are: they're treated as before.
      const old = install
        ? db.prepare('SELECT id FROM devices WHERE grp = ? AND person = ? AND app = ? AND install = ? AND removed IS NOT NULL AND replaced_by IS NULL ORDER BY removed DESC LIMIT 1').get(grp, person, app, install)
        : db.prepare('SELECT id FROM devices WHERE grp = ? AND person = ? AND app = ? AND removed IS NOT NULL AND replaced_by IS NULL ORDER BY removed DESC LIMIT 1').get(grp, person, app);
      if (!old) return null;
      db.prepare('UPDATE devices SET pub = ?, removed = NULL, added = ? WHERE id = ?').run(pub, now(), old.id);
      // the phone's name: the one its other apps have now, if any
      const named = db.prepare('SELECT name FROM devices WHERE grp = ? AND person = ? AND id != ? AND removed IS NULL ORDER BY added LIMIT 1').get(grp, person, old.id);
      if (named) db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(named.name, old.id);
      return S.device(old.id);
    },
    touchDevice(id, { ip, app, version, synced, grp } = {}) {
      const d = S.device(id);
      if (!d) return;
      const apps = { ...d.apps };
      if (app) apps[app] = version ?? apps[app] ?? null;
      db.prepare('UPDATE devices SET seen = ?, ip = COALESCE(?, ip), app = COALESCE(?, app), version = COALESCE(?, version), apps = ?, synced = COALESCE(?, synced), grp = COALESCE(grp, ?) WHERE id = ?').run(now(), ip ?? null, app ?? null, version ?? null, JSON.stringify(apps), synced ?? null, grp ?? null, id);
    },
    /** A device's apps: this one, and every other app on the same phone. */
    sameDevice(id) {
      const d = S.device(id);
      if (!d) return [];
      if (!d.grp) return [d];
      return db.prepare('SELECT * FROM devices WHERE grp = ? AND person = ? AND removed IS NULL ORDER BY added').all(d.grp, d.person).map((x) => ({ ...x, apps: JSON.parse(x.apps) }));
    },
    renameDevice(id, name) {
      db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(name, id);
    },
    removeDevice(id) {
      db.prepare('UPDATE devices SET removed = ? WHERE id = ? AND removed IS NULL').run(now(), id);
    },
    /** Which install a device is, learnt from a 0.11 app on a device that joined before it said. */
    setInstall(id, install) {
      db.prepare('UPDATE devices SET install = ? WHERE id = ? AND install IS NULL').run(install, id);
    },
    /**
     * A new install of an app on a phone (reinstalled, or the new app ID) takes over from the old installs of the same
     * app on the same phone, for the same person: they're taken off (their keys stop working) and marked as replaced by
     * [newId], so they don't show as "your other phone" and the new install can take their things over. Returns the
     * ids it replaced.
     */
    replaceDevices(newId) {
      const d = S.device(newId);
      if (!d?.grp || !d.app) return [];
      const old = db.prepare('SELECT id FROM devices WHERE grp = ? AND person = ? AND app = ? AND id != ? AND replaced_by IS NULL AND added <= ?')
        .all(d.grp, d.person, d.app, newId, d.added).map((x) => x.id)
        // the same install (joined again after leaving) isn't replaced; it was given its old record back
        .filter((id) => !d.install || S.device(id).install !== d.install);
      for (const id of old) {
        db.prepare('UPDATE devices SET removed = COALESCE(removed, ?), replaced_by = ? WHERE id = ?').run(now(), newId, id);
      }
      return old;
    },
    /**
     * Where a phone's app can take things over from (ConnectRestore): the person's devices for the same app that are
     * off the server (replaced, left or removed) and still own things there. Each is { prefix, name, removed,
     * replaced, records }; [prefix] starts the ids of the records it sent ("dev_abcdefgh.").
     */
    restoreSources(deviceId) {
      const d = S.device(deviceId);
      if (!d?.app) return [];
      const own = prefixOf(d.id);
      const count = db.prepare('SELECT COUNT(*) AS n FROM records WHERE owner = ? AND deleted = 0 AND substr(id, 1, ?) = ?');
      return db.prepare('SELECT * FROM devices WHERE person = ? AND app = ? AND removed IS NOT NULL ORDER BY removed DESC').all(d.person, d.app)
        .map((x) => ({ prefix: prefixOf(x.id), name: x.name, removed: x.removed, replaced: !!x.replaced_by, samePhone: !!d.grp && x.grp === d.grp }))
        .filter((x) => x.prefix !== own)
        .map((x) => ({ ...x, records: count.get(d.person, x.prefix.length, x.prefix).n }))
        .filter((x) => x.records > 0);
    },
    /**
     * Moves a record to a new id (ConnectRestore: a new install takes over what an old one sent, under its own name).
     * Its history, calendar link and the things inside it (a calendar's events, a list's places, a folder's notes, the
     * meals that use a recipe) come with it. If [to] is already there, [from] goes and what was inside it moves to [to]
     * (the same thing, made again on the new install: the default "Local calendar"). Returns { rev, merged }.
     */
    moveRecord(coll, from, to, by) {
      const r = S.getRecord(coll, from);
      if (!r || r.deleted) return null;
      const there = S.getRecord(coll, to);
      let rev;
      let merged = false;
      if (there && !there.deleted) {
        merged = true;
        rev = there.rev;
        // nothing is lost: the copy that goes is kept in [to]'s versions (30 days)
        db.prepare('INSERT OR IGNORE INTO versions (coll, id, rev, saved, by, data) VALUES (?, ?, ?, ?, ?, ?)')
          .run(coll, to, r.rev, now(), r.by, seal(key, open(key, r.data, `${coll}/${from}`), `${coll}/${to}`));
        moveVersions(coll, from, to);
      } else {
        db.prepare('DELETE FROM versions WHERE coll = ? AND id = ?').run(coll, to);
        rev = S.putRecord({ coll, id: to, owner: r.owner, share: r.share, deleted: false, data: S.readData(r), by });
        // what it was before stays its history (notes' old versions, a replaced copy)
        moveVersions(coll, from, to);
        db.prepare('UPDATE feeds SET id = ? WHERE coll = ? AND id = ?').run(to, coll, from);
      }
      // what's inside it: now inside [to]
      for (const [cc, field] of REFERS[coll] ?? []) {
        const kids = cc === 'mealplan'
          ? db.prepare("SELECT * FROM records WHERE coll = 'mealplan' AND deleted = 0").all()
          : db.prepare('SELECT r.* FROM parents p JOIN records r ON r.coll = p.coll AND r.id = p.id WHERE p.coll = ? AND p.parent = ? AND r.deleted = 0').all(cc, from);
        for (const k of kids) {
          if (k.coll === coll && k.id === from) continue;
          const kd = S.readData(k);
          if (kd?.[field] !== from) continue;
          S.putRecord({ coll: cc, id: k.id, owner: k.owner, share: k.share, deleted: false, data: { ...kd, [field]: to }, by: k.by });
        }
      }
      S.putRecord({ coll, id: from, owner: r.owner, share: r.share, deleted: true, data: null, by });
      // (deleting it saved its last copy as a version of [from]: that copy lives on as [to])
      db.prepare('DELETE FROM versions WHERE coll = ? AND id = ?').run(coll, from);
      db.prepare('DELETE FROM hidden WHERE coll = ? AND id = ?').run(coll, from);
      return { rev, merged };
    },

    // ---- join codes (only their hashes are kept) ----
    addInvite(code, { person = null, ttlMs }) {
      db.prepare('DELETE FROM invites WHERE expires < ?').run(now());
      db.prepare('INSERT INTO invites (hash, person, made, expires) VALUES (?, ?, ?, ?)').run(b64u(sha256(code)), person, now(), now() + ttlMs);
    },
    useInvite(code, deviceId) {
      const hash = b64u(sha256(String(code)));
      const r = db.prepare('SELECT * FROM invites WHERE hash = ?').get(hash);
      if (!r || r.used_by || r.expires < now()) return null;
      db.prepare('UPDATE invites SET used_by = ? WHERE hash = ?').run(deviceId, hash);
      return r;
    },
    peekInvite(code) {
      const r = db.prepare('SELECT * FROM invites WHERE hash = ?').get(b64u(sha256(String(code))));
      return r && !r.used_by && r.expires >= now() ? r : null;
    },

    // ---- records ----
    getRecord(coll, id) {
      return db.prepare('SELECT * FROM records WHERE coll = ? AND id = ?').get(coll, id) ?? null;
    },
    readData(row) {
      if (!row || row.deleted || !row.data) return null;
      return JSON.parse(open(key, row.data, `${row.coll}/${row.id}`).toString('utf8'));
    },
    /** Writes one record (the caller has checked it may). Returns the new rev. */
    /**
     * Writes one record (the caller has checked it may). Returns the new rev. [keep]: keep the old copy in its
     * versions even where the collection doesn't keep history (a change that won over someone else's).
     * Anyone who could see it before and can't now is told it's gone from their phones (the hidden table).
     */
    putRecord({ coll, id, owner, share, deleted, data, by, keep = false }) {
      const prev = db.prepare('SELECT owner, share, rev, by, data, deleted FROM records WHERE coll = ? AND id = ?').get(coll, id);
      // 0.11.1: nothing goes for good straight away. A copy is kept for 30 days (Recently deleted, versions) when a
      // thing is deleted, or written over by another phone or person (a reinstall sending its own over the old
      // install's, a change that won), and notes keep every change. Calendar link events aren't kept: they're fetched
      // again from the link.
      const fromLink = id.startsWith('link_');
      const otherHand = prev && prev.by && by && prev.by !== by;
      if ((HISTORY.has(coll) || keep || ((deleted || otherHand) && !fromLink)) && prev?.data && !prev.deleted) {
        db.prepare('INSERT OR IGNORE INTO versions (coll, id, rev, saved, by, data) VALUES (?, ?, ?, ?, ?, ?)').run(coll, id, prev.rev, now(), prev.by, prev.data);
      }
      // Someone else making a deleted record again: it's a new thing, so the old owner's history isn't theirs to see.
      if (prev?.deleted && !deleted && prev.owner !== owner) db.prepare('DELETE FROM versions WHERE coll = ? AND id = ?').run(coll, id);
      const rev = nextRev();
      const blob = deleted ? null : seal(key, Buffer.from(JSON.stringify(data)), `${coll}/${id}`);
      // which files this record points at (who may download a file, and which files can go: see canReadFile, dropUnusedFiles)
      const before = db.prepare('SELECT hash FROM file_refs WHERE coll = ? AND id = ?').all(coll, id).map((x) => x.hash);
      db.prepare('DELETE FROM file_refs WHERE coll = ? AND id = ?').run(coll, id);
      // what it's in (a calendar, a list...), so re-sharing a parent finds its children without opening every record
      if (PARENT_FIELD[coll]) {
        db.prepare('DELETE FROM parents WHERE coll = ? AND id = ?').run(coll, id);
        const p = !deleted && data ? data[PARENT_FIELD[coll]] : null;
        if (typeof p === 'string' && p) db.prepare('INSERT INTO parents (coll, id, parent) VALUES (?, ?, ?)').run(coll, id, p);
      }
      if (!deleted) {
        const add = db.prepare('INSERT OR IGNORE INTO file_refs (hash, coll, id) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM files WHERE hash = ?)');
        const used = db.prepare('UPDATE files SET unused = NULL WHERE hash = ?');
        for (const h of fileHashesIn(data)) {
          add.run(h, coll, id, h);
          used.run(h);
        }
      }
      // files this record used and nothing uses now start their 30 days
      const left = db.prepare('UPDATE files SET unused = ? WHERE hash = ? AND unused IS NULL AND NOT EXISTS (SELECT 1 FROM file_refs WHERE hash = ?)');
      for (const h of before) left.run(now(), h, h);
      db.prepare(`INSERT INTO records (coll, id, owner, share, rev, deleted, updated, by, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(coll, id) DO UPDATE SET owner = excluded.owner, share = excluded.share, rev = excluded.rev, deleted = excluded.deleted, updated = excluded.updated, by = excluded.by, data = excluded.data`)
        .run(coll, id, owner, share, rev, deleted ? 1 : 0, now(), by ?? null, blob);
      if (prev && !prev.deleted && !deleted && (prev.share !== share || prev.owner !== owner)) {
        for (const p of db.prepare('SELECT id FROM people').all()) {
          if (canSee(p.id, prev.owner, prev.share) && !canSee(p.id, owner, share)) {
            db.prepare('INSERT INTO hidden (coll, id, person, rev) VALUES (?, ?, ?, ?) ON CONFLICT(coll, id, person) DO UPDATE SET rev = excluded.rev').run(coll, id, p.id, rev);
          }
        }
      }
      // its children (a calendar's events, a list's to-dos...) are shared the same way
      if (prev && !deleted && prev.share !== share && CHILDREN[coll]) {
        const [cc, field] = CHILDREN[coll];
        const kids = db.prepare('SELECT r.* FROM parents p JOIN records r ON r.coll = p.coll AND r.id = p.id WHERE p.coll = ? AND p.parent = ? AND r.deleted = 0').all(cc, id);
        for (const k of kids) {
          if (k.share === share || (cc === coll && k.id === id)) continue;
          const d = JSON.parse(open(key, k.data, `${k.coll}/${k.id}`).toString('utf8'));
          if (d[field] === id) S.putRecord({ coll: cc, id: k.id, owner: k.owner, share, deleted: false, data: d, by: k.by });
        }
      }
      // anyone it was taken from earlier: still gone (moves to this rev, so a phone that missed it still hears), or back
      for (const h of db.prepare('SELECT person FROM hidden WHERE coll = ? AND id = ? AND rev < ?').all(coll, id, rev)) {
        if (!deleted && canSee(h.person, owner, share)) db.prepare('DELETE FROM hidden WHERE coll = ? AND id = ? AND person = ?').run(coll, id, h.person);
        else db.prepare('UPDATE hidden SET rev = ? WHERE coll = ? AND id = ? AND person = ?').run(rev, coll, id, h.person);
      }
      return rev;
    },
    // ------------------------------------------------------------ view-only links (a calendar anyone can subscribe to)
    /** The link for a record, made if there isn't one yet. */
    feedFor(coll, id, owner) {
      const have = db.prepare('SELECT token FROM feeds WHERE coll = ? AND id = ?').get(coll, id);
      if (have) return have.token;
      const token = randomBytes(24).toString('base64url');
      db.prepare('INSERT INTO feeds (token, coll, id, owner, made) VALUES (?, ?, ?, ?, ?)').run(token, coll, id, owner, now());
      return token;
    },
    feedOf(coll, id) {
      return db.prepare('SELECT token, made, used FROM feeds WHERE coll = ? AND id = ?').get(coll, id) ?? null;
    },
    feed(token) {
      const f = db.prepare('SELECT * FROM feeds WHERE token = ?').get(token);
      if (f) db.prepare('UPDATE feeds SET used = ? WHERE token = ?').run(now(), token);
      return f ?? null;
    },
    dropFeed(coll, id) {
      return db.prepare('DELETE FROM feeds WHERE coll = ? AND id = ?').run(coll, id).changes > 0;
    },
    /** Shares a record another way (same data), so phones that can't see it any more drop it. */
    reshare(coll, id, share, owner) {
      const r = S.getRecord(coll, id);
      if (!r || r.deleted) return null;
      if (r.share === share && (owner == null || r.owner === owner)) return r.rev;
      return S.putRecord({ coll, id, owner: owner ?? r.owner, share, deleted: false, data: S.readData(r), by: r.by });
    },
    /** Changes after `since` that this person can see, in the given collections, oldest first. */
    changes(person, colls, since, limit = 500) {
      const ph = colls.map(() => '?').join(',');
      const rows = db.prepare(`SELECT * FROM records WHERE rev > ? AND coll IN (${ph}) ORDER BY rev LIMIT ?`).all(since, ...colls, limit + 1);
      const more = rows.length > limit;
      const out = [];
      let last = since;
      for (const r of rows.slice(0, limit)) {
        last = r.rev;
        if (person !== '*' && !canSee(person, r.owner, r.share)) {
          // it was shared with them and isn't now: their phones drop it
          const h = db.prepare('SELECT rev FROM hidden WHERE coll = ? AND id = ? AND person = ?').get(r.coll, r.id, person);
          if (h && h.rev === r.rev) out.push({ c: r.coll, id: r.id, rev: r.rev, owner: r.owner, share: r.share, deleted: true, updated: r.updated, data: null, gone: 'unshared' });
          continue;
        }
        out.push({ c: r.coll, id: r.id, rev: r.rev, owner: r.owner, share: r.share, deleted: !!r.deleted, updated: r.updated, data: r.deleted ? null : JSON.parse(open(key, r.data, `${r.coll}/${r.id}`).toString('utf8')) });
      }
      return { changes: out, until: last, more };
    },
    /** Everything one person can see in a collection (downloads, the web page). */
    allVisible(person, coll) {
      return db.prepare('SELECT * FROM records WHERE coll = ? AND deleted = 0 ORDER BY id').all(coll)
        .filter((r) => person === '*' || canSee(person, r.owner, r.share))
        .map((r) => ({ id: r.id, owner: r.owner, share: r.share, updated: r.updated, data: JSON.parse(open(key, r.data, `${r.coll}/${r.id}`).toString('utf8')) }));
    },
    /** Old versions of a record, newest first (sealed under the same name as the record). */
    versions(coll, id) {
      return db.prepare('SELECT rev, saved, by, data FROM versions WHERE coll = ? AND id = ? ORDER BY rev DESC').all(coll, id)
        .map((v) => ({ rev: v.rev, saved: v.saved, by: v.by, data: JSON.parse(open(key, v.data, `${coll}/${id}`).toString('utf8')) }));
    },
    /**
     * Recently deleted (0.11.1): things deleted since [since] that have a kept copy, newest first.
     * Each is { coll, id, owner, share, deleted (when), by, data (the kept copy) }. Calendar link events aren't kept.
     */
    recentlyDeleted(since, limit = 2000) {
      return db.prepare(`SELECT r.coll, r.id, r.owner, r.share, r.updated, r.by,
          (SELECT v.data FROM versions v WHERE v.coll = r.coll AND v.id = r.id ORDER BY v.rev DESC LIMIT 1) AS kept
        FROM records r WHERE r.deleted = 1 AND r.updated >= ? AND r.id NOT LIKE 'link\\_%' ESCAPE '\\'
        ORDER BY r.updated DESC LIMIT ?`).all(since, limit)
        .filter((r) => r.kept)
        .map((r) => {
          let data = null;
          try {
            data = JSON.parse(open(key, r.kept, `${r.coll}/${r.id}`).toString('utf8'));
          } catch {
            // a copy that can't be opened isn't offered
          }
          return { coll: r.coll, id: r.id, owner: r.owner, share: r.share, deleted: r.updated, by: r.by, data };
        })
        .filter((r) => r.data);
    },
    /**
     * Puts a deleted thing back from its kept copy, as its owner, shared as it was. What it was in (its calendar,
     * list, folder) comes back first if that was deleted too. Returns the things put back ([{ c, id }]), or null
     * if there's no kept copy.
     */
    putBack(coll, id, by, depth = 0) {
      const r = S.getRecord(coll, id);
      if (!r) return null;
      if (!r.deleted) return [];
      const v = db.prepare('SELECT data FROM versions WHERE coll = ? AND id = ? ORDER BY rev DESC LIMIT 1').get(coll, id);
      if (!v) return null;
      const data = JSON.parse(open(key, v.data, `${coll}/${id}`).toString('utf8'));
      const out = [];
      const pr = parentRef(coll, data);
      if (pr && depth < 3 && !(pr[0] === coll && pr[1] === id)) {
        const parent = S.getRecord(pr[0], pr[1]);
        if (parent?.deleted) out.push(...(S.putBack(pr[0], pr[1], by, depth + 1) ?? []));
        // it came back with its parent (deleted together)
        if (!S.getRecord(coll, id).deleted) return out;
      }
      S.putRecord({ coll, id, owner: r.owner, share: r.share, deleted: false, data, by });
      out.push({ c: coll, id });
      // a calendar, list or folder: what was deleted with it (within two minutes) comes back in it too
      for (const [cc, field] of REFERS[coll] ?? []) {
        if (cc === 'mealplan') continue;
        const kids = db.prepare(`SELECT r.coll, r.id, r.owner, r.share,
            (SELECT v.data FROM versions v WHERE v.coll = r.coll AND v.id = r.id ORDER BY v.rev DESC LIMIT 1) AS kept
          FROM records r WHERE r.coll = ? AND r.deleted = 1 AND r.updated BETWEEN ? AND ?`).all(cc, r.updated - 120_000, r.updated + 120_000);
        for (const k of kids) {
          if (!k.kept || (k.coll === coll && k.id === id)) continue;
          let kd = null;
          try {
            kd = JSON.parse(open(key, k.kept, `${k.coll}/${k.id}`).toString('utf8'));
          } catch {
            continue;
          }
          if (kd?.[field] !== id) continue;
          S.putRecord({ coll: k.coll, id: k.id, owner: k.owner, share: k.share, deleted: false, data: kd, by });
          out.push({ c: k.coll, id: k.id });
        }
      }
      return out;
    },
    pruneVersions(olderThan) {
      return db.prepare('DELETE FROM versions WHERE saved < ?').run(olderThan).changes;
    },

    // ---- a phone's own backup files (sealed on disk in DATA_DIR/phone-backups) ----
    putPhoneBackup(device, app, bytes, name, keep = 10) {
      const id = newId('bak', 9);
      mkdirSync(join(dataDir, 'phone-backups'), { recursive: true });
      atomicWriteSync(join(dataDir, 'phone-backups', id), seal(key, bytes, `phone-backup/${id}`), tmpDir);
      db.prepare('INSERT INTO phone_backups (id, device, app, made, size, name) VALUES (?, ?, ?, ?, ?, ?)').run(id, device, app, now(), bytes.length, name ?? null);
      const old = db.prepare('SELECT id FROM phone_backups WHERE device = ? AND app = ? ORDER BY made DESC LIMIT -1 OFFSET ?').all(device, app, keep);
      for (const o of old) {
        db.prepare('DELETE FROM phone_backups WHERE id = ?').run(o.id);
        rmSync(join(dataDir, 'phone-backups', o.id), { force: true });
      }
      return id;
    },
    deletePhoneBackup(id) {
      db.prepare('DELETE FROM phone_backups WHERE id = ?').run(id);
      rmSync(join(dataDir, 'phone-backups', id), { force: true });
    },
    phoneBackups(device) {
      return db.prepare(`SELECT id, device, app, made, size, name FROM phone_backups ${device ? 'WHERE device = ?' : ''} ORDER BY made DESC`).all(...(device ? [device] : []));
    },
    getPhoneBackup(id) {
      const row = db.prepare('SELECT * FROM phone_backups WHERE id = ?').get(id);
      if (!row) return null;
      return { ...row, bytes: open(key, readFileSync(join(dataDir, 'phone-backups', id)), `phone-backup/${id}`) };
    },

    counts() {
      return db.prepare('SELECT coll, owner, COUNT(*) AS n FROM records WHERE deleted = 0 GROUP BY coll, owner').all();
    },
    rev: () => meta.get('rev', 0),

    // ---- files: content-addressed by the sha256 of the plain bytes, sealed on disk ----
    putFile(bytes, { type, owner }) {
      const hash = b64u(sha256(bytes));
      const path = join(dataDir, 'files', hash);
      if (!existsSync(path)) {
        atomicWriteSync(path, seal(key, bytes, `file/${hash}`), tmpDir);
        db.prepare('INSERT OR IGNORE INTO files (hash, size, type, owner, added, unused) VALUES (?, ?, ?, ?, ?, ?)').run(hash, bytes.length, type ?? null, owner, now(), now());
      } else {
        // sent again: its record is on the way, so its wait starts again (if nothing uses it yet)
        db.prepare('UPDATE files SET unused = ? WHERE hash = ? AND unused IS NOT NULL').run(now(), hash);
      }
      return hash;
    },
    getFile(hash) {
      const row = db.prepare('SELECT * FROM files WHERE hash = ?').get(hash);
      if (!row) return null;
      if (row.pieces) return { ...row, bytes: S.readFilePart(hash, 0, row.size) };
      return { ...row, bytes: open(key, readFileSync(join(dataDir, 'files', hash)), `file/${hash}`) };
    },
    /** A file's details without its bytes: { hash, size, type, owner, pieces }, or null. */
    fileInfo(hash) {
      return db.prepare('SELECT hash, size, type, owner, pieces FROM files WHERE hash = ?').get(hash) ?? null;
    },
    /** Part of a file: [length] bytes from [offset] (for big files, a piece at a time). */
    readFilePart(hash, offset, length) {
      const row = db.prepare('SELECT size, pieces FROM files WHERE hash = ?').get(hash);
      if (!row) return null;
      const from = Math.max(0, Math.min(offset, row.size));
      const to = Math.min(row.size, from + Math.max(0, length));
      if (!row.pieces) return open(key, readFileSync(join(dataDir, 'files', hash)), `file/${hash}`).subarray(from, to);
      const out = [];
      for (let i = Math.floor(from / PIECE); i * PIECE < to; i++) {
        const piece = open(key, readFileSync(join(dataDir, 'files', pieceName(hash, i))), `file/${hash}/${i}`);
        out.push(piece.subarray(Math.max(0, from - i * PIECE), Math.min(piece.length, to - i * PIECE)));
      }
      return Buffer.concat(out);
    },

    // ---- big files, in pieces (0.12) ----
    /**
     * Starts (or carries on with) sending a big file: one upload per phone and file. Returns the upload's row, or
     * { done: true } when the server has that file already.
     */
    startUpload({ device, person, sha, size, type }) {
      if (db.prepare('SELECT 1 FROM files WHERE hash = ?').get(sha)) {
        db.prepare('UPDATE files SET unused = ? WHERE hash = ? AND unused IS NOT NULL').run(now(), sha);
        return { done: true, hash: sha, size };
      }
      const id = `up_${b64u(sha256(Buffer.from(`${device}\n${sha}`))).slice(0, 16)}`;
      const row = db.prepare('SELECT * FROM uploads WHERE id = ?').get(id);
      if (row && row.size === size) return row;
      if (row) S.dropUpload(id);
      db.prepare('INSERT INTO uploads (id, device, person, sha, size, type, received, started, updated) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
        .run(id, device, person, sha, size, type ?? null, now(), now());
      return db.prepare('SELECT * FROM uploads WHERE id = ?').get(id);
    },
    upload(id) {
      return db.prepare('SELECT * FROM uploads WHERE id = ?').get(id) ?? null;
    },
    /**
     * The next piece of an upload, at [offset] (where the last one ended). Each piece is PIECE bytes but the last.
     * When the last is in, the file is checked against its hash and becomes a file like any other. Returns
     * { offset, done, hash }.
     */
    uploadPiece(id, offset, bytes) {
      const u = S.upload(id);
      if (!u) return null;
      if (offset !== u.received) return { offset: u.received, done: false, wrongOffset: true };
      const want = Math.min(PIECE, u.size - u.received);
      if (bytes.length !== want) return { offset: u.received, done: false, wrongSize: want };
      const i = u.received / PIECE;
      atomicWriteSync(join(dataDir, 'uploads', `${id}.p${String(i).padStart(6, '0')}`), seal(key, bytes, `file/${u.sha}/${i}`), tmpDir);
      const received = u.received + bytes.length;
      db.prepare('UPDATE uploads SET received = ?, updated = ? WHERE id = ?').run(received, now(), id);
      if (received < u.size) return { offset: received, done: false };
      // all here: does it hash to what the phone said? (each piece is opened and hashed in turn)
      const count = Math.ceil(u.size / PIECE);
      const h = createHash('sha256');
      for (let k = 0; k < count; k++) h.update(open(key, readFileSync(join(dataDir, 'uploads', `${id}.p${String(k).padStart(6, '0')}`)), `file/${u.sha}/${k}`));
      if (b64u(h.digest()) !== u.sha) {
        S.dropUpload(id);
        return { offset: 0, done: false, damaged: true };
      }
      if (!db.prepare('SELECT 1 FROM files WHERE hash = ?').get(u.sha)) {
        for (let k = 0; k < count; k++) renameSync(join(dataDir, 'uploads', `${id}.p${String(k).padStart(6, '0')}`), join(dataDir, 'files', pieceName(u.sha, k)));
        db.prepare('INSERT OR IGNORE INTO files (hash, size, type, owner, added, unused, pieces) VALUES (?, ?, ?, ?, ?, ?, ?)').run(u.sha, u.size, u.type, u.person, now(), now(), count);
      }
      S.dropUpload(id);
      return { offset: u.size, done: true, hash: u.sha };
    },
    dropUpload(id) {
      for (const f of readdirSync(join(dataDir, 'uploads'))) if (f.startsWith(`${id}.p`)) rmSync(join(dataDir, 'uploads', f), { force: true });
      db.prepare('DELETE FROM uploads WHERE id = ?').run(id);
    },
    /** Uploads nobody carried on with for [olderThan] go. */
    dropStaleUploads(olderThan) {
      const old = db.prepare('SELECT id FROM uploads WHERE updated < ?').all(olderThan);
      for (const { id } of old) S.dropUpload(id);
      return old.length;
    },
    /** Bytes waiting in a person's unfinished uploads (they count towards what they can put on the server). */
    uploadingBy(person) {
      return db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM uploads WHERE person = ?').get(person).n;
    },
    /**
     * May this person download this file? Whoever sent it, and anyone who can see a record that points at it.
     * (Before 0.9.3 any phone on the server could download any file whose hash it knew.)
     */
    canReadFile(person, hash) {
      const f = db.prepare('SELECT owner FROM files WHERE hash = ?').get(hash);
      if (!f) return false;
      if (f.owner === person) return true;
      for (const r of db.prepare('SELECT r.owner, r.share FROM file_refs f JOIN records r ON r.coll = f.coll AND r.id = f.id WHERE f.hash = ? AND r.deleted = 0').all(hash)) {
        if (canSee(person, r.owner, r.share)) return true;
      }
      return false;
    },
    /**
     * Deletes files no record has pointed at since before [olderThan] (a recording deleted for good, a card's old
     * photo), and at once those of someone taken off the server for good. Copies in server backups stay until those
     * backups go. Returns how many went.
     */
    dropUnusedFiles(olderThan) {
      const unused = db.prepare(`SELECT hash FROM files WHERE hash NOT IN (SELECT hash FROM file_refs)
        AND (unused < ? OR (unused IS NULL AND added < ?) OR owner NOT IN (SELECT id FROM people))`).all(olderThan, olderThan);
      for (const { hash } of unused) {
        rmSync(join(dataDir, 'files', hash), { force: true });
        for (const f of readdirSync(join(dataDir, 'files'))) if (f.startsWith(`${hash}.p`)) rmSync(join(dataDir, 'files', f), { force: true });
        db.prepare('DELETE FROM files WHERE hash = ?').run(hash);
      }
      return unused.length;
    },
    /** Bytes one person's phones have put on the server: files they sent and their phones' backups. */
    usedBy(person) {
      const f = db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE owner = ?').get(person).n;
      const b = db.prepare('SELECT COALESCE(SUM(b.size), 0) AS n FROM phone_backups b JOIN devices d ON d.id = b.device WHERE d.person = ?').get(person).n;
      return f + b;
    },
    storage() {
      const f = db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM files').get().n;
      const r = db.prepare('SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM records').get().n;
      return { files: f, records: r };
    },

    // ---- web sessions (hashes of the cookie only) ----
    addSession(token, ttlMs, label, person) {
      db.prepare('DELETE FROM sessions WHERE expires < ?').run(now());
      db.prepare('INSERT INTO sessions (hash, made, expires, label, person) VALUES (?, ?, ?, ?, ?)').run(b64u(sha256(token)), now(), now() + ttlMs, label ?? null, person ?? null);
    },
    dropSessionsOf(person) {
      db.prepare('DELETE FROM sessions WHERE person = ?').run(person);
    },
    session(token) {
      const r = db.prepare('SELECT * FROM sessions WHERE hash = ?').get(b64u(sha256(String(token))));
      return r && r.expires >= now() ? r : null;
    },
    dropSession(token) {
      db.prepare('DELETE FROM sessions WHERE hash = ?').run(b64u(sha256(String(token))));
    },
    dropAllSessions() {
      db.exec('DELETE FROM sessions');
    },

    // ---- first set-up: a one-time code from the server's log (or PLENTY_SETUP_CODE) ----
    setupCode() {
      if (env.PLENTY_SETUP_CODE) return String(env.PLENTY_SETUP_CODE);
      let c = meta.get('setup_code');
      if (!c) {
        const words = randomBytes(6).toString('hex').toUpperCase();
        c = `${words.slice(0, 4)}-${words.slice(4, 8)}-${words.slice(8, 12)}`;
        meta.set('setup_code', c);
      }
      return c;
    },
    checkSetupCode(given) {
      const want = Buffer.from(S.setupCode().replace(/[^A-Z0-9]/gi, '').toUpperCase());
      const got = Buffer.from(String(given ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase());
      return got.length === want.length && timingSafeEqual(got, want);
    },

    // ---- request nonces: kept on disk so a request can't be replayed after a restart ----
    /** Records a nonce; false if it was seen before (and hasn't expired). */
    useNonce(k, expires) {
      db.prepare('DELETE FROM nonces WHERE expires < ?').run(now());
      try {
        db.prepare('INSERT INTO nonces (k, expires) VALUES (?, ?)').run(k, expires);
        return true;
      } catch {
        return false;
      }
    },
  };
  return S;
}
