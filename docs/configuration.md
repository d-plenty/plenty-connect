# Configuring Plenty Connect

Everything is set with environment variables (in Dockge: the stack's `environment:`). None are needed: the defaults
are safe for a server at home.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8787` | The port the web page and the apps use. |
| `DATA_DIR` | `/data` | Where everything is kept: `plenty.db`, `keys.json`, `files/`, `backups/`, `maps/`. |
| `TZ` | (none) | Your time zone, for the nightly backup and calendar links, e.g. `Australia/Brisbane`. |
| `PLENTY_SETUP_CODE` | a random code | The code needed to set the server up the first time. Without it a random one is made and written to the log (`docker logs plenty-connect`, or the container's log in Dockge). It stops anyone who reaches a new server first from claiming it. |
| `PLENTY_DATA_KEY_FILE` | (none) | A file holding the data key (32 bytes, base64url). Keeps the key off the data disk, so a copy of `/data` alone can't be read. **New server:** make one with `openssl rand 32 \| basenc --base64url` (or `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`). **Server already running:** copy the `dataKey` value from `data/keys.json` into the file; on the next start the server checks it matches and takes it out of `keys.json`. Mount the file read-only from somewhere other than the data folder (a Docker secret, or another disk), and back it up separately. |
| `PLENTY_REQUIRE_ENCRYPTION` | off | `1`: phones must use the encrypted link for everything (every Plenty app since 0.2.0 does). Turn it on once all your phones are updated. |
| `PLENTY_TRUST_PROXY` | off | `cloudflare`: behind Cloudflare Tunnel (uses `CF-Connecting-IP`). `1`: behind your own reverse proxy (Caddy, nginx, Traefik), using the last `X-Forwarded-For` address, the one your proxy added. Either way the headers are only believed when the connection itself comes from a home address (the proxy or tunnel runs in the house or next to the server in Docker), so someone reaching the port directly can't make up an address. Remove the `ports:` mapping when you use a proxy, so nothing reaches the server around it. |
| `PLENTY_STORAGE_PER_PERSON_GB` | `20` | How much each person's phones can put on the server: pictures, recordings and phone backups. `0` for no limit. Past it, a phone is told its space is full. |
| `PLENTY_UPDATE_TOKEN` | none | The updater's token (16 characters or more), the same as `WATCHTOWER_HTTP_API_TOKEN` on the updater container. Turns on the Update button on the web page and in the Plenty Connect app. |
| `PLENTY_UPDATE_URL` | `http://plenty-updater:8080` | Where the updater is, on the stack's own network. |
| `PLENTY_CONTAINER_NAME` | `plenty-connect` | This container's name, so the updater only updates it. |

## Away from home

Phones try the home address first, then the away address. The away address must be `https://`: put the server
behind a reverse proxy with a certificate, a Cloudflare Tunnel, or use Tailscale (`http://100.x.y.z:8787` and
`*.ts.net` names count as home addresses, because Tailscale already encrypts them). Set both on the web page under
Settings.

## Hardening checklist

- Keep `keys.json` (or the `PLENTY_DATA_KEY_FILE`) backed up and private: without it the data can't be read, and
  with it, it can.
- Run the image as it comes: it runs as an ordinary user (uid 1000), needs no extra permissions and works with
  `read_only: true` and `cap_drop: [ALL]`.
- Use https for the web page away from home: at home over http, the passphrase crosses your own network unencrypted
  (phones are different: their link is always encrypted).
- Turn on `PLENTY_REQUIRE_ENCRYPTION` once every phone has a Plenty app 0.2.0 or newer.

```yaml
services:
  plenty-connect:
    image: ghcr.io/plentysoftware/plenty-connect:latest
    restart: unless-stopped
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    ports:
      - "8787:8787"
    environment:
      TZ: Australia/Brisbane
      PLENTY_REQUIRE_ENCRYPTION: "1"
    volumes:
      - ./data:/data
    tmpfs:
      - /tmp
```
