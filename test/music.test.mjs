import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { makeMusic } from '../src/music.mjs';

// A tiny stand-in for the store: one household, two people (an admin and not).
function fakeStore() {
  let house = { name: 'Home' };
  const people = { per_admin: { id: 'per_admin', name: 'Declan', admin: true }, per_kid: { id: 'per_kid', name: 'Sam', admin: false } };
  return { key: randomBytes(32), house: () => house, setHouse: (h) => { house = JSON.parse(JSON.stringify(h)); }, person: (id) => people[id], people: () => Object.values(people) };
}

// A pretend Lidarr, MusicBrainz, Music Assistant and Odesli, recording what was asked.
function fakeNet() {
  const calls = [];
  const lidarr = { artists: [], albums: [], monitored: [], commands: [] };
  const json = (status, body) => ({ status, ok: status < 400, text: async () => JSON.stringify(body) });
  const fetchFn = async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, method: opts.method ?? 'GET', body, headers: opts.headers });
    if (u.host === 'lidarr:8686') {
      if (opts.headers['X-Api-Key'] !== 'secret') return json(401, {});
      const p = u.pathname;
      if (p === '/api/v1/system/status') return json(200, { version: '2.9.6' });
      if (p === '/api/v1/rootfolder') return json(200, [{ id: 1, path: '/music' }]);
      if (p === '/api/v1/qualityprofile') return json(200, [{ id: 3, name: 'Lossless' }]);
      if (p === '/api/v1/metadataprofile') return json(200, [{ id: 2, name: 'Standard', primaryAlbumTypes: [{ allowed: true, albumType: { name: 'Album' } }, { allowed: true, albumType: { name: 'Single' } }] }]);
      if (p === '/api/v1/artist' && (opts.method ?? 'GET') === 'GET') return json(200, lidarr.artists.filter((a) => a.foreignArtistId === u.searchParams.get('mbId')));
      if (p === '/api/v1/artist/lookup') return json(200, [{ artistName: 'Mira Vale', foreignArtistId: 'art-1' }]);
      if (p === '/api/v1/artist' && opts.method === 'POST') {
        const a = { ...body, id: lidarr.artists.length + 10 };
        lidarr.artists.push(a);
        lidarr.albums.push({ id: 100, artistId: a.id, foreignAlbumId: 'rg-single' }, { id: 101, artistId: a.id, foreignAlbumId: 'rg-album' });
        return json(201, a);
      }
      if (p === '/api/v1/album') return json(200, lidarr.albums.filter((x) => String(x.artistId) === u.searchParams.get('artistId')));
      if (p === '/api/v1/album/monitor') { lidarr.monitored.push(...body.albumIds); return json(202, {}); }
      if (p === '/api/v1/command') { lidarr.commands.push(body); return json(201, {}); }
      return json(404, {});
    }
    if (u.host === 'musicbrainz.org') {
      if (u.pathname.endsWith('/recording')) return json(200, { recordings: [{ title: 'Golden Hour', 'artist-credit': [{ name: 'Mira Vale', artist: { id: 'art-1' } }], releases: [
        { date: '2025-03-01', 'release-group': { id: 'rg-album', title: 'Night Drives', 'primary-type': 'Album', 'secondary-types': [] } },
        { date: '2024-11-01', 'release-group': { id: 'rg-single', title: 'Golden Hour', 'primary-type': 'Single', 'secondary-types': [] } },
        { date: '2026-01-01', 'release-group': { id: 'rg-live', title: 'Live', 'primary-type': 'Album', 'secondary-types': ['Live'] } },
      ] }] });
      if (u.pathname.endsWith('/release-group')) return json(200, { 'release-groups': [{ id: 'rg-album', title: 'Night Drives', 'primary-type': 'Album', 'artist-credit': [{ name: 'Mira Vale', artist: { id: 'art-1' } }] }] });
    }
    if (u.host === 'ma:8095') {
      if (opts.headers.Authorization !== 'Bearer matoken') return json(401, {});
      return json(200, { result: [{ player_id: 'kitchen' }, { player_id: 'lounge' }] });
    }
    if (u.host === 'api.song.link') return json(200, { linksByPlatform: { spotify: { url: 'https://open.spotify.com/track/x' }, qobuz: { url: 'https://qobuz.com/x' } } });
    return json(404, {});
  };
  return { fetchFn, calls, lidarr };
}

const setup = async () => {
  const S = fakeStore();
  const net = fakeNet();
  const music = makeMusic(S, { fetchFn: net.fetchFn, now: () => Date.now() + 10_000_000 });
  return { S, net, music };
};

test('nothing is offered until Lidarr is connected', async () => {
  const { music } = await setup();
  assert.equal(music.phoneConfig().requests, false);
  await assert.rejects(music.request('per_admin', { kind: 'song', title: 'x', artist: 'y' }), /isn't set up|aren't set up/);
});

