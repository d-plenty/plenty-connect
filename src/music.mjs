// Plenty Music's part of the household server, set up once by an admin on the Music tab:
//
//   Requests: Lidarr's address and API key live here (sealed on disk) and never go to a phone. A phone asks for a
//   song (its single, else the album it's on), an album, or everything by an artist; the server finds it on
//   MusicBrainz and adds it to Lidarr with only that release monitored. Admins can ask for approval first.
//   Speakers: Music Assistant's address and token, shared with everyone in the household so nobody sets it up twice.
//   Links: "open in Apple Music / Spotify / ..." looked up with one Odesli key for the household, cached a week.
//   Finds: songs people found with Listen, kept per person so they're on all their phones.

import { seal, open, b64u } from './store.mjs';
import { HttpError } from './auth.mjs';
import { randomBytes } from 'node:crypto';

const TIMEOUT = 15_000;
const UA = 'PlentyConnect/1 (https://github.com/plentysoftware/plenty-connect)';

export function makeMusic(S, { now = () => Date.now(), log = () => {}, fetchFn = fetch } = {}) {
  const cfg = () => S.house()?.music ?? {};
  const save = (m) => {
    const h = S.house();
    h.music = m;
    S.setHouse(h);
  };
  const secret = (sealed, label) => (sealed ? open(S.key, Buffer.from(sealed, 'base64url'), label).toString('utf8') : null);
  const sealIt = (v, label) => b64u(seal(S.key, Buffer.from(String(v)), label));
  const cleanUrl = (url, what) => {
    try {
      const x = new URL(String(url ?? '').trim().replace(/\/+$/, ''));
      if (x.protocol !== 'http:' && x.protocol !== 'https:') throw new Error();
      return `${x.protocol}//${x.host}${x.pathname.replace(/\/+$/, '')}`;
    } catch {
      throw new HttpError(400, 'url', `Use ${what}'s address, like http://192.168.1.10:8686.`);
    }
  };

  async function get(url, { headers = {}, method = 'GET', body } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const r = await fetchFn(url, { method, headers: { 'User-Agent': UA, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
      const text = await r.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: r.status, ok: r.ok, json, text };
    } catch (e) {
      throw new HttpError(502, 'unreachable', e?.name === 'AbortError' ? 'It didn\'t answer in time.' : 'Couldn\'t reach it at that address.');
    } finally {
      clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------ Lidarr

  const lidarr = async (method, path, body) => {
    const c = cfg().lidarr;
    if (!c) throw new HttpError(409, 'lidarr', 'Lidarr isn\'t connected.');
    const r = await get(c.url + path, { method, body, headers: { 'X-Api-Key': secret(c.key, 'lidarr-key') } });
    if (r.status === 401) throw new HttpError(400, 'lidarr-key', 'Lidarr didn\'t accept that API key (Settings › General › Security in Lidarr).');
    if (!r.ok) throw new HttpError(502, 'lidarr', `Lidarr said: ${r.json?.message ?? (Array.isArray(r.json) ? r.json.map((e) => e.errorMessage).join(' ') : r.status)}`);
    return r.json;
  };

  /** Checks Lidarr and returns what can be picked: root folders, quality and metadata profiles. */
  async function connectLidarr({ url, key, rootFolder, qualityProfileId, metadataProfileId, approval, wholeArtist }) {
    const u = cleanUrl(url, 'Lidarr');
    const old = cfg().lidarr;
    const k = String(key ?? '').trim() || (old?.url === u ? secret(old.key, 'lidarr-key') : null);
    if (!k) throw new HttpError(400, 'lidarr-key', 'Paste Lidarr\'s API key (Settings › General › Security).');
    const probe = async (path) => {
      const r = await get(u + path, { headers: { 'X-Api-Key': k } });
      if (r.status === 401) throw new HttpError(400, 'lidarr-key', 'Lidarr didn\'t accept that API key.');
      if (!r.ok) throw new HttpError(502, 'lidarr', `Lidarr answered ${r.status}. Is that Lidarr's address?`);
      return r.json;
    };
    const status = await probe('/api/v1/system/status');
    const roots = (await probe('/api/v1/rootfolder')) ?? [];
    const quality = (await probe('/api/v1/qualityprofile')) ?? [];
    const metadata = (await probe('/api/v1/metadataprofile')) ?? [];
    const pick = (list, want, fallback) => list.find((x) => String(x.id ?? x.path) === String(want)) ?? fallback;
    const m = cfg();
    m.lidarr = {
      url: u, key: sealIt(k, 'lidarr-key'), version: status?.version ?? '',
      rootFolder: pick(roots, rootFolder, roots[0])?.path ?? null,
      qualityProfileId: pick(quality, qualityProfileId, quality[0])?.id ?? null,
      metadataProfileId: pick(metadata, metadataProfileId, metadata[0])?.id ?? null,
      approval: approval ?? old?.approval ?? false,
      wholeArtist: wholeArtist ?? old?.wholeArtist ?? true,
      error: null, lastOk: now(),
    };
    save(m);
    return status;
  }

  async function lidarrChoices() {
    const c = cfg().lidarr;
    if (!c) return null;
    try {
      const [roots, quality, metadata] = await Promise.all([lidarr('GET', '/api/v1/rootfolder'), lidarr('GET', '/api/v1/qualityprofile'), lidarr('GET', '/api/v1/metadataprofile')]);
      return {
        roots: (roots ?? []).map((r) => ({ path: r.path, free: r.freeSpace ?? null })),
        quality: (quality ?? []).map((q) => ({ id: q.id, name: q.name })),
        metadata: (metadata ?? []).map((q) => ({ id: q.id, name: q.name, albums: (q.primaryAlbumTypes ?? []).filter((t) => t.allowed).map((t) => t.albumType?.name) })),
      };
    } catch (e) {
      return { error: e.message };
    }
  }

  // MusicBrainz: finding the release (single or album) a request means. One request a second, as it asks.
  let mbLast = 0;
  const mb = async (path) => {
    const wait = mbLast + 1100 - now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    mbLast = now();
    const r = await get(`https://musicbrainz.org/ws/2/${path}${path.includes('?') ? '&' : '?'}fmt=json`);
    if (!r.ok) throw new HttpError(502, 'musicbrainz', 'MusicBrainz didn\'t answer. Try again in a minute.');
    return r.json;
  };
  const q = (s) => String(s ?? '').replace(/["\\]/g, ' ').trim();
  const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '').replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  /** The release group to get: for a song, its single if there is one, else the earliest album with it on. */
  async function findRelease({ kind, title, artist, album }) {
    if (kind === 'album') {
      const r = await mb(`release-group?query=${encodeURIComponent(`releasegroup:"${q(album || title)}" AND artist:"${q(artist)}"`)}&limit=10`);
      const groups = (r?.['release-groups'] ?? []).filter((g) => norm(g['artist-credit']?.map((a) => a.name).join(' ')).includes(norm(artist).split(' ')[0] ?? ''));
      const best = groups.find((g) => norm(g.title) === norm(album || title)) ?? groups[0];
      return best ? { mbid: best.id, title: best.title, type: best['primary-type'] ?? 'Album', artistMbid: best['artist-credit']?.[0]?.artist?.id, artist: best['artist-credit']?.[0]?.name } : null;
    }
    const r = await mb(`recording?query=${encodeURIComponent(`recording:"${q(title)}" AND artist:"${q(artist)}"`)}&limit=15`);
    const recs = (r?.recordings ?? []).filter((x) => norm(x.title) === norm(title) || norm(x.title).startsWith(norm(title)));
    const groups = [];
    for (const rec of recs) for (const rel of rec.releases ?? []) {
      const g = rel['release-group'];
      if (!g || (g['secondary-types'] ?? []).length) continue;
      groups.push({ mbid: g.id, title: g.title, type: g['primary-type'] ?? 'Album', date: rel.date ?? '9999', artistMbid: rec['artist-credit']?.[0]?.artist?.id, artist: rec['artist-credit']?.[0]?.name });
    }
    if (!groups.length) return null;
    const single = groups.filter((g) => g.type === 'Single').sort((a, b) => a.date.localeCompare(b.date))[0];
    if (single) return single;
    return groups.filter((g) => g.type === 'Album').sort((a, b) => a.date.localeCompare(b.date))[0] ?? groups[0];
  }

  async function artistInLidarr(mbid) {
    const list = await lidarr('GET', `/api/v1/artist?mbId=${encodeURIComponent(mbid)}`);
    return (list ?? []).find((a) => a.foreignArtistId === mbid) ?? null;
  }

  async function addArtist(artistMbid, name, { whole }) {
    const c = cfg().lidarr;
    if (!c.rootFolder || !c.qualityProfileId || !c.metadataProfileId) throw new HttpError(409, 'lidarr-setup', 'Pick Lidarr\'s root folder and profiles on the Music tab first.');
    const found = (await lidarr('GET', `/api/v1/artist/lookup?term=${encodeURIComponent(`lidarr:${artistMbid}`)}`))?.[0];
    return lidarr('POST', '/api/v1/artist', {
      ...(found ?? {}), foreignArtistId: artistMbid, artistName: found?.artistName ?? name,
      qualityProfileId: c.qualityProfileId, metadataProfileId: c.metadataProfileId, rootFolderPath: c.rootFolder,
      monitored: true, monitorNewItems: whole ? 'all' : 'none',
      addOptions: { monitor: whole ? 'all' : 'none', searchForMissingAlbums: !!whole },
    });
  }

  /** Puts one request into Lidarr. Returns words for the person. */
  async function fulfil(r) {
    if (r.kind === 'artist') {
      if (!cfg().lidarr?.wholeArtist) throw new HttpError(403, 'whole-artist', 'Whole-artist requests are turned off on this server.');
      const rel = await findRelease({ kind: 'song', title: r.title, artist: r.artist }) ?? await findRelease({ kind: 'album', title: r.album || r.title, artist: r.artist });
      const artistMbid = rel?.artistMbid ?? (await mb(`artist?query=${encodeURIComponent(`artist:"${q(r.artist)}"`)}&limit=1`))?.artists?.[0]?.id;
      if (!artistMbid) throw new HttpError(404, 'not-found', `Couldn't find ${r.artist} on MusicBrainz.`);
      const have = await artistInLidarr(artistMbid);
      if (have) {
        await lidarr('PUT', `/api/v1/artist/${have.id}`, { ...have, monitored: true, monitorNewItems: 'all' });
        const albums = (await lidarr('GET', `/api/v1/album?artistId=${have.id}`)) ?? [];
        await lidarr('PUT', '/api/v1/album/monitor', { albumIds: albums.map((a) => a.id), monitored: true });
        await lidarr('POST', '/api/v1/command', { name: 'ArtistSearch', artistId: have.id });
      } else await addArtist(artistMbid, r.artist, { whole: true });
      return `Everything by ${r.artist} is on its way`;
    }
    const rel = await findRelease(r);
    if (!rel) throw new HttpError(404, 'not-found', `Couldn't find "${r.kind === 'album' ? r.album || r.title : r.title}" by ${r.artist} on MusicBrainz.`);
    let artist = rel.artistMbid ? await artistInLidarr(rel.artistMbid) : null;
    if (!artist) artist = await addArtist(rel.artistMbid, rel.artist ?? r.artist, { whole: false });
    // the artist's albums take a moment to appear after adding: look a few times
    let album = null;
    for (let i = 0; i < 6 && !album; i++) {
      const albums = (await lidarr('GET', `/api/v1/album?artistId=${artist.id}`)) ?? [];
      album = albums.find((a) => a.foreignAlbumId === rel.mbid) ?? null;
      if (!album) {
        if (i === 0) await lidarr('POST', '/api/v1/command', { name: 'RefreshArtist', artistId: artist.id }).catch(() => {});
        await new Promise((res) => setTimeout(res, 2500));
      }
    }
    if (!album) throw new HttpError(409, 'lidarr-profile', `Lidarr doesn't list "${rel.title}" for ${rel.artist ?? r.artist}. Its metadata profile may leave out ${rel.type.toLowerCase()}s.`);
    await lidarr('PUT', '/api/v1/album/monitor', { albumIds: [album.id], monitored: true });
    await lidarr('POST', '/api/v1/command', { name: 'AlbumSearch', albumIds: [album.id] });
    return rel.type === 'Single' ? `Requested the single "${rel.title}"` : `Requested the ${rel.type.toLowerCase()} "${rel.title}"`;
  }

  const requests = () => cfg().requests ?? [];
  const saveRequests = (list) => { const m = cfg(); m.requests = list.slice(-500); save(m); };

  async function request(person, body) {
    const c = cfg().lidarr;
    if (!c) throw new HttpError(409, 'lidarr', 'Requests aren\'t set up: an admin connects Lidarr on the server\'s Music tab.');
    const kind = ['song', 'album', 'artist'].includes(body.kind) ? body.kind : 'song';
    const r = {
      id: 'req_' + randomBytes(6).toString('base64url'), person, kind,
      title: String(body.title ?? '').slice(0, 200), artist: String(body.artist ?? '').slice(0, 200), album: String(body.album ?? '').slice(0, 200),
      at: now(), status: 'waiting', message: '',
    };
    if (!r.artist || !(r.title || r.album)) throw new HttpError(400, 'request', 'Say what to request: a title and an artist.');
    if (kind === 'artist' && !c.wholeArtist) throw new HttpError(403, 'whole-artist', 'Whole-artist requests are turned off on this server.');
    const dup = requests().find((x) => x.kind === r.kind && norm(x.title) === norm(r.title) && norm(x.artist) === norm(r.artist) && x.status !== 'failed' && x.status !== 'refused');
    if (dup) return { ...out(dup), message: 'Already requested' };
    const admin = S.person(person)?.admin;
    if (c.approval && !admin) {
      saveRequests([...requests(), r]);
      log(`music request waiting: ${r.kind} ${r.title} by ${r.artist}`);
      return { ...out(r), message: 'Sent: an admin approves requests first' };
    }
    return run(r);
  }

  async function run(r) {
    try {
      r.message = await fulfil(r);
      r.status = 'sent';
    } catch (e) {
      r.status = 'failed';
      r.message = e.message;
    }
    saveRequests([...requests().filter((x) => x.id !== r.id), r]);
    if (r.status === 'failed') throw new HttpError(502, 'request', r.message);
    return { ...out(r) };
  }

  async function decide(id, approve) {
    const r = requests().find((x) => x.id === id);
    if (!r) throw new HttpError(404, 'request', 'That request isn\'t there any more.');
    if (!approve) { r.status = 'refused'; saveRequests(requests().map((x) => (x.id === id ? r : x))); return out(r); }
    return run(r).catch((e) => ({ ...out(r), error: e.message }));
  }

  const out = (r) => ({ id: r.id, kind: r.kind, title: r.title, artist: r.artist, album: r.album, status: r.status, message: r.message, at: String(r.at), who: S.person(r.person)?.name ?? '' });

  // ------------------------------------------------------------ links (Odesli, cached)

  const cache = new Map();
  async function links(body) {
    const m = cfg();
    const key = secret(m.odesli?.key, 'odesli-key');
    const seed = body.appleMusic || body.spotify;
    if (!seed) return { links: {} };
    const ck = seed;
    const hit = cache.get(ck);
    if (hit && now() - hit.at < 7 * 86_400_000) return { links: hit.links };
    const r = await get(`https://api.song.link/v1-alpha.1/links?url=${encodeURIComponent(seed)}&userCountry=${encodeURIComponent(m.country ?? 'AU')}${key ? `&key=${encodeURIComponent(key)}` : ''}`);
    const by = r.json?.linksByPlatform ?? {};
    const out = Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v?.url]).filter(([, v]) => v));
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    cache.set(ck, { at: now(), links: out });
    return { links: out };
  }

  // ------------------------------------------------------------ finds

  function addFind(person, f) {
    const m = cfg();
    m.finds = m.finds ?? {};
    const list = m.finds[person] ?? [];
    const cover = String(f.cover ?? '').trim();
    const item = {
      title: String(f.title ?? '').slice(0, 200), artist: String(f.artist ?? '').slice(0, 200), album: String(f.album ?? '').slice(0, 200), year: String(f.year ?? '').slice(0, 10),
      isrc: String(f.isrc ?? '').slice(0, 20), at: Number(f.at) || now(), by: String(f.by ?? '').slice(0, 20),
      // the cover's address, when the phone has one: http or https only
      cover: /^https?:\/\/\S+$/i.test(cover) && cover.length <= 500 ? cover : '',
    };
    if (!item.title) throw new HttpError(400, 'find', 'A find needs a title.');
    m.finds[person] = [item, ...list.filter((x) => !(x.title === item.title && x.artist === item.artist && Math.abs(x.at - item.at) < 600_000))].slice(0, 500);
    save(m);
    return { ok: true };
  }

  /** This person's song finds, newest first: back after a reinstall, the new app ID, or on a second phone. */
  function myFinds(person) {
    return { finds: (cfg().finds?.[person] ?? []).map((f) => ({ title: f.title, artist: f.artist, album: f.album, year: f.year, isrc: f.isrc, at: f.at, by: f.by, cover: f.cover ?? '' })) };
  }

  /** Removes this person's finds that match { at, title } (the same find, removed on a phone). */
  function removeFinds(person, body) {
    const list = Array.isArray(body?.finds) ? body.finds.slice(0, 500) : null;
    if (!list) throw new HttpError(400, 'finds', 'Send { finds: [{ at, title }] }.');
    const m = cfg();
    const mine = m.finds?.[person] ?? [];
    const gone = (x) => list.some((r) => Number(r?.at) === x.at && String(r?.title ?? '') === x.title);
    const left = mine.filter((x) => !gone(x));
    if (left.length !== mine.length) {
      m.finds = { ...(m.finds ?? {}), [person]: left };
      save(m);
    }
    return { ok: true, removed: mine.length - left.length };
  }

  /** Everything Music keeps for a person (or everyone, '*'): their finds and their requests. For downloads. */
  function personData(person) {
    const m = cfg();
    if (person === '*') return { finds: m.finds ?? {}, requests: requests().map(out) };
    return { finds: m.finds?.[person] ?? [], requests: requests().filter((r) => r.person === person).map(out) };
  }

  /** A person's finds and requests go with them (they were deleted from the server). */
  function forgetPerson(person) {
    const m = cfg();
    let changed = false;
    if (m.finds?.[person]) {
      delete m.finds[person];
      changed = true;
    }
    const left = (m.requests ?? []).filter((r) => r.person !== person);
    if (left.length !== (m.requests ?? []).length) {
      m.requests = left;
      changed = true;
    }
    if (changed) save(m);
  }

  // ------------------------------------------------------------ what phones and the web page see

  function phoneConfig() {
    const m = cfg();
    const ma = m.ma ? { url: m.ma.url, token: secret(m.ma.token, 'ma-token') } : null;
    return {
      requests: !!m.lidarr, wholeArtist: !!m.lidarr?.wholeArtist, approval: !!m.lidarr?.approval,
      musicAssistant: ma, links: true,
      why: m.lidarr ? null : 'Your Plenty Connect server doesn\'t have Lidarr connected yet. An admin adds it on the server\'s Music tab.',
    };
  }

  function myRequests(person) {
    return { requests: requests().filter((r) => r.person === person).reverse().slice(0, 100).map(out) };
  }

  async function status() {
    const m = cfg();
    return {
      lidarr: m.lidarr ? { url: m.lidarr.url, version: m.lidarr.version, rootFolder: m.lidarr.rootFolder, qualityProfileId: m.lidarr.qualityProfileId, metadataProfileId: m.lidarr.metadataProfileId, approval: !!m.lidarr.approval, wholeArtist: !!m.lidarr.wholeArtist, choices: await lidarrChoices() } : null,
      musicAssistant: m.ma ? { url: m.ma.url } : null,
      odesli: !!m.odesli?.key,
      requests: requests().slice().reverse().slice(0, 200).map(out),
    };
  }

  async function setMusicAssistant({ url, token }) {
    const u = cleanUrl(url, 'Music Assistant');
    const old = cfg().ma;
    const t = String(token ?? '').trim() || (old?.url === u ? secret(old.token, 'ma-token') : null);
    if (!t) throw new HttpError(400, 'ma-token', 'Paste a Music Assistant token (Music Assistant: Settings › Users › Create token).');
    const r = await get(u + '/api', { method: 'POST', headers: { Authorization: `Bearer ${t}` }, body: { command: 'players/all', message_id: 'check', args: {} } });
    if (r.status === 401 || r.status === 403) throw new HttpError(400, 'ma-token', 'Music Assistant didn\'t accept that token.');
    if (!r.ok) throw new HttpError(502, 'ma', `Music Assistant answered ${r.status}. It needs version 2.7 or newer.`);
    const m = cfg();
    m.ma = { url: u, token: sealIt(t, 'ma-token') };
    save(m);
    const players = Array.isArray(r.json?.result ?? r.json) ? (r.json?.result ?? r.json).length : 0;
    return { ok: true, players };
  }

  function setOptions(body) {
    const m = cfg();
    if (m.lidarr) {
      for (const k of ['approval', 'wholeArtist']) if (body[k] != null) m.lidarr[k] = !!body[k];
      for (const k of ['rootFolder', 'qualityProfileId', 'metadataProfileId']) if (body[k] != null) m.lidarr[k] = body[k];
    }
    if (body.odesliKey != null) m.odesli = String(body.odesliKey).trim() ? { key: sealIt(String(body.odesliKey).trim(), 'odesli-key') } : null;
    if (body.country != null && /^[A-Z]{2}$/.test(String(body.country))) m.country = String(body.country);
    save(m);
  }

  function disconnect(what) {
    const m = cfg();
    if (what === 'lidarr') delete m.lidarr;
    if (what === 'ma') delete m.ma;
    save(m);
  }

  return { phoneConfig, request, myRequests, links, addFind, myFinds, removeFinds, personData, forgetPerson, status, connectLidarr, setMusicAssistant, setOptions, disconnect, decide, findRelease };
}
