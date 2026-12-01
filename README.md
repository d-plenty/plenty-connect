<p align="center"><img src="docs/icon.svg" width="112" height="112" alt="Plenty Connect icon"></p>
<h1 align="center">Plenty Connect</h1>
<p align="center"><b>Your household's own server.</b></p>
<p align="center">Free · Open source · No ads · No account · No tracking</p>
<p align="center"><a href="https://github.com/d-plenty/plenty-connect/releases"><img alt="Latest version" src="https://img.shields.io/github/v/release/d-plenty/plenty-connect?include_prereleases&label=version&color=0B6E4F"></a> <img alt="Licence GPL-3.0" src="https://img.shields.io/badge/licence-GPL--3.0-0F1F3A"> <img alt="Android 8 and newer" src="https://img.shields.io/badge/Android-8%2B-0F1F3A"></p>

---

Run Plenty Connect at home, on any NAS, mini PC or old laptop with Docker, and every phone in the house syncs and backs up through it. No account, no cloud, no tracking: everything stays on your server.

> **Testing.** Plenty Connect is at version 0.2.1. It works, but expect rough edges, and back up anything important. Images tagged "(testing)" may not have been tried on a server yet.

## What it does

- **Every app**: Contacts, call history, texts, calendars, notes, to-do lists and maps.
- **Join with a QR code**: Point a Plenty app at the QR code on the server's web page. Each phone signs every request with its own key.
- **Encrypted**: Data is encrypted on the server's disk, and the link between phone and server is encrypted too, even at home.
- **Home and away**: Phones try the home address first, then the away address (Cloudflare Tunnel, a reverse proxy or Tailscale).
- **Share in the household**: Keep things to yourself, share with everyone, or with picked people.
- **Home Assistant**: Household to-do lists in step with Home Assistant.
- **Your data, your way**: Download contacts (.vcf), calls and lists (.csv), calendars (.ics) and notes (.md) from the web page.

## Run it

Plenty Connect runs in Docker. Add this to Dockge, Portainer or a `compose.yaml` and start it:

```yaml
services:
  plenty-connect:
    image: ghcr.io/d-plenty/plenty-connect:latest
    restart: unless-stopped
    ports:
      - "8787:8787"
    environment:
      TZ: Australia/Brisbane
    volumes:
      - ./data:/data
```

Open `http://<your server>:8787`, set up your household and passphrase, then scan the QR code from any Plenty app
(Settings → Plenty Connect).

Keep `data/keys.json` safe: without it the data can't be read. To keep the key off the data disk, put it in a file and
set `PLENTY_DATA_KEY_FILE`. To update, pull the newest image and restart (in Dockge: **Update**).

Every app works fully without a server; Plenty Connect is optional.

## Develop

Node 22.13 or newer, no npm packages. `npm test` runs the tests; [docs/protocol.md](docs/protocol.md) is what the apps
and the server agree on, including the encrypted link. Raising the version in `package.json` on `main` makes a release
and a new image.

## Credits

Parts of the sync, address and file handling come from [Restock server](https://github.com/d-plenty/restock-server).

## Part of Plenty Apps

<img src="https://d-plenty.github.io/plenty-fdroid/brand/plenty-apps-icon.svg" width="56" align="left" alt="Plenty Apps logo">

**[Plenty Apps](https://d-plenty.github.io/plenty-fdroid/)** is a family of free, open-source, local-first Android apps. Private by design, open for
anyone to check, and built to keep working for years without anyone's cloud.
<br clear="left">

| | App | |
|---|---|---|
| <img src="https://d-plenty.github.io/plenty-fdroid/brand/icons/talk.svg" width="40" alt=""> | [**Plenty Talk**](https://d-plenty.github.io/plenty-fdroid/talk/) | Calls, texts and contacts in one app. |
| <img src="https://d-plenty.github.io/plenty-fdroid/brand/icons/phone.svg" width="40" alt=""> | [**Plenty Phone**](https://d-plenty.github.io/plenty-fdroid/phone/) | Your calls and contacts, simply. |
| <img src="https://d-plenty.github.io/plenty-fdroid/brand/icons/messages.svg" width="40" alt=""> | [**Plenty Messages**](https://d-plenty.github.io/plenty-fdroid/messages/) | Texts and picture messages, kept private. |
| <img src="https://d-plenty.github.io/plenty-fdroid/brand/icons/contacts.svg" width="40" alt=""> | [**Plenty Contacts**](https://d-plenty.github.io/plenty-fdroid/contacts/) | Everyone you know, in one place. |
| <img src="https://d-plenty.github.io/plenty-fdroid/brand/icons/calendar.svg" width="40" alt=""> | [**Plenty Calendar**](https://d-plenty.github.io/plenty-fdroid/calendar/) | All your calendars, in one place. |
| <img src="https://d-plenty.github.io/plenty-fdroid/brand/icons/notes.svg" width="40" alt=""> | [**Plenty Notes**](https://d-plenty.github.io/plenty-fdroid/notes/) | Notes that are just files. |
| <img src="https://d-plenty.github.io/plenty-fdroid/brand/icons/to-do.svg" width="40" alt=""> | [**Plenty To Do**](https://d-plenty.github.io/plenty-fdroid/to-do/) | To-do lists that stay on your phone. |
| <img src="https://d-plenty.github.io/plenty-fdroid/brand/icons/maps.svg" width="40" alt=""> | [**Plenty Maps**](https://d-plenty.github.io/plenty-fdroid/maps/) | Plenty to explore. |

All built on [plenty-apps](https://github.com/d-plenty/plenty-apps), the shared code that gives them one look, the same settings and
Plenty Connect sync.

## Licence

GPL-3.0. See [LICENSE](LICENSE).