test('a wrong Lidarr key is refused with plain words', async () => {
  const { music } = await setup();
  await assert.rejects(music.connectLidarr({ url: 'http://lidarr:8686', key: 'nope' }), /didn't accept that API key/);
});

test('connecting picks the first root folder and profiles, and the key never leaves the server', async () => {
  const { music, S } = await setup();
  await music.connectLidarr({ url: 'http://lidarr:8686/', key: 'secret' });
  const st = await music.status();
  assert.equal(st.lidarr.rootFolder, '/music');
  assert.equal(st.lidarr.qualityProfileId, 3);
  assert.equal(JSON.stringify(st).includes('secret'), false);
  assert.equal(JSON.stringify(S.house()).includes('secret'), false, 'sealed on disk');
  assert.equal(JSON.stringify(music.phoneConfig()).includes('secret'), false);
});

test('a song request gets its single, monitors only that release, and searches', async () => {
  const { music, net } = await setup();
  await music.connectLidarr({ url: 'http://lidarr:8686', key: 'secret' });
  const r = await music.request('per_admin', { kind: 'song', title: 'Golden Hour', artist: 'Mira Vale', album: 'Night Drives' });
  assert.equal(r.status, 'sent');
  assert.match(r.message, /single "Golden Hour"/);
  assert.deepEqual(net.lidarr.monitored, [100]);
  assert.equal(net.lidarr.artists[0].addOptions.monitor, 'none', 'the rest of the artist is not monitored');
  assert.ok(net.lidarr.commands.some((c) => c.name === 'AlbumSearch' && c.albumIds[0] === 100));
});

test('an album request gets that album', async () => {
  const { music, net } = await setup();
  await music.connectLidarr({ url: 'http://lidarr:8686', key: 'secret' });
  const r = await music.request('per_admin', { kind: 'album', title: 'Night Drives', artist: 'Mira Vale', album: 'Night Drives' });
  assert.equal(r.status, 'sent');
  assert.ok(net.lidarr.monitored.includes(101));
});

test('with approval on, a non-admin waits and an admin approves', async () => {
  const { music, net } = await setup();
  await music.connectLidarr({ url: 'http://lidarr:8686', key: 'secret', approval: true });
  const r = await music.request('per_kid', { kind: 'song', title: 'Golden Hour', artist: 'Mira Vale' });
  assert.equal(r.status, 'waiting');
  assert.equal(net.lidarr.monitored.length, 0);
  const again = await music.request('per_kid', { kind: 'song', title: 'Golden Hour', artist: 'Mira Vale' });
  assert.match(again.message, /Already requested/);
  const st = await music.status();
  const id = st.requests[0].id;
  const done = await music.decide(id, true);
  assert.equal(done.status, 'sent');
  assert.deepEqual(net.lidarr.monitored, [100]);
});

test('whole-artist requests can be turned off', async () => {
  const { music } = await setup();
  await music.connectLidarr({ url: 'http://lidarr:8686', key: 'secret', wholeArtist: false });
  await assert.rejects(music.request('per_admin', { kind: 'artist', title: 'x', artist: 'Mira Vale' }), /turned off/);
  assert.equal(music.phoneConfig().wholeArtist, false);
});

test('Music Assistant is checked, sealed, and shared with phones', async () => {
  const { music, S } = await setup();
  await assert.rejects(music.setMusicAssistant({ url: 'http://ma:8095', token: 'bad' }), /didn't accept/);
  const r = await music.setMusicAssistant({ url: 'http://ma:8095', token: 'matoken' });
  assert.equal(r.players, 2);
  assert.equal(JSON.stringify(S.house()).includes('matoken'), false);
  assert.deepEqual(music.phoneConfig().musicAssistant, { url: 'http://ma:8095', token: 'matoken' });
});

test('links are looked up once and cached', async () => {
  const { music, net } = await setup();
  const a = await music.links({ appleMusic: 'https://music.apple.com/x' });
  const b = await music.links({ appleMusic: 'https://music.apple.com/x' });
  assert.equal(a.links.qobuz, 'https://qobuz.com/x');
  assert.deepEqual(a, b);
  assert.equal(net.calls.filter((c) => c.url.includes('song.link')).length, 1);
});

test('finds are kept per person, without repeats', async () => {
  const { music, S } = await setup();
  music.addFind('per_admin', { title: 'A', artist: 'B', at: 1000 });
  music.addFind('per_admin', { title: 'A', artist: 'B', at: 2000 });
  music.addFind('per_kid', { title: 'C', artist: 'D' });
  assert.equal(S.house().music.finds.per_admin.length, 1);
  assert.equal(S.house().music.finds.per_kid.length, 1);
});
