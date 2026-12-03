// Map regions kept on the server for Plenty Maps (CoMaps .mwm files), so phones can download them from home
// instead of from CoMaps' servers, saving mobile data. They're public map data, so they're stored as they
// are (not sealed) in DATA_DIR/maps/. A phone that downloads a region can hand it to the server; other phones
// then get it from here. Fetching new map data from CoMaps on a schedule is added with Plenty Maps 0.1.0.

import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { HttpError } from './auth.mjs';

export const MAP_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.,()'-]{0,120}\.mwm$/;
const MAX = 4 * 1024 ** 3;

export function makeMaps(S, { now = () => Date.now() } = {}) {
  const dir = join(S.dataDir, 'maps');
  mkdirSync(dir, { recursive: true });
  const info = () => S.meta.get('maps', { regions: {}, preferServer: true });

  function list() {
    const meta = info();
    return readdirSync(dir).filter((f) => MAP_NAME.test(f)).map((f) => {
      const st = statSync(join(dir, f));
      return { name: f, size: st.size, version: meta.regions[f]?.version ?? null, added: meta.regions[f]?.added ?? st.mtimeMs, by: meta.regions[f]?.by ?? null };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  function path(name) {
    if (!MAP_NAME.test(name)) throw new HttpError(400, 'name', "That isn't a map region file.");
    return join(dir, name);
  }
  /** Streams an upload to disk, checking its sha256 matches what the phone signed. */
  async function receive(req, name, sha, { version, by }) {
    const target = path(name);
    const len = Number(req.headers['content-length'] ?? 0);
    if (len > MAX) throw new HttpError(413, 'too-big', 'That map is bigger than 4 GB.');
    const tmp = join(S.tmpDir, `map-${randomBytes(6).toString('hex')}`);
    const hash = createHash('sha256');
    let size = 0;
    const count = new Transform({
      transform(chunk, _e, cb) {
        size += chunk.length;
        if (size > MAX) return cb(new HttpError(413, 'too-big', 'That map is bigger than 4 GB.'));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(req, count, createWriteStream(tmp, { mode: 0o600 }));
      if (sha && hash.digest('base64url') !== sha) throw new HttpError(400, 'checksum', 'The map file arrived damaged. Try again.');
      renameSync(tmp, target);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    const m = info();
    m.regions[name] = { version: version ?? null, added: now(), by };
    S.meta.set('maps', m);
    return { name, size };
  }
  function send(res, name) {
    const p = path(name);
    if (!existsSync(p)) throw new HttpError(404, 'not-found', "That map isn't on the server.");
    const st = statSync(p);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return pipeline(createReadStream(p), res);
  }
  function remove(name) {
    rmSync(path(name), { force: true });
    const m = info();
    delete m.regions[name];
    S.meta.set('maps', m);
  }
  function setPrefer(on) {
    const m = info();
    m.preferServer = !!on;
    S.meta.set('maps', m);
  }
  return { list, receive, send, remove, info, setPrefer };
}
