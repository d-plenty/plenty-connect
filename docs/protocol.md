# Plenty Connect protocol, v1

What the Plenty apps and Plenty Connect say to each other. The Kotlin side lives in `plenty-apps`
(`connect/`); this file and that code must agree.

## Finding the server: at home and away

A server has up to two addresses, set on its web page (Settings) or learnt the first time the page is opened:

- **At home**: `http://` is allowed only here (a private IP like `192.168.1.20:8787`, a `.local` name, or Tailscale `100.x`).
- **Away from home**: always `https://` (a domain behind Cloudflare Tunnel, a reverse proxy, or Tailscale Funnel).

A phone tries the home address first with a short timeout (about 2 seconds), then the away address, and
remembers which one worked so the next sync starts there. Same rules and wording as Restock.

## Joining (QR code)

The web page makes a join code (15 minutes, one use) and shows it as a QR code holding:

```
plentyconnect://join?s=<server id>&c=<code>&k=<server key fingerprint>&h=<home address>&a=<away address>
```

The phone makes its own P-256 key pair (Android Keystore; the private key never leaves the phone) and sends:

```
POST /api/v1/join
{ "code": "...", "name": "Jess",            // a new person, or "person": "<id>" for an existing one
  "device": { "name": "Jess's phone", "pub": "<SPKI, base64url>", "app": "talk", "version": "0.1.0" } }
-> { serverId, deviceId, person: { id, name, admin }, house, addresses: { home, away }, box: "<server key>" }
```

A code made for a person (on the web page, "Add a phone for Declan") joins that person; otherwise the phone gives a name.

Before joining, the phone fetches `GET /api/v1/box` (`{ serverId, key, fingerprint }`), checks that
base64url(sha256(key)) is the `k` from the QR code, and sends the join request over the encrypted link (below).

## The encrypted link

At home the server is often plain `http://`, so every request from a phone that knows the server's key is
encrypted as well as signed. The server keeps a long-term P-256 key (in `keys.json`); its fingerprint is in every QR
code, so a phone can't be fooled by something pretending to be the server.

For each request the phone makes a new P-256 key and works out a shared secret with the server's key (ECDH). Then
HKDF-SHA256 (salt: phone key SPKI ‖ server key SPKI) makes two AES-256-GCM keys, `info` = `plenty-connect-box-v1 request`
and `plenty-connect-box-v1 answer`.

```
X-Plenty-Box: v1 <phone's new key, SPKI, base64url>      (request header)
body: iv (12) | tag (16) | ciphertext                    (empty bodies stay empty)
X-Plenty-Box: v1                                         (answer header; every answer, errors too, is encrypted)
```

The signature covers the plain body. Only the path and timing can be seen on the network. Big map files
(`PUT /api/v1/maps/...`) are sent without it and are checked by their sha256 instead.

## Signing

Every phone request after joining carries:

```
Authorization: PlentyConnect1 d=<device id>, t=<unix ms>, n=<16–48 char nonce>, s=<signature>
```

`s` is ECDSA P-256 / SHA-256 (DER, base64url) over:

```
plenty-connect-v1\n<METHOD>\n<path with query>\n<t>\n<n>\n<base64url(sha256(body))>
```

Refused (401): clock more than 10 minutes out (`clock`), nonce reused (`replay`), phone removed (`removed`), bad signature (`auth`).

## Calls

| Call | What |
|---|---|
| `GET /api/v1/hello?app=&version=` | Who I am, the household's people (for sharing), addresses, current `rev` |
| `GET /api/v1/sync?c=contacts,calls&since=<rev>&limit=500` | Changes after `since` that this person can see. `{ changes, until, more }`. Keep asking with `since=until` while `more`. |
| `POST /api/v1/sync` `{ changes: [...] }` | Send changes (max 1000). Each result is `{ok, rev}`, `{conflict, current}` or `{error}` |
| `PUT /api/v1/files` (raw bytes, `Content-Type`) | Store a picture or attachment, `{ hash }` (sha256, base64url) |
| `GET /api/v1/files/<hash>` | Get it back |
| `POST /api/v1/leave` | This phone leaves the server |
| `GET /api/v1/history/notes/<id>` | Old versions of a note (kept 30 days), newest first |
| `PUT /api/v1/backups?app=&name=` (raw bytes) | Keep one of this phone's backup files on the server (last 10 per app) |
| `GET /api/v1/backups`, `GET /api/v1/backups/<id>` | This phone's backup files, and one of them |
| `GET /api/v1/maps` | Map regions on the server, and whether phones should get maps here first |
| `GET /api/v1/maps/<name>.mwm` | Download a region |
| `PUT /api/v1/maps/<name>.mwm?version=` | Upload a region, streamed. Sign the `X-Content-SHA256` header (the file's sha256, base64url) in place of the body hash |
| `POST /api/v1/links/refresh` `{ calendar }` | Fetch a calendar link again now |

`hello` also says whether Home Assistant is connected (and which to-do lists), so Plenty To Do can show the
Home Assistant badge and leave Home Assistant to the server.

### A change

```
{ "c": "notes", "id": "<app's own id>", "base": <rev it was based on, 0 or missing if new>,
  "share": "private" | "household" | "people:<id>,<id>"  (optionally ending ":view"),
  "deleted": false, "data": { ... } }
```

- `base` must match the server's current `rev` for that record, or the answer is a **conflict** with the server's copy.
  The app then merges (or keeps both, for notes) and sends again with the new `base`.
- Only the owner (the person whose phone first sent it) can change `share` or delete.
- `:view` means others can see it but not change it (`view-only`).

## What's in a record

| Collection | `data` |
|---|---|
| `contacts` | `{ name: {given, family, middle, prefix, suffix, display}, phones: [{type, number}], emails: [{type, address}], addresses: [{type, street, city, region, postcode, country}], org, birthday, notes, groups: [], photo: <file hash>, starred }` |
| `calls` | `{ number, name, type: incoming\|outgoing\|missed\|rejected\|blocked, start: <ms>, duration: <s>, sim }` |
| `messages` | `{ thread, addresses: [], type: in\|out, body, date: <ms>, read, sim, parts: [{type, file: <hash>, name}] }` |
| `calendars` | `{ name, color, kind: own\|link\|holidays\|birthdays, url (links), refresh }` |
| `events` | `{ calendar, title, start: <ms>, end: <ms>, allDay, tz, location, notes, rrule, reminders: [<minutes before>] }` |
| `notes` | `{ path: "Folder/Sub/Title.md", text, tags: [], pinned, locked, files: [<hash>] }` (locked notes: `text` is sealed on the phone) |
| `todo` | `{ list, title, done, due: <ms>, notes, order, ha: <Home Assistant item uid> }` |
| `places` | `{ list, name, lat, lon, note, color }` |
| `tracks` | `{ name, file: <hash of .gpx>, length, start }` |
| `settings` | `{ app, values: {...} }` |

## Done by the server

- **Home Assistant**: every minute. To-dos on Home Assistant lists (`haList` is the list's entity, `ha` the item's uid)
  are sent to Home Assistant first, then Home Assistant is read back. Records it writes have `by: "ha"`.
- **Calendar links**: a `calendars` record with `kind: "link"` and `url` is fetched on its `refresh`
  (`hourly`, `daily`, `weekly`); its events are written as `events` with `readOnly: true`, shared view-only.
- **Backups**: every night after 3 am, kept 1/3/6/12 months or until deleted.

## Errors

Every error is `{ error: <code>, message: <plain words to show the person> }` with an HTTP status.
