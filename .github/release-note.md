**Two-step sign-in for the web page** (recommended, off until you turn it on). Signing in with your name and passphrase can also need a yes in the Plenty Connect app, like GitHub: the page shows a two-digit number, the app shows three, and you tap the same one. Picking another, or **No, block it**, blocks the sign-in. Turn it on under **Settings › Sign-in and security** on the web page, or **Run the server › Sign-in and security** in the app. It asks away from home (https) and, if you tick it, at home (http) too. Phones keep syncing as they are.

**Locked out? A recovery code.** If nobody can sign in (the only admin forgot their passphrase, or lost the phone that says yes), run `docker exec plenty-connect touch /data/reset-passphrase` on the server. Within a minute the log shows a one-time **RECOVERY CODE**: on the sign-in page, tap **Forgot your passphrase?** and use it to set a new passphrase, and turn two-step off if you need to.

**The guide.** Everything about running the server is now in one place: [docs/guide.md](https://github.com/plentysoftware/plenty-connect/blob/main/docs/guide.md).

Update the server and this app together: the app says yes to sign-ins from 0.13.0.
