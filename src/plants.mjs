// Plenty Plants on the server:
//   Soil sensors: the household's Home Assistant soil moisture sensors (device_class moisture, in %), for people an
//     admin has given Home Assistant to. The address and token stay here, as for Plenty To Do.
//   Identify (optional): a Pl@ntNet key for the whole household, set by an admin. Phones send their photos here and
//     the server asks Pl@ntNet, so nobody needs their own key. The key is sealed on disk and never goes to a phone.
//   AI (optional): the household's own AI on the network (Ollama, or anything that speaks Ollama's /api/generate),
//     so phones can ask it about their plants without a key of their own.
// With nothing set up, identify and AI answer 404, which the app reads as "not on this server" and quietly leaves out.

import { seal, open, b64u } from './store.mjs';
import { HttpError } from './auth.mjs';

const TIMEOUT = 30_000;
const AI_TIMEOUT = 120_000;
const UA = 'PlentyConnect/1 (https://github.com/plentysoftware/plenty-connect)';
const PLANTNET = 'https://my-api.plantnet.org/v2/identify/all';
const ORGANS = new Set(['leaf', 'flower', 'fruit', 'bark', 'auto', 'habit', 'other']);
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export function makePlants(S, { ha, fetchFn = fetch, log = () => {} } = {}) {
  const cfg = () => S.house()?.plants ?? {};
  const save = (p) => {
    const h = S.house();
    h.plants = p;
    S.setHouse(h);
  };
  const secret = (sealed, label) => (sealed ? open(S.key, Buffer.from(sealed, 'base64url'), label).toString('utf8') : null);
  const sealIt = (v, label) => b64u(seal(S.key, Buffer.from(String(v)), label));
  const cleanUrl = (url) => {
    try {
      const x = new URL(String(url ?? '').trim().replace(/\/+$/, ''));
      if (x.protocol !== 'http:' && x.protocol !== 'https:') throw new Error();
      return `${x.protocol}//${x.host}${x.pathname.replace(/\/+$/, '')}`;
    } catch {
      throw new HttpError(400, 'url', 'Use your AI\'s address, like http://192.168.1.10:11434.');
    }
  };

  async function fetchIt(url, opts, ms = TIMEOUT) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetchFn(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers ?? {}) }, signal: ctl.signal });
      const text = await r.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: r.status, ok: r.ok, json };
    } catch (e) {
      throw new HttpError(502, 'unreachable', e?.name === 'AbortError' ? 'It didn\'t answer in time.' : 'Couldn\'t reach it.');
    } finally {
      clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------ soil sensors

  async function sensors(person) {
    if (!ha || !ha.status().connected) return { sensors: [] };
    if (!ha.canUse(person)) throw new HttpError(403, 'ha-access', 'An admin hasn\'t given you Home Assistant on this server.');
    const all = (await ha.states()) ?? [];
    const out = [];
    for (const e of all) {
      const a = e?.attributes ?? {};
      if (typeof e?.entity_id !== 'string' || !e.entity_id.startsWith('sensor.')) continue;
      if (a.device_class !== 'moisture' || String(a.unit_of_measurement ?? '').trim() !== '%') continue;
      const v = Number(e.state);
      out.push({ entity: e.entity_id, name: String(a.friendly_name ?? e.entity_id).slice(0, 120), value: Number.isFinite(v) ? v : null });
    }
    out.sort((x, y) => x.name.localeCompare(y.name));
    return { sensors: out };
  }

  // ------------------------------------------------------------ identify through Pl@ntNet

  const images = (body) => {
    const list = Array.isArray(body?.images) ? body.images : [];
    if (!list.length) throw new HttpError(400, 'images', 'Send at least one photo.');
    if (list.length > MAX_IMAGES) throw new HttpError(400, 'images', `Send at most ${MAX_IMAGES} photos.`);
    return list.map((b64) => {
      const bytes = Buffer.from(String(b64 ?? ''), 'base64');
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new HttpError(400, 'images', 'One of the photos is empty or too big.');
      if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new HttpError(400, 'images', 'Photos have to be JPEGs.');
      return bytes;
    });
  };

  async function identify(body) {
    const key = secret(cfg().plantnet, 'plantnet-key');
    if (!key) throw new HttpError(404, 'not-set-up', 'Plant identification isn\'t set up on this server.');
    const pics = images(body);
    const organs = Array.isArray(body?.organs) ? body.organs.map((o) => String(o)) : [];
    const form = new FormData();
    pics.forEach((bytes, i) => {
      form.append('images', new Blob([bytes], { type: 'image/jpeg' }), `photo${i + 1}.jpg`);
      form.append('organs', ORGANS.has(organs[i]) ? organs[i] : 'auto');
    });
    const r = await fetchIt(`${PLANTNET}?api-key=${encodeURIComponent(key)}&lang=en&nb-results=10`, { method: 'POST', body: form });
    if (r.status === 404) return { results: [] }; // Pl@ntNet's "species not found"
    if (r.status === 401 || r.status === 403) throw new HttpError(502, 'plantnet-key', 'Pl@ntNet didn\'t accept the server\'s key.');
    if (r.status === 429) throw new HttpError(503, 'plantnet-limit', 'The server has used up today\'s Pl@ntNet identifications.');
    if (!r.ok) throw new HttpError(502, 'plantnet', `Pl@ntNet answered ${r.status}.`);
    const results = (Array.isArray(r.json?.results) ? r.json.results : []).map((x) => ({
      scientific: String(x?.species?.scientificNameWithoutAuthor ?? ''),
      common: String((x?.species?.commonNames ?? [])[0] ?? ''),
      family: String(x?.species?.family?.scientificNameWithoutAuthor ?? ''),
      score: Number(x?.score) || 0,
    })).filter((x) => x.scientific);
    return { results };
  }

  // ------------------------------------------------------------ the household's AI (Ollama)

  async function ai(body) {
    const c = cfg().ai;
    if (!c?.url || !c?.model) throw new HttpError(404, 'not-set-up', 'There\'s no AI set up on this server.');
    const prompt = String(body?.prompt ?? '').trim();
    if (!prompt) throw new HttpError(400, 'prompt', 'Ask something.');
    if (prompt.length > 8000) throw new HttpError(400, 'prompt', 'That question is too long.');
    const req = { model: c.model, prompt, stream: false };
    if (body?.image) req.images = [images({ images: [body.image] })[0].toString('base64')];
    const headers = { 'Content-Type': 'application/json' };
    const key = secret(c.key, 'plants-ai-key');
    if (key) headers.Authorization = `Bearer ${key}`;
    const r = await fetchIt(`${c.url}/api/generate`, { method: 'POST', headers, body: JSON.stringify(req) }, AI_TIMEOUT);
    if (!r.ok) throw new HttpError(502, 'ai', `The AI answered ${r.status}${r.json?.error ? `: ${String(r.json.error).slice(0, 200)}` : ''}.`);
    const text = String(r.json?.response ?? '').trim();
    if (!text) throw new HttpError(502, 'ai', 'The AI didn\'t answer.');
    return { text };
  }

  // ------------------------------------------------------------ admins

  function status() {
    const c = cfg();
    return {
      identify: { set: !!c.plantnet },
      ai: c.ai ? { set: true, url: c.ai.url, model: c.ai.model, key: !!c.ai.key } : { set: false },
      sensors: { haConnected: !!(ha && ha.status().connected) },
    };
  }

  /** { plantnetKey } sets or replaces the key; an empty key takes it off. */
  function setIdentify(body) {
    const c = { ...cfg() };
    const k = String(body?.plantnetKey ?? '').trim();
    if (k && !/^[A-Za-z0-9_-]{10,100}$/.test(k)) throw new HttpError(400, 'plantnet-key', 'That doesn\'t look like a Pl@ntNet API key (my.plantnet.org › Settings).');
    if (k) c.plantnet = sealIt(k, 'plantnet-key');
    else delete c.plantnet;
    save(c);
    log('plants: identify', { set: !!k });
    return status();
  }

  /** { url, model, key? } checks the AI answers and has that model, then keeps it; an empty url takes it off. */
  async function setAi(body) {
    const c = { ...cfg() };
    if (!String(body?.url ?? '').trim()) {
      delete c.ai;
      save(c);
      return status();
    }
    const url = cleanUrl(body.url);
    const model = String(body?.model ?? '').trim();
    if (!/^[\w.:/-]{1,100}$/.test(model)) throw new HttpError(400, 'model', 'Type the model\'s name, like llava or gemma3.');
    const keyIn = String(body?.key ?? '').trim();
    const key = keyIn || (c.ai?.url === url ? secret(c.ai?.key, 'plants-ai-key') : null);
    const headers = key ? { Authorization: `Bearer ${key}` } : {};
    const r = await fetchIt(`${url}/api/tags`, { method: 'GET', headers });
    if (!r.ok) throw new HttpError(400, 'ai', `That address answered ${r.status}. It needs to be an Ollama server (or one that works like it).`);
    const names = (r.json?.models ?? []).map((m) => String(m?.name ?? ''));
    if (!names.some((n) => n === model || n === `${model}:latest` || n.split(':')[0] === model)) {
      throw new HttpError(400, 'model', `That AI doesn't have ${model}. It has: ${names.slice(0, 12).join(', ') || 'no models'}.`);
    }
    c.ai = { url, model, ...(key ? { key: sealIt(key, 'plants-ai-key') } : {}) };
    save(c);
    log('plants: ai', { url, model });
    return status();
  }

  return { sensors, identify, ai, status, setIdentify, setAi };
}
