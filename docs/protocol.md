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
  "device": { "name": "Jess's phone", "pub": "<SPKI, base64url>", "app": "talk", "version": "0.1.0", "group": "<Android ID>",
              "install": "<this install's own id>" } }
-> { serverId, deviceId, deviceName, person: { id, name, admin }, house, addresses: { home, away }, box: "<server key>",
     restore: [ <where this app can take its things back from, see below> ] }
```

A code made for a person (on the web page, "Add a device" for Declan) joins that person; otherwise the phone gives a name.
`POST /api/v1/join/preview { code }` says which (`{ house, person: { name } | null, addresses }`) without using the
code up, so the join screen can show the name filled in and locked.

`group` (0.6) is the phone's Android ID, which is the same for every app signed with the Plenty key on that phone
(and different for every other signer). The server keeps only sha256(server id + it), and uses it to show each
phone once, with its apps; a new app on a phone that's already joined takes that phone's name.

**Join once**: the first app to join asks `POST /api/v1/join-codes { apps: [...] }` for a 5-minute code for each
other Plenty app on the phone, and hands each over to that app (signature-protected; only apps signed with the same
key can ask or answer). Each app joins with its own key, as the same person.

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
| `GET /api/v1/hello?app=&version=&group=&install=` | Who I am (`you.prefix`), the household's people (for sharing), addresses, current `rev`, what I can take back (`restore`) |
| `GET /api/v1/sync?c=contacts,calls&since=<rev>&limit=500` | Changes after `since` that this person can see. `{ changes, until, more }`. Keep asking with `since=until` while `more`. |
| `POST /api/v1/sync` `{ changes: [...] }` | Send changes (max 1000). Each result is `{ok, rev}`, `{conflict, current}` or `{error}` |
| `PUT /api/v1/files` (raw bytes, `Content-Type`) | Store a picture or attachment, `{ hash }` (sha256, base64url) |
| `GET /api/v1/files/<hash>` | Get it back |
| `POST /api/v1/move` `{ moves }` | Take things over from an old install or phone (0.11, see the end) |
| `POST /api/v1/leave` `{ all }` | This app leaves the server; with `all: true`, every Plenty app on this phone |
| `POST /api/v1/join-codes` `{ apps }` | Join-once codes for the other Plenty apps on this phone |
| `GET /api/v1/history/notes/<id>` | Old versions of a note (kept 30 days), newest first |
| `PUT /api/v1/backups?app=&name=` (raw bytes) | Keep one of this phone's backup files on the server (last 10 per app) |
| `GET /api/v1/backups`, `GET /api/v1/backups/<id>` | This phone's backup files, and one of them |
| `GET /api/v1/maps` | Map regions on the server, and whether phones should get maps here first |
| `GET /api/v1/maps/<name>.mwm` | Download a region |
| `PUT /api/v1/maps/<name>.mwm?version=` | Upload a region, streamed. Sign the `X-Content-SHA256` header (the file's sha256, base64url) in place of the body hash |
| `POST /api/v1/links/refresh` `{ calendar }` | Fetch a calendar link again now |

`hello` also says which Plenty apps on this phone are joined (`you.apps`) and its name (`you.deviceName`), and whether Home Assistant is connected (and which to-do lists), so Plenty To Do can show the
Home Assistant badge and leave Home Assistant to the server.

### A change

```
{ "c": "notes", "id": "<app's own id>", "base": <rev it was based on, 0 or missing if new>,
  "share": "private" | "household" | "household:view" | "people:<id>=edit,<id>=view"
           | "household:view;<id>=edit"  (everyone, with exceptions),
  "deleted": false, "data": { ... } }
