# The Plenty Connect guide

Everything about running Plenty Connect, your household's own server for the Plenty apps, step by step. If you just
want the short version, the [README](../README.md) has it.

**Contents**

1. [What it is, and what you need](#1-what-it-is-and-what-you-need)
2. [Setting it up](#2-setting-it-up)
3. [Adding people and phones](#3-adding-people-and-phones)
4. [Admins and passphrases](#4-admins-and-passphrases)
5. [Phones and tablets](#5-phones-and-tablets)
6. [Sharing in the household](#6-sharing-in-the-household)
7. [The household's own things](#7-the-households-own-things)
8. [Getting to it away from home](#8-getting-to-it-away-from-home)
9. [Backups, and putting things back](#9-backups-and-putting-things-back)
10. [Updating](#10-updating)
11. [Home Assistant](#11-home-assistant)
12. [Music, maps and calendar links](#12-music-maps-and-calendar-links)
13. [Downloading your data](#13-downloading-your-data)
14. [Leaving, and removing people](#14-leaving-and-removing-people)
15. [Moving the server to another computer](#15-moving-the-server-to-another-computer)
16. [Security](#16-security)
17. [When something's wrong](#17-when-somethings-wrong)
18. [Tools for admins](#18-tools-for-admins)

---

## 1. What it is, and what you need

Plenty Connect is a small server you run at home. Every Plenty app on every phone in the house can sync and back up
through it: contacts, call history, texts, calendars, notes, to-do lists, alarms and timers, saved places, cards
and passes, voice recordings, recipes and the meal plan, warranties with their receipts and claims, plants with their care journals, photos you send your
family (only until they have them), music finds and requests, and Plenty Files' settings and saved clouds (never your files or passwords). Each person has their own space, and shares only what they choose.

It's optional: every Plenty app works fully without it.

**You need:**

- A computer that's always on and can run **Docker**: a NAS (TrueNAS, Unraid, Synology, QNAP), a mini PC, a
  Raspberry Pi 4 or 5, or an old laptop. Plenty Connect is light. It needs a little memory, and disk space for
  your things, pictures, recordings and backups. Each person's phones can put up to 20 GB on it by default.
- Your phones on the same network at home. To sync away from home too, see [section 8](#8-getting-to-it-away-from-home).
- The **Plenty Connect app** on each phone (from the [Plenty F-Droid repo](https://apps.plentysoftware.org/) or the
  [releases](https://github.com/plentysoftware/plenty-connect/releases) marked "Android app"). It's not strictly
  needed, because every Plenty app can join on its own, but it makes joining a whole phone one tap, and admins can
  run the server from it.

## 2. Setting it up

### Start the container

In **Dockge** (or Portainer, or a `compose.yaml` with `docker compose up -d`), make a stack with:

```yaml
services:
  plenty-connect:
    image: ghcr.io/plentysoftware/plenty-connect:latest
    container_name: plenty-connect
    restart: unless-stopped
    ports:
      - "8787:8787"
    environment:
      TZ: Australia/Brisbane
    volumes:
      - ./data:/data
```

Change `TZ` to your time zone (it decides when the nightly backup runs, and the times in calendar links). The
`./data` folder holds everything. Put it on a disk that's backed up (see [section 9](#9-backups-and-putting-things-back)).

For the hardened version (read-only, no extra permissions) and the one-tap updater, see the [README](../README.md#run-it)
and [configuration.md](configuration.md).

### The first visit

1. Open `http://<your server's address>:8787` in a browser on the same network, for example `http://192.168.1.20:8787`.
2. It asks for the **setup code**. Find it in the container's log: in Dockge, open the stack and look in the log
   for "setup code". From a terminal, run `docker logs plenty-connect`. The code stops anyone else who reaches a new
   server first from claiming it. To pick your own code, set `PLENTY_SETUP_CODE` in `environment:`.
3. Name your household (like "The Smiths") and yourself, and choose a **passphrase**: at least 12 characters. A few
   random words work well, like `bin night kettle reef`. You're the first **admin**.
4. Under **Settings › Server address**, set the **home address**, the one phones use at home, like
   `http://192.168.1.20:8787`. Phones need this before they can join. Add an **away address** later if you want
   phones to sync away from home.

### Join your own phone

On the web page, tap **Add a device**. On your phone, open the Plenty Connect app, tap **Scan the server's QR code**
and scan it. Then tap **Join all my apps**. Every Plenty app on the phone joins as you, each with its own key.

## 3. Adding people and phones

**A new person:** on the web page, open **Users › Add a person** and type their name. Then tap **Add a device** for
them and let them scan the QR code with their phone. The code works once and runs out after 15 minutes. It's
safest to show it to them in person.

**Another phone or tablet for someone already on the server:** the same, using **Add a device** under their name.
Their apps join as them, so everything of theirs comes straight down.

**Apps installed later:** a Plenty app installed after the phone joined asks **Use Plenty Connect?** the first time it
opens, or says **Welcome back**. One tap, and it's in. If someone says no, they won't be asked again, and can join
any time from the app's **Settings › Plenty Connect**.

**What people see:** everyone sees their own things on all their phones, plus whatever's shared with them. People
who aren't admins never need the web page or a passphrase: their phones sync with their own keys.

## 4. Admins and passphrases

**Admins** can open the web page and change everything on the server: people, phones, the household's things, Home
Assistant, backups, maps, addresses and updates. They can do all of it from the Plenty Connect app too (**Run the server**). Someone always
has to be an admin.

**Make someone an admin:** open **Users ›** the person, turn on **Admin**, and confirm. To stop someone being an admin,
turn it off. You can't take away the last admin: make someone else an admin first.

**Give someone a passphrase for the web page:** open **Users ›** the person **› Passphrase**. At least 12
characters. Tell them in person. They can change it themselves afterwards. Setting it signs them out of every
browser.

**Change your own passphrase:** on the web page, **Settings › Your passphrase** (it asks for your current one). In the
Plenty Connect app, **Run the server › Your passphrase** doesn't need the old one, because your phone proves it's you.
Changing it signs you out of every browser.

**Sign in without typing a passphrase:** on a computer, the web page shows a code under **Or sign in with your
phone**. Scan it in the Plenty Connect app (as an admin) and say yes. By default, this only works at home. To allow
it from away too, turn on **Signing in with a phone** under Settings. The phone always shows where the request comes
from, so say no if you didn't open that page yourself.

### Two-step sign-in (recommended)

Two-step sign-in makes the web page ask for a yes on your phone, like GitHub does. It's off until an admin turns it
on, under **Settings › Sign-in and security** on the web page (or **Run the server › Sign-in and security** in the
Plenty Connect app).

1. Sign in with your name and passphrase as usual.
2. The page shows a two-digit number, and which of your phones it asked.
3. Open the **Plenty Connect app** on that phone. It asks **Signing in to the web page?**, says which browser is asking
   and from where, and shows three numbers. Tap the one the page shows. The page signs in by itself.
4. Not you? Tap **No, block it**. Picking a different number blocks it too. Then change your passphrase.

- **Where it asks:** turned on, it asks **away from home (https)**, and not **at home (http)** on your own network, so a
  lost phone can't lock you out at home. Tick **At home** too if you want it everywhere.
- **Only the web page:** phones keep syncing with their own keys, and signing in by scanning the page's code with the
  app is already a phone saying yes.
- **Turning it on** needs the Plenty Connect app joined on your own phone, so you can't lock yourself out. Admins
  without the app are listed, because they can't sign in with a passphrase where it asks. Add a device for them.
- **The app asks when it's open.** A phone can't be woken for it, so open the app if it hasn't asked yet. The page
  waits 5 minutes.

### Forgot a passphrase?

- **Someone else forgot theirs:** any admin sets a new one for them (above).
- **You forgot yours, and you're an admin:** in the Plenty Connect app on your phone, open **Run the server › Your
  passphrase** and set a new one. You won't be asked for the old one. (You can also still sign in to the web page by
  scanning its code with the app.) Or ask another admin to set one for you.
- **Nobody can sign in** (the only admin forgot their passphrase, or lost the phone that says yes): whoever runs the
  server makes a one-time **recovery code**.
  1. On the server, run (use your container's name if it isn't `plenty-connect`):
     ```
     docker exec plenty-connect touch /data/reset-passphrase
     ```
     In Dockge, you can type `touch /data/reset-passphrase` in the container's console instead.
  2. Within a minute, the container's log shows a line starting **RECOVERY CODE**, with a code like `1A2B-3C4D-5E6F`.
     It works once, for an hour.
  3. On the web page's sign-in screen, tap **Forgot your passphrase, or can't say yes on your phone?**, then **I have
     the code**. Enter the code, your name as it is on the server, and a new passphrase. Tick **Also turn off two-step
     sign-in** if you can't say yes on a phone. You're signed in, and you're an admin.

  Only someone who can run commands on the server can do this, which is what keeps it safe. Your household, phones and
  data are untouched.

**Too many wrong tries:** after several wrong passphrases, the web page asks you to wait a minute. After many wrong
tries from anywhere, sign-ins from away are slowed for a few minutes. Sign-ins from home still work.

## 5. Phones and tablets

**See every device:** **Users** lists each person with each of their phones and tablets, the Plenty apps on each, their
versions, and when each last synced.

**Rename one:** open it and change its name (like "Sam's tablet").

**A lost or sold phone:** open it and tap **Remove**. Every Plenty app on it stops syncing straight away. What it
already sent stays on the server, ready for a new phone. Do this before wiping or selling a phone too.

**A new phone for the same person:** add it with **Add a device** under their name, then **Join all my apps**.
Everything of theirs comes down. Then remove the old phone from the server.

**Reinstalled an app, or moved to its new app ID:** join again (or tap **Welcome back**). From Plenty Connect 0.11.0,
the server recognises it's the same person's phone, and everything of yours comes back. The old install is retired.

**Storage:** each person's phones can put up to 20 GB of pictures, recordings and phone backups on the server. Change it
with `PLENTY_STORAGE_PER_PERSON_GB` (0 for no limit). Past it, the phone is told its space is full.

## 6. Sharing in the household

Each app has the same **Share** (or **Who sees it**) sheet, with three places a thing can be kept:

- **On your account** (the usual): backed up to the server and on all your phones. Only you see it.
- **Shared with family**: on your account, and shared with **everyone in the household** or **the people you pick**,
  each able to **edit** or **view only**.
- **This phone only**: not synced or backed up at all, and can't be shared. If you lose the phone, it's gone.

You stay the owner: only you can change who it's shared with, or delete it. Taking a share away takes it off their
phones. People who join later get everything shared with everyone in the household.

## 7. The household's own things

Admins can make things the **household** owns on the web page: calendars (each person can pick their own colour on
their phone), notes, to-do lists and **family contacts** (the plumber, the school, the grandparents). Use the tabs
**Calendars**, **Notes**, **To-do lists** and **Contacts**, then **New**. Every admin can change, rename, delete or
re-share them, and they stay if an admin leaves. Everyone else gets what the share says. Family contacts show in a
**Family** group in Plenty Talk, Phone and Contacts.

## 8. Getting to it away from home

Phones try the **home address** first, then the **away address**. Set both under **Settings › Server address**. The
away address must be `https://`, except for Tailscale. Pick one of these:

**Cloudflare Tunnel** (no open ports at home):

1. In Cloudflare **Zero Trust › Networks › Tunnels**, make a tunnel and run its `cloudflared` container next to Plenty
   Connect.
2. Add a public hostname, like `connect.example.com`, pointing at `http://plenty-connect:8787` (or the server's address).
3. Add `PLENTY_TRUST_PROXY: "cloudflare"` to Plenty Connect's `environment:`, so it sees each visitor's real address.
4. Set the away address to `https://connect.example.com`.

**Your own reverse proxy** (Caddy, nginx, Traefik) with a certificate: point it at port 8787, add
`PLENTY_TRUST_PROXY: "1"`, and remove the `ports:` mapping so nothing reaches the server around the proxy.

**Tailscale:** install Tailscale on the server and the phones, and use the server's Tailscale address
(`http://100.x.y.z:8787` or its `*.ts.net` name) as the away address. Tailscale is already encrypted, so it counts as
home.

Calendar links for other calendar apps only work away from home once there's an away address.

## 9. Backups, and putting things back

**Nightly server backups:** every night after 3 am (server time), the server backs itself up. Choose how long to keep
backups under **Backups › Keep server backups for**: 1, 3, 6 or 12 months, or until deleted. **Back up now** makes
one straight away.

**Put a backup back:** **Backups ›** tap a night **›** put it back. The server goes back to how it was then. Changes
since are set aside in `data/before-restore-<time>/`, not deleted, and phones added since then need adding again.
The server restarts by itself, in a few seconds. By hand, with the server stopped:
`node scripts/restore.mjs 2026-12-01` inside the container.

**Phone backups:** apps that make automatic backups also keep their last 10 from each phone on the server, under
**Backups › Phone backups**.

**Recently deleted:** anything deleted from a phone or the web page is kept for 30 days. **Recently deleted** (on the
web page or in the app) lists it, and **Put back** brings it back on every phone it was on.

**Keep these safe, off the server:**

- **`data/keys.json`** (or your `PLENTY_DATA_KEY_FILE`). Without it, nothing on the server or in its backups can be read.
  It's deliberately not inside the backups. Copy it somewhere safe: a password manager, or a USB stick in a drawer.
- **The backups themselves** are in `data/backups/`, on the same disk as the server. If that disk dies, so do they.
  Copy `data/` to another disk or machine regularly, with your NAS's snapshots, replication or cloud backup, so a dead
  disk isn't the end.

## 10. Updating

**With the updater (one tap):** add the small `plenty-updater` container to the stack (see the
[README](../README.md#updating-from-the-web-page)). Then **Settings › Update** on the web page, or **Update** in the
Plenty Connect app, gets the newest version and restarts the server, which takes about a minute. Phones carry on as
soon as it's back.

**Without it:** pull the newest image and restart. In Dockge, open the stack and click **Update**. From a terminal,
run `docker compose pull && docker compose up -d` in the stack's folder.

**Which version am I on?** It's at the top of the web page, and in the Plenty Connect app. Release notes are on the
[releases page](https://github.com/plentysoftware/plenty-connect/releases). Versions starting with 0 are testing
releases.

Your data is untouched by updates. It's in `./data`, not in the image.

## 11. Home Assistant

1. In Home Assistant, open your profile **› Security › Long-lived access tokens › Create token**, and copy it.
2. On the web page (or in the Plenty Connect app, as an admin), open **Home Assistant › Connect Home Assistant**. Enter
   Home Assistant's address (like `http://homeassistant.local:8123`) and the token.
3. Choose what comes across:
   - **To-do lists**, kept in step both ways with Plenty To Do. Turn on **Add new lists by themselves** to have new
     Home Assistant lists appear on their own.
   - **Show Home Assistant calendars**: Home Assistant's calendars in Plenty Calendar for the household, a month back
     to a year ahead, two-way where Home Assistant can change them.
4. **Who gets Home Assistant**: everyone in the household, or only the people you pick. Taking it away takes the lists
   and calendars off that person's phones.

Notes don't sync with Home Assistant: it has no notes.

## 12. Music, maps and calendar links

- **Music** (web page **Music**): set up **Requests (Lidarr)**, so people can ask for songs in Plenty Music, with your
  approval if you like. Add **Speakers (Music Assistant)**, and **Open in other apps (Odesli)**. Song finds from
  Plenty Music's Listen are kept per person.
- **Plants** (**Plants**): the plants and plant homes people keep in Plenty Plants. Add a **Pl@ntNet API key**
  (free from my.plantnet.org) so everyone can identify plants through the server without a key of their own, and
  your own **Household AI** (an Ollama server on your network) so Plenty Plants can ask it about a plant. Soil
  moisture sensors come from Home Assistant, for the people you've given Home Assistant to.
- **Maps** (**Maps**): keep offline map regions (`.mwm` files from Plenty Maps or CoMaps) on the server, and turn on
  **Get maps from the server first** so phones download them from home. Only an admin can replace a region that's
  already there.
- **Calendar links** (**Calendars › Add a calendar link**): school terms, sport or public holidays from a web address.
  The server fetches them and shares them with everyone or picked people, always view only.

## 13. Downloading your data

**Download data** gives you everything as files other apps open: contacts (.vcf), calls and lists (.csv), calendars
(.ics) and notes (.md). Choose everyone's, or one person's. A password on the file is recommended, because it may be
copied to a phone, emailed or left in Downloads.

## 14. Leaving, and removing people

**Leaving yourself** (in any Plenty app: **Settings › Plenty Connect**):

- **Disconnect this app**: only that app stops syncing. The other apps and your data on the server stay.
- **Leave the server**: you come off the server on every phone of yours. Choose **Leave, keep my data** (what you
  own stays, and what you shared stays shared, so an admin can bring you back), or **Leave, delete my data** (deleted
  from the server and from everyone's phones in 30 days, unless you join again first). Your own phones keep their copy
  either way.

**Removing someone** (admins, **Users ›** the person **› Remove**): **Remove, keep their data**, or **Remove and delete
their data** (in 30 days). They go to the **Recycle bin**, where you can download their data, bring them back (with a
new QR code for their phone), keep their data after all, or delete them for good. You can't remove yourself. Ask
another admin.

## 15. Moving the server to another computer

1. Stop Plenty Connect on the old computer.
2. Copy the whole `data` folder, including `keys.json` and `backups/`, to the new computer. Keep the files' owner
   readable by the container's user (uid 1000).
3. Start the same compose stack on the new computer, pointing at the copied folder.
4. If the server's address changed, update **Settings › Server address**. Phones that can't reach the old address will
   find it once the home or away address is right. If they don't, join them again.

## 16. Security

- **Encrypted both ways:** the link between phone and server is encrypted even at home (P-256 key agreement,
  HKDF-SHA256, AES-256-GCM), and the data is encrypted on the server's disk. See [protocol.md](protocol.md).
- **Each app has its own key** and signs every request. Removing a phone stops all its keys at once.
- **Turn on `PLENTY_REQUIRE_ENCRYPTION: "1"`** once every phone has current apps. Every Plenty app since 0.2.0 uses
  the encrypted link.
- **Use https for the web page away from home.** At home over http, an admin's passphrase crosses your own network
  unencrypted (phones' links are always encrypted).
- **Run the image as it comes:** an ordinary user (uid 1000), `read_only: true`, `cap_drop: [ALL]` and
  `no-new-privileges` all work. See the hardened compose in [configuration.md](configuration.md).
- **Keep the data key off the data disk** if you like, with `PLENTY_DATA_KEY_FILE` (see [configuration.md](configuration.md)).
- Found a security problem? Please follow [SECURITY.md](../SECURITY.md) rather than opening a public issue.

## 17. When something's wrong

**A phone says it can't reach the server.**

- At home: is the phone on the home Wi-Fi, and is the home address right (**Settings › Server address**)? Open the
  address in the phone's browser: you should see the Plenty Connect page.
- Away: is there an away address, and does it open in the phone's browser?
- Is the container running? In Dockge, the stack should be **active**.
- Behind Cloudflare or a proxy: is `PLENTY_TRUST_PROXY` set?

**Something didn't come across to a new phone.** Make sure the app and the server are both up to date, then in the app
open **Settings › Plenty Connect** and sync now. Check **Recently deleted** on the web page. Admins can run the
read-only data check ([section 18](#18-tools-for-admins)) to see exactly what's on the server.

**Locked out of the web page.** See [Forgot a passphrase?](#forgot-a-passphrase) for the recovery code.

**The web page asks for a setup code again.** The server can't find its data. Check the `volumes:` line still points at
the same `data` folder, and that the folder still holds `plenty.db` and `keys.json`.

**"Too many wrong tries."** Wait a minute (or a few, from away) and try again. Sign in with your phone instead.

**The Update button says the updater isn't set up.** Add the `plenty-updater` part to the compose file and the token
to `.env` (see the [README](../README.md#updating-from-the-web-page)).

**The container won't start after an update.** Look at its log. To go back a version, use the image tag of the version
before (like `ghcr.io/plentysoftware/plenty-connect:0.11.1`) and open an issue with the log.

**Still stuck?** [Open an issue](https://github.com/plentysoftware/plenty-connect/issues/new) with what you did, what
happened, the server's version and the log (take out any addresses you'd rather keep private), or email
[support@plentysoftware.org](mailto:support@plentysoftware.org).

## 18. Tools for admins

These run inside the container and are for fixing things by hand. Each says exactly what it does before it changes
anything.

- **`tools/check-data.mjs`**: a read-only check. It shows every phone app on the server, what each person owns in each
  collection, and what was replaced or deleted recently, by name only (never what's inside a note, event or contact):
  ```
  curl -fsSL https://raw.githubusercontent.com/plentysoftware/plenty-connect/main/tools/check-data.mjs | docker exec -i plenty-connect node --input-type=module - 3
  ```
- **`tools/tidy-duplicates.mjs`**: removes exact copies left on the server by old installs (from before the move to
  the new app IDs). It lists first, and only removes with `apply`. Removed copies are kept for 30 days.
- **`tools/clear-calendars.mjs`**: clears one person's own calendars from the server, to start them again from a backup.
  It lists first, and only removes with `apply`. Disconnect Calendar on their phones first.
- **`scripts/restore.mjs`**: puts a nightly backup back by hand (see [section 9](#9-backups-and-putting-things-back)).
- **`touch /data/reset-passphrase`**: makes a one-time recovery code for setting a new passphrase (see [Forgot a passphrase?](#forgot-a-passphrase)).
