# The Plenty Connect API

Every route, who may use it, and what it does. The wire format, signing and the encrypted link are in
[protocol.md](protocol.md). All answers are JSON unless they are a file; errors are `{ "error": code, "message": text }`.

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/api/v1/health` | Anyone | Is the server running, and its version. |
| GET | `/api/v1/box` | Anyone | The server's key for the encrypted link, and its fingerprint. |
| GET | `/api/v1/about` | Anyone | Name, version, server id, whether it is set up. |
| POST | `/api/v1/setup` | Anyone | First set-up: needs the setup code from the log. |
| POST | `/api/v1/web/login` | Anyone | Sign in with the household passphrase (slowed down after wrong tries). |
| POST | `/api/v1/join` | Anyone | Join with a code from a QR code. |
| GET | `/api/v1/hello` | A joined phone (signed) | Who am I, the household, addresses, settings. |
| GET | `/api/v1/sync` | A joined phone (signed) | GET: changes since a revision. POST: send changes. |
| POST | `/api/v1/sync` | A joined phone (signed) | GET: changes since a revision. POST: send changes. |
| PUT | `/api/v1/files` | A joined phone (signed, raw bytes) | Upload a picture or attachment (stored encrypted, by sha256). |
| GET | `/api/v1/files/([A-Za-z0-9_-]{43})` | A joined phone (signed) | Download a picture or attachment by its sha256. |
| POST | `/api/v1/leave` | A joined phone (signed) | This phone leaves the server. |
| POST | `/api/v1/web/logout` | The web page (signed in) | Web page: logout |
| GET | `/api/v1/web/overview` | The web page (signed in) | Web page: overview |
| POST | `/api/v1/web/invite` | The web page (signed in) | Web page: invite |
| PUT | `/api/v1/web/addresses` | The web page (signed in) | Web page: addresses |
| PATCH | `/api/v1/web/phones/(dev_[A-Za-z0-9_-]{12})` | The web page (signed in) | Web page: phones |
| DELETE | `/api/v1/web/phones/(dev_[A-Za-z0-9_-]{12})` | The web page (signed in) | Web page: phones |
| POST | `/api/v1/web/people` | The web page (signed in) | Web page: people |
| PATCH | `/api/v1/web/people/(per_[A-Za-z0-9_-]{8})` | The web page (signed in) | Web page: people |
| POST | `/api/v1/web/passphrase` | The web page (signed in) | Web page: passphrase |
| GET | `/api/v1/history/([a-z]+)/([A-Za-z0-9_.:-]{1,128})` | A joined phone (signed) |  |
| PUT | `/api/v1/backups` | A joined phone (signed, raw bytes) | This phone's own backup files. |
| GET | `/api/v1/backups` | A joined phone (signed) | This phone's own backup files. |
| GET | `/api/v1/backups/(bak_[A-Za-z0-9_-]{12})` | A joined phone (signed) | This phone's own backup files. |
| GET | `/api/v1/maps` | A joined phone (signed) | Offline map regions kept on the server. |
| GET | `/api/v1/maps/([^/]+)` | A joined phone (signed, streamed down) | Offline map regions kept on the server. |
| PUT | `/api/v1/maps/([^/]+)` | A joined phone (streamed up, checked by sha256) | Offline map regions kept on the server. |
| POST | `/api/v1/links/refresh` | A joined phone (signed) | Fetch calendar links again now. |
| GET | `/api/v1/web/backups` | The web page (signed in) | Web page: backups |
| POST | `/api/v1/web/backups` | The web page (signed in) | Web page: backups |
| PUT | `/api/v1/web/backups` | The web page (signed in) | Web page: backups |
| GET | `/api/v1/web/ha` | The web page (signed in) | Web page: ha |
| PUT | `/api/v1/web/ha` | The web page (signed in) | Web page: ha |
| PATCH | `/api/v1/web/ha` | The web page (signed in) | Web page: ha |
| POST | `/api/v1/web/ha/sync` | The web page (signed in) | Web page: ha sync |
| DELETE | `/api/v1/web/ha` | The web page (signed in) | Web page: ha |
| POST | `/api/v1/web/links` | The web page (signed in) | Web page: links |
| GET | `/api/v1/web/links` | The web page (signed in) | Web page: links |
| GET | `/api/v1/web/maps` | The web page (signed in) | Web page: maps |
| PUT | `/api/v1/web/maps` | The web page (signed in) | Web page: maps |
| DELETE | `/api/v1/web/maps/([^/]+)` | The web page (signed in) | Web page: maps |
| GET | `/api/v1/web/list/([a-z]+)` | The web page (signed in) | Web page: list |
| GET | `/api/v1/web/download/([a-z]+)` | The web page (signed in) | Web page: download |

Routes for "the web page" also refuse requests whose `Origin` is another site. Phone routes refuse a request
more than 10 minutes off the server clock, or one whose nonce was used before (remembered across restarts).