```

- `base` must match the server's current `rev` for that record, or the answer is a **conflict** with the server's copy.
  The app then merges (or keeps both, for notes) and sends again with the new `base`.
- **0.6: the last change wins.** Send `{ lastWins: true, changes }` and a change based on an old `rev` replaces the
  server's copy anyway (`{ ok, rev, replaced: true }`); what it replaced is kept in the record's versions
  (`GET /api/v1/history/<collection>/<id>`). View-only records still can't be changed.
- Only the owner (the person whose phone first sent it) can change `share` or delete.
- `owner: "household"`: the household's things (made on the web page, or sent by an admin with `"owner": "household"`).
  Every admin owns them (change, delete, re-share); others get what the share says, and with "can change" they can
  delete them too. They stay when an admin is taken off. Home Assistant's things are owned by `"ha"`, shared with
  whoever an admin has given Home Assistant.
- **0.9: each person their own rights.** `people:<id>=edit,<id>=view`: Sarah can edit (add, change, delete what's in
  it), Dad can only see it. `household:view;<id>=edit`: everyone can see it, Sarah can edit too. The 0.8 forms still
  work: `people:<id>,<id>` (everyone listed can edit), ending `:view` (everyone listed can only see); the server keeps
  them in the new form.
- **0.9: things inside things.** An event in a calendar (`calendar`), a to-do on a list (`listId`), a note in a shared
  folder (`folder`, a `notes` record `{ kind: "folder", name }`), a place on a list (`listId`) and a contact in a group
  (`group`, a `contacts` record `{ kind: "group", name }`) are shared the way their parent is, whatever the phone
  says, and follow it when it's re-shared. Something added to another person's calendar or list by someone who can
  edit it belongs to that calendar's owner; someone who can only view it gets `view-only`.
- When someone can't see a record any more (its share changed), their next sync gets it as
  `{ deleted: true, data: null, gone: "unshared" }`, so their phones drop it.

The words for a share are the same everywhere: "Only Declan" (the owner; "Only admins" for the household's),
"Everyone in the household (view only)", "Everyone in the household (can edit)", or the people's names with what they
can do: "Sarah (can edit), Dad (view only)".

### Calendar links (0.9)

A calendar's owner can make a view-only link anyone can subscribe to in any calendar app:

- `GET /api/v1/feeds/calendars/<id>`: the link, if it has one (`{ token: null }` if not).
- `POST /api/v1/feeds/calendars/<id>` `{ renew?: true }`: makes it (or a new one; the old one stops working). Answers
  `{ token, url, webcal, outside }`. `url` uses the server's away-from-home address when it has one (`outside: true`).
- `DELETE /api/v1/feeds/calendars/<id>`: turns it off.
- `GET /api/v1/feed/<token>.ics`: the calendar as iCalendar, no sign-in (the token is the key).

## What's in a record

| Collection | `data` |
|---|---|
| `contacts` | `{ name: {given, family, middle, prefix, suffix, display}, phones: [{type, number}], emails: [{type, address}], addresses: [{type, street, city, region, postcode, country}], org, birthday, notes, groups: [], photo: <file hash>, starred }` |
| `calls` | `{ number, name, type: incoming\|outgoing\|missed\|rejected\|blocked, start: <ms>, duration: <s>, sim }` |
| `messages` | `{ thread, addresses: [], type: in\|out, body, date: <ms>, read, sim, parts: [{type, file: <hash>, name}] }` |
| `calendars` | `{ name, color, kind: own\|household\|link\|ha\|holidays\|birthdays, url (links), refresh }` (each phone can show its own colour) |
| `events` | `{ calendar, title, start: <ms>, end: <ms>, allDay, tz, location, notes, rrule, reminders: [<minutes before>] }` |
| `notes` | `{ path: "Folder/Sub/Title.md", text, tags: [], pinned, locked, files: [<hash>] }` (locked notes: `text` is sealed on the phone) |
| `todo` | `{ list, title, done, due: <ms>, notes, order, ha: <Home Assistant item uid> }`, or a list itself: `{ kind: "list", name, list, color }` |
| `contacts` (family) | the household's: `{ name, phones: [], emails: [], notes, family: true }` |
| `places` | `{ list, name, lat, lon, note, color }` |
| `tracks` | `{ name, file: <hash of .gpx>, length, start }` |
| `settings` | `{ app, values: {...} }` |
| `alarms` | an alarm `{ kind: "alarm", hour, minute, days: [1-7, Monday first], label, on, sound, vibrate, snooze }`, a saved timer `{ kind: "timer", label, seconds }` or a world clock `{ kind: "city", zone, name, order }` |
| `recordings` | `{ name, file: <hash of the audio>, ext, seconds, made: <ms>, size, starred, note }` |
| `wallet` | a card, pass or ID card: `{ kind: "card"\|"pass"\|"id", name, number, format: <ZXing barcode format, or "NONE">, shown, colour: "#RRGGBB", group, note, balance, unit, from: <ms>, expiry: <ms>, starred, archived, front: <hash of a photo>, back: <hash of a photo>, pass: <hash of the .pkpass>, when: <ms, for passes>, where, made: <ms> }`. An ID card is always private: the server ignores any other share for it. |
| `recipes` | a recipe (Plenty Recipes): `{ name, description, ingredients: [<line as written; "## " starts a heading>], steps: [<text>], notes, prepMinutes, cookMinutes, totalMinutes, serves, yield, effort: "easy"\|"medium"\|"project", tags: [], books: [], sourceUrl, sourceName, photoFile: <hash of the photo>, created: <ms>, modified: <ms> }` |
| `mealplan` | a meal on the plan: `{ day: "yyyy-MM-dd", slot: "breakfast"\|"lunch"\|"dinner"\|"other", text, recipe: <the recipe's record id>, serves, name: <a label for the web page> }`. Shared with the household when the phone's Family meal plan is on. |
| `warranties` | a warranty (Plenty Warranty): `{ kind: "warranty", name, brand, model, serials: [], category, tags: [], vendor: <where it was bought>, type, purchaseDate: "yyyy-MM-dd", price, currency, lifetime, years, months, days, expiresOn: <an end date typed in, wins over the length>, expires: <the end worked out, "yyyy-MM-dd", "lifetime" or "">, url, notes, archived, remind: [<days before>] or absent for the usual, cover: <a file's id>, files: [{ id, name, kind: "receipt"\|"photo"\|"manual"\|"other", mime, size, hash }], claims: [{ id, date, status: "Submitted"\|"In Progress"\|"Approved"\|"Denied"\|"Resolved"\|"Cancelled", number, description, resolution, resolvedDate, files: [...] }], created, updated }`. Also in this collection: `household.warranty-defaults` (owned by the household, `household:view`: `{ kind: "defaults", remind, hour, soonDays, expired, claimDays, newPlace }`, the reminder settings an admin sets for everyone, from the web page or the app) and each person's own `<device>.reminders` (`{ kind: "prefs", ... }`, private). |
| `photoshares` | photos sent to family (Plenty Gallery): `{ kind: "photos", name, files: [{ id, name, mime, size, hash, taken }], to: [<person ids>], got: [<person ids who have them>], sent: <ms> }`, shared with those people "can edit" (so each can tick themselves off in `got`) or the household. The sender's phone deletes it once everyone in `to` is in `got`, or after 30 days, and the files go with it. Plenty Gallery never backs photos up to the server. |
| `planthomes` | a home in Plenty Plants: `{ name, place, lat, lon, climate, spots: [{ id, name, light, outdoors, lux, luxAt }], created }` (0.16) |
| `plants` | a plant (Plenty Plants): `{ name, scientific, family, homeId, spotId, status, careKey, every: {}, last: {}, snoozed: {}, toxicity, lightNeed, potCm, notes, photos: [hash], log: [{ id, kind, at, by, text, photo }], parentId, sensor, dryBelow, created, changed }`. `homeId` and `parentId` are record ids (0.16) |

## Done by the server

- **Home Assistant**: every minute. To-dos on Home Assistant lists (`haList` is the list's entity, `ha` the item's uid)
  are sent to Home Assistant first, then Home Assistant is read back. Records it writes have `by: "ha"`.
- **Calendar links**: a `calendars` record with `kind: "link"` and `url` is fetched on its `refresh`
  (`hourly`, `daily`, `weekly`); its events are written as `events` with `readOnly: true`, shared view-only.
- **Backups**: every night after 3 am, kept 1/3/6/12 months or until deleted.

## Errors

Every error is `{ error: <code>, message: <plain words to show the person> }` with an HTTP status.


## Leaving, removing people, and the recycle bin (0.9.1)

- `POST /api/v1/leave` (signed): no body, just this app; `{ "all": true }`, every app on this phone;
  `{ "everywhere": true, "deleteData": false|true }`, the person leaves the server altogether (every phone of theirs).
  Their data is kept, or deleted 30 days later (`deleteAt` in the answer). The only admin can't leave altogether.
- `DELETE /api/v1/web/people/<id>?data=keep|delete` (admin): the same, done by an admin. `?now=1` deletes someone
  already in the recycle bin for good, straight away.
- `POST /api/v1/web/people/<id>/keep|delete-later|back` (admin): keep their data after all, have it deleted in 30
  days, or bring them back onto the server (their data kept). A QR code made for someone in the bin brings them back too.
- The overview and users lists carry `removed`: the recycle bin, each with `gone` (when), `deleteAt` (or null) and
  `records` (how many things they own). The server deletes anyone whose `deleteAt` has passed, once a minute.
- An app joining again on a phone it was on before (same phone group, person and app) gets its old device record
  back, with the new key, so what it already put on the server is still its own and nothing is copied. The old key
  stays shut out. From 0.11 only the **same install** does (see below).
- Device lists asked for from a phone mark that phone's entry `here: true`, so it isn't offered for removing.

## Reinstalls, the new app ID and new phones: your things come back (0.11)

Each app names the records it sends `<device id, first 12 characters>.<the phone's own id>`. The phone's own ids are
its database's, so a reinstalled app numbers its things from 1 again. Before 0.11 a reinstall on the same phone was
given the old install's device back, thought the old install's things were its own and already on the phone, skipped
them, and wrote its new things over them.

- **`install`**: each app makes a random id once (16–64 characters of `A–Z a–z 0–9 _ -`) and keeps it until it's
  uninstalled. It's sent when joining (`device.install`) and with `hello` (`?install=`).
- **The same install** joining again (it left, or was removed) gets its old device back, as before.
- **A new install** (reinstalled, or the new app ID, on the same phone: the same `group`, person and app) gets a device
  of its own, and the old installs of that app on that phone are **replaced**: taken off the server (their requests get
  401 `replaced`), left out of the phone lists, and never "your other phone". A reinstall that joined on 0.10 (two
  devices for one app on one phone) is sorted out the same way the first time the 0.11 app says `hello` with its install.
- **`restore`** (in the join answer and in `hello`): where this app can take its things back from: the person's devices
  for the same app that are off the server (replaced, left or removed) and still own things there.
  `[{ prefix: "dev_abcdefgh.", name, removed, replaced, samePhone, records }]`.
- **`you.prefix`** (in `hello`): the start of this device's own record ids.

### Taking things over

The app pulls from `since=0`, and for each record it owns whose id starts with a `restore` prefix (or with its own
prefix, but isn't on the phone and wasn't sent from it: a reinstall that joined on 0.10 was given its old device),
it makes the thing again on the phone, then moves the record onto its own name:

```
POST /api/v1/move  { moves: [{ c, from, to }] }        (max 1000)
-> { results: [{ c, from, to, ok, rev, merged } | { c, from, to, error }], rev }
```

- `from`: a record this person owns, from a `restore` prefix or this device's own. `to`: an id starting with this
  device's prefix. Errors: `bad`, `not-yours` (someone else's, or a phone of yours that's still on the server: a
  phone of its own), `gone`, `taken` (`to` is someone else's).
- The record keeps its data, owner, sharing, history (notes' old versions) and calendar link. What's inside it comes
  with it: a calendar's events, a list's to-dos and places, a folder's notes, a group's contacts, and the meals on the
  meal plan that use a recipe now name `to`. Move parents before what's in them.
- If `to` is already there (the app made the same thing again before restoring, like the default "Local calendar"),
  the two are **merged**: `from` goes (its copy is kept in `to`'s versions), and what was inside it moves to `to`.
- Every phone that could see `from` is told it's deleted, and gets `to` as a new record.

## Nothing goes for good straight away (0.11.1)

The server keeps a copy, for 30 days, of anything that's **deleted** (from any app, the web page or Home Assistant)
and of anything **written over by another phone or person** (a reinstall sending its own over the old install's,
a change that won over someone else's). Notes keep every change, as before. Ordinary changes a phone makes to its
own things aren't copied, and calendar link events aren't kept (they're fetched again from the link). Files a
deleted thing used (photos, recordings) wait 30 days too. The copies are in Recently deleted on the web page and in
the Plenty Connect app (Run the server), with Put back. A person deleted from the recycle bin goes with their copies.

## All-day events (0.12)

An all-day event's `start` and `end` are midnight UTC of its first and last day (the last day included), as Plenty
Calendar 0.10 and later send them. Phones before that sent their own midnight (first day) and noon (last day); the
server reads a day that isn't midnight UTC in the event's `tz` (the server's own time zone if it has none), so the
.ics, calendar feeds and Home Assistant show both on the right days.

## Too big (0.12)

A request bigger than its limit is answered `413 { error: "too-big" }` (with `Connection: close`), not a dropped
connection: a phone can tell "too big for this server" from "can't reach the server".

## Big files (0.12)

A phone sends a file up to 8 MiB with `PUT /api/v1/files` as before. Bigger files (a long recording, up to 4 GiB) go
in pieces of 4 MiB, each a request of its own, so a dropped connection costs at most one piece:

1. `POST /api/v1/uploads { size, sha, type }`, where `sha` is the file's SHA-256 in base64url. The answer is
   `{ id, offset, size, piece }`, or `{ done: true, hash }` when the server already has that file. Asking again for
   the same file from the same phone gives back the same upload and how far it got.
2. `PUT /api/v1/uploads/<id>?offset=<n>` with the raw bytes of the piece that starts at `n`. Every piece but the last
   is exactly `piece` bytes. A piece at the wrong place is answered `409 { error: "offset", offset }`: carry on from
   that offset. After the last piece the server checks the SHA-256 and answers `{ done: true, hash }`, or
   `400 { error: "checksum" }` (start again).
3. Use `hash` in the record like any other file.

The room an upload takes counts against the person's space from the start. Uploads nobody finishes are dropped after
7 days.

Getting a file: `GET /api/v1/files/<hash>` gives it whole up to 48 MiB (bigger ones are `413 too-big`).
`GET /api/v1/files/<hash>/info` gives `{ hash, size, type, piece }`; then `GET /api/v1/files/<hash>?offset=&length=`
gives a part of up to 8 MiB at a time. Plenty Apps' shared code (`ConnectClient.uploadFile` and `downloadFile`) does
all of this.
