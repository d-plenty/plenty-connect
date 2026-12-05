# The Plenty Connect API

Every route, who may use it, and what it does. The wire format, signing and the encrypted link are in
[protocol.md](protocol.md). All answers are JSON unless they are a file; errors are `{ "error": code, "message": text }`.

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/api/v1/health` | Anyone | Is the server running, and its version. |
| GET | `/api/v1/box` | Anyone | The server's key for the encrypted link, and its fingerprint. |
| GET | `/api/v1/about` | Anyone | Name, version, server id, whether it is set up. |
| POST | `/api/v1/setup` | Anyone | First set-up: needs the setup code from the log. |
| POST | `/api/v1/web/login` | Anyone | An admin signs in with their name and passphrase (slowed down after wrong tries). With two-step sign-in asking, the answer is `{ twoStep: { id, poll, number, phones, expires } }` instead of a session. |
| POST | `/api/v1/web/login/wait` | Anyone with the poll key | `{ id, poll }`: waiting, the session once the Plenty Connect app said yes, 403 if it said no, 410 when it ran out. |
| POST | `/api/v1/web/login/cancel` | Anyone with the poll key | Stops waiting. |
| GET | `/api/v1/two-step` | A Plenty Connect app (signed) | Its person's sign-ins waiting for a yes: `{ id, choices: [3 numbers], browser, home, address, asked, expires }`. |
| POST | `/api/v1/two-step/<id>` | A Plenty Connect app (signed) | `{ number }` (the right one signs the page in; another blocks it) or `{ no: true }`. |
| POST | `/api/v1/recover` | Anyone with the recovery code | `{ recoveryCode, name, passphrase, twoStepOff }`: after `touch /data/reset-passphrase`, sets a new passphrase and makes that person an admin. |
| PUT | `/api/v1/web/two-step` | Admins | `{ on, away, home }`: two-step sign-in for this page. Turning it on needs a Plenty Connect app of your own. |
| POST | `/api/v1/web/qr` | Anyone at home (or anywhere, if an admin turned that on) | A sign-in QR code for this page, and the poll key only this page holds. |
| POST | `/api/v1/web/qr/([A-Za-z0-9_-]{12})` | Anyone with the poll key | Waiting, or the session once an admin's phone said yes. |
| POST | `/api/v1/qr/peek` | An admin's phone (signed) | What's asking to sign in (browser, at home or not, address), shown before saying yes. |
| POST | `/api/v1/qr/approve` | An admin's phone (signed) | Say yes to a sign-in QR code it scanned. |
| PUT | `/api/v1/web/signin-away` | The web page (signed in) | Allow signing in with a phone from away from home (`{ on }`). |
| POST | `/api/v1/join` | Anyone | Join with a code from a QR code. |
| POST | `/api/v1/join/preview` | Anyone | Before joining: the household and who the code is for (the name is filled in and locked), without using the code. |
| GET | `/api/v1/hello` | A joined phone (signed) | Who am I, the household, addresses, settings, and what this app can take back from an old install or phone. |
| GET | `/api/v1/sync` | A joined phone (signed) | GET: changes since a revision. POST: send changes. |
| POST | `/api/v1/sync` | A joined phone (signed) | GET: changes since a revision. POST: send changes. |
| PUT | `/api/v1/files` | A joined phone (signed, raw bytes) | Upload a picture or attachment (stored encrypted, by sha256). |
| GET | `/api/v1/files/([A-Za-z0-9_-]{43})` | A joined phone (signed): whoever sent it, or someone who can see a record that uses it | Download a picture or attachment by its sha256. Up to 48 MiB whole; any size with `?offset=&length=` (up to 8 MiB a part, 0.12). |
| GET | `/api/v1/files/([A-Za-z0-9_-]{43})/info` | The same | `{ hash, size, type, piece }`, before getting a big file in parts (0.12). |
| POST | `/api/v1/uploads` | A joined phone (signed) | Start sending a big file `{ size, sha, type }` -> `{ id, offset, size, piece }`, or `{ done, hash }` if the server has it already (0.12). |
| GET | `/api/v1/uploads/(up_[A-Za-z0-9_-]{16})` | The phone that started it | How far it got `{ id, offset, size, piece }` (0.12). |
| PUT | `/api/v1/uploads/(up_[A-Za-z0-9_-]{16})` | The phone that started it (signed, raw bytes) | One piece `?offset=` -> `{ offset, done }`, and `hash` when the last piece is in (0.12). |
| GET | `/api/v1/web/deleted` | Admin (web or phone) | Recently deleted: everything deleted in the last 30 days that has a kept copy, newest first (0.11.1). |
| POST | `/api/v1/web/deleted/restore` | Admin (web or phone) | Put back `{ c, id }`: as its owner, shared as it was; its calendar, list or folder comes back first if that went too, and what was deleted with a calendar, list or folder comes back in it. |
| GET | `/api/v1/music/finds` | A joined phone (signed) | This person's song finds `{ finds: [{ title, artist, album, year, isrc, at, by, cover }] }`, newest first (0.12). |
| POST | `/api/v1/music/finds/remove` | A joined phone (signed) | Remove this person's finds `{ finds: [{ at, title }] }` (0.12). |
| POST | `/api/v1/move` | A joined phone (signed) | Take your things back from an old install or phone: moves a record onto this app's own name (0.11, see protocol.md). |
| POST | `/api/v1/join-codes` | A joined phone (signed) | Join once: a code for each other Plenty app on the phone, joining as the same person. |
| POST | `/api/v1/leave` | A joined phone (signed) | This app leaves the server; with all: true, every Plenty app on this phone. |
| POST | `/api/v1/web/logout` | The web page (signed in) | Web page: logout |
| GET | `/api/v1/web/overview` | The web page (signed in) | Web page: overview |
| POST | `/api/v1/web/invite` | The web page (signed in) | Web page: invite |
| PUT | `/api/v1/web/addresses` | The web page (signed in) | Web page: addresses |
| PATCH | `/api/v1/web/phones/(dev_[A-Za-z0-9_-]{12})` | The web page (signed in) | Rename or remove one app's join (the Users tab works on whole devices). |
| DELETE | `/api/v1/web/phones/(dev_[A-Za-z0-9_-]{12})` | The web page (signed in) | Rename or remove one app's join (the Users tab works on whole devices). |
| POST | `/api/v1/web/people` | The web page (signed in) | Add a person (they get Home Assistant if new people do). |
| GET | `/api/v1/web/users` | The web page (signed in) | Everyone, each of their devices once, and the Plenty apps on each (version, last sync), and whether they have Home Assistant. |
| PATCH | `/api/v1/web/devices/(dev_[A-Za-z0-9_-]{12})` | The web page (signed in) | Rename (PATCH) or remove (DELETE) a whole device: every Plenty app on it. |
| DELETE | `/api/v1/web/devices/(dev_[A-Za-z0-9_-]{12})` | The web page (signed in) | Rename (PATCH) or remove (DELETE) a whole device: every Plenty app on it. |
| POST | `/api/v1/web/items/([a-z]+)` | The web page (signed in) | Make one of the household's things: a calendar, note, to-do list or family contact, owned by the household. |
| GET | `/api/v1/web/items/([a-z]+)/([A-Za-z0-9_.:-]{1,128})` | The web page (signed in) | Read, change (and re-share) or delete one of the household's things. A calendar takes its events with it; a list its to-dos. |
| PATCH | `/api/v1/web/items/([a-z]+)/([A-Za-z0-9_.:-]{1,128})` | The web page (signed in) | Read, change (and re-share) or delete one of the household's things. A calendar takes its events with it; a list its to-dos. |
| DELETE | `/api/v1/web/items/([a-z]+)/([A-Za-z0-9_.:-]{1,128})` | The web page (signed in) | Read, change (and re-share) or delete one of the household's things. A calendar takes its events with it; a list its to-dos. |
| GET | `/api/v1/web/shares` | The web page (signed in) | The share choices, in the same words everywhere, and the people who can be picked. |
| PATCH | `/api/v1/web/people/(per_[A-Za-z0-9_-]{8})` | The web page (signed in) | Rename someone, make them an admin or not (never the last one), set their passphrase. |
| DELETE | `/api/v1/web/people/(per_[A-Za-z0-9_-]{8})` | The web page (signed in) | Take someone off the server, with their phones and everything they own (download it first if wanted). |
| POST | `/api/v1/web/passphrase` | The web page (signed in) | Change your own passphrase (needs the current one in a browser). |
| GET | `/api/v1/history/([a-z]+)/([A-Za-z0-9_.:-]{1,128})` | A joined phone (signed) | Old versions of a record it can see (notes, and anything a later change replaced). |
| PUT | `/api/v1/backups` | A joined phone (signed, raw bytes) | This phone's own backup files. |
| GET | `/api/v1/backups` | A joined phone (signed) | This phone's own backup files. |
| GET | `/api/v1/backups/(bak_[A-Za-z0-9_-]{12})` | A joined phone (signed) | This phone's own backup files. |
| GET | `/api/v1/maps` | A joined phone (signed) | Offline map regions kept on the server. |
| GET | `/api/v1/maps/([^/]+)` | A joined phone (signed, streamed down) | Offline map regions kept on the server. |
| PUT | `/api/v1/maps/([^/]+)` | A joined phone (streamed up, checked by sha256) | Offline map regions kept on the server. |
| POST | `/api/v1/ha/calendar` | A joined phone (signed) | Add, change or delete an event in a Home Assistant calendar that allows it (people with Home Assistant only). |
| POST | `/api/v1/links/refresh` | A joined phone (signed) | Fetch calendar links again now. |
| GET | `/api/v1/music/config` | A joined phone (signed) | Plenty Music: whether requests are set up (and need approval, allow whole artists), and the household's Music Assistant. |
| POST | `/api/v1/music/requests` | A joined phone (signed) | Plenty Music: request a song (its single, else its album), an album, or everything by an artist from Lidarr. |
| GET | `/api/v1/music/requests` | A joined phone (signed) | Plenty Music: this person's requests and where they're at. |
| POST | `/api/v1/music/links` | A joined phone (signed) | Plenty Music: "open in" links for a song found with Listen (Odesli, one key for the household, cached a week). |
| POST | `/api/v1/music/finds` | A joined phone (signed) | Plenty Music: save a song found with Listen to this person's finds. |
| GET | `/api/v1/plants/sensors` | A joined phone (signed) | Plenty Plants: the household's Home Assistant soil moisture sensors `{ sensors: [{ entity, name, value }] }` (device_class moisture, in %), for people allowed Home Assistant; an empty list without Home Assistant (0.16). |
| POST | `/api/v1/plants/identify` | A joined phone (signed) | Plenty Plants: `{ images: [base64 JPEG, up to 5], organs: [] }` → `{ results: [{ scientific, common, family, score }] }` through the household's Pl@ntNet key; 404 when none is set (0.16). |
| POST | `/api/v1/plants/ai` | A joined phone (signed) | Plenty Plants: `{ prompt, image? }` → `{ text }` from the household's own AI (Ollama); 404 when none is set (0.16). |
| GET | `/api/v1/web/plants` | The web page (signed in) | Plants tab: whether identify and the AI are set up, and whether Home Assistant is connected. |
| PUT | `/api/v1/web/plants/identify` | The web page (signed in) | `{ plantnetKey }` sets the household's Pl@ntNet key (sealed on disk, never sent to a phone); empty takes it off. |
| PUT | `/api/v1/web/plants/ai` | The web page (signed in) | `{ url, model, key? }` checks the AI has the model and keeps it; an empty url takes it off. |
| GET | `/api/v1/web/music` | The web page (signed in) | Music tab: Lidarr, Music Assistant, Odesli and the requests. |
| PUT | `/api/v1/web/music/lidarr` | The web page (signed in) | Connect Lidarr (address and API key, sealed on disk; never sent to phones). |
| PUT | `/api/v1/web/music/assistant` | The web page (signed in) | Share Music Assistant (address and token) with the household. |
| PATCH | `/api/v1/web/music` | The web page (signed in) | Root folder, profiles, approval, whole-artist requests, Odesli key. |
| DELETE | `/api/v1/web/music/(lidarr\|assistant)` | The web page (signed in) | Disconnect Lidarr, or stop sharing Music Assistant. |
| POST | `/api/v1/web/music/requests/(req_[A-Za-z0-9_-]{8})/(approve\|refuse)` | The web page (signed in) | Approve or refuse a waiting request. |
| GET | `/api/v1/web/backups` | The web page (signed in) | Web page: backups |
| POST | `/api/v1/web/backups` | The web page (signed in) | Web page: backups |
| POST | `/api/v1/web/backups/restore` | The web page (signed in) | Web page: restore |
| PUT | `/api/v1/web/backups` | The web page (signed in) | Web page: backups |
| GET | `/api/v1/web/ha` | The web page (signed in) | Home Assistant: status (GET), connect (PUT), lists, calendars and who gets it (PATCH access), disconnect (DELETE). |
| PUT | `/api/v1/web/ha` | The web page (signed in) | Home Assistant: status (GET), connect (PUT), lists, calendars and who gets it (PATCH access), disconnect (DELETE). |
| PATCH | `/api/v1/web/ha` | The web page (signed in) | Home Assistant: status (GET), connect (PUT), lists, calendars and who gets it (PATCH access), disconnect (DELETE). |
| POST | `/api/v1/web/ha/sync` | The web page (signed in) | Web page: ha sync |
| DELETE | `/api/v1/web/ha` | The web page (signed in) | Home Assistant: status (GET), connect (PUT), lists, calendars and who gets it (PATCH access), disconnect (DELETE). |
| POST | `/api/v1/web/links` | The web page (signed in) | Web page: links |
| GET | `/api/v1/web/links` | The web page (signed in) | Web page: links |
| POST | `/api/v1/web/links/(cal_[A-Za-z0-9_-]{12})/refresh` | The web page (signed in) | Check a calendar link now, or change how often it's checked. |
| PATCH | `/api/v1/web/links/(cal_[A-Za-z0-9_-]{12})` | The web page (signed in) | Web page: (cal_[A-Za-z0-9_-]{12}) |
| DELETE | `/api/v1/web/links/(cal_[A-Za-z0-9_-]{12})` | The web page (signed in) | Stop showing a calendar link: the calendar and its events go from every phone. |
| GET | `/api/v1/web/maps` | The web page (signed in) | Web page: maps |
| PUT | `/api/v1/web/maps` | The web page (signed in) | Web page: maps |
| PUT | `/api/v1/web/maps/([^/]+)` | The web page (signed in, streamed up) | Add a map region from the web page or the app (a .mwm file from Plenty Maps or CoMaps). |
| DELETE | `/api/v1/web/maps/([^/]+)` | The web page (signed in) | Web page: maps |
| GET | `/api/v1/web/list/([a-z]+)` | The web page (signed in) | Web page: list |
| GET | `/api/v1/web/download/([a-z]+)` | The web page (signed in) | Web page: download |
| POST | `/api/v1/web/download/([a-z]+)` | The web page (signed in) | The same with `{ person, password }`: an AES-256 encrypted .zip. |

"The web page (signed in)" means an admin: signed in in a browser, or an admin's phone (the Plenty Connect app)
sending a signed request to the same route. Anyone who isn't an admin gets 401 (browser) or 403 (phone).

Routes for "the web page" also refuse requests whose `Origin` is another site. Phone routes refuse a request
more than 10 minutes off the server clock, or one whose nonce was used before (remembered across restarts).
