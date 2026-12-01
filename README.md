# Plenty Connect

The household server for the Plenty apps. Run it at home (any NAS, mini PC or old laptop with Docker) and every
phone in the house syncs and backs up through it: contacts, call history, texts, calendars, notes, to-do lists and
maps. It also talks to Home Assistant for the whole household, and its web page shows every phone, its sync
status, and lets you download your data.

> **Status: being built.** Version 0.1.0 isn't released yet. Nothing here is ready to use.

## What it does

- **Works at home and away.** Phones try the server's home address first, then its away-from-home address
  (a domain behind Cloudflare Tunnel or a reverse proxy, or Tailscale).
- **Phones join with a QR code** shown on the web page. Each phone signs every request with its own key.
- **Shares within the household.** Keep things to yourself, share them with everyone, or with picked people,
  and choose whether they can change them.
- **Encrypted.** Data and files are encrypted on the server's disk, and phones use an encrypted connection away from home.
- **Your data, your way.** Download contacts (.vcf), call history and to-do lists (.csv), calendars (.ics) and notes (.md).
- **No account, no cloud, no tracking.** Everything stays on your server.

## Run it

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

Open `http://<server address>:8787`, set up your household and passphrase, then scan the QR code with a Plenty app.

Keep `data/keys.json` safe: without it the data can't be read. To keep the key off the data disk, put it in a
file and set `PLENTY_DATA_KEY_FILE`.

## The Plenty apps

Plenty Talk, Plenty Phone, Plenty Messages, Plenty Contacts, Plenty Calendar, Plenty Notes, Plenty To Do and
Plenty Maps. Every app works fully without a server; Plenty Connect is optional.

## Develop

Node 22.13 or newer, no npm packages. `npm test` runs the tests; `docs/protocol.md` is what the apps and the server agree on.

## Credits

Parts of the sync, address and file handling come from [Restock server](https://github.com/d-plenty/restock-server).

## Licence

AGPL-3.0. See [LICENSE](LICENSE).
