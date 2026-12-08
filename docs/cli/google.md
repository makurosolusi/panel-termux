# Google sign-in: creating an OAuth client

Panel Termux uses Google sign-in. You need one OAuth client from Google Cloud.
`panel init` asks for the Client ID and Client secret, then saves them in `~/panel/.env`.
Create the client first (the phone's browser works), then paste the values when asked.

## Steps

1. Open console.cloud.google.com and pick or create a project.
2. Open APIs & Services → OAuth consent screen. Fill in the app name and your email.
   Publish app stays off until Branding is complete: app name, support email, home page
   (`APP_BASE_URL`), privacy (`APP_BASE_URL/privacy`), terms (`APP_BASE_URL/terms`), authorized
   domain (e.g. `example.com`), contact email. The Drive card lists them with copy buttons.
   Then open Audience and press **Publish app** (confirm). The app only asks for basic permissions,
   so Google does not review it. This also lets anyone with a Google account sign in (new
   accounts still get the `user` role). Test users is optional while you only try the panel.
   An app that stays in Testing stops Google Drive backups after 7 days.
3. Open APIs & Services → Credentials → Create credentials → OAuth client ID.
4. Application type: Web application. Any name works, e.g. Panel Termux.
5. Under Authorized redirect URIs, add this address (exactly, no trailing slash):

```
<APP_BASE_URL>/api/auth/callback/google
```

Example: `https://panel.example.com/api/auth/callback/google`
To try it on the phone without a domain: `http://localhost:3200/api/auth/callback/google`
(replace 3200 if your `PORT` is different).

6. Press Create. Copy the Client ID and Client secret, then paste them when `panel init` asks.
   The secret is not shown while you type; init only prints its length.
7. Without init (or to change a value): edit `~/panel/.env` yourself:

```
APP_BASE_URL=https://panel.example.com
GOOGLE_CLIENT_ID=<Client ID>
GOOGLE_CLIENT_SECRET=<Client secret>
SUPER_ADMIN_EMAILS=you@example.com
```

8. Restart the panel: `panel service restart`.

## Google Drive backups (optional)

Backups can go to your own Google Drive. In the same project, turn on the Google Drive API
(`https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com`),
make sure the app is published (step 2), then press Connect Google Drive in the panel
under Settings → Backup.

## Important

- `APP_BASE_URL` must match the start of the redirect URI exactly: http/https, domain and port.
- Google only accepts public https domains or `localhost`. LAN or Tailscale IPs are refused.
- The Client secret is a secret. Do not share it or paste it in a chat.
- Emails in `SUPER_ADMIN_EMAILS` become Super Admin on their first sign-in. Separate them with commas.

## When sign-in fails

- `redirect_uri_mismatch`: the redirect URI in Google differs from `APP_BASE_URL`.
  Make them match, save, wait a few minutes, then try again.
- `access_denied` while in Testing: the email is not in Test users yet.
  Publish the app (step 2) to remove this limit.
- `email_does_not_match`: you picked another Google account. Connect again with the same one.
- Drive backups stop after about 7 days ("still in Testing"): publish the app,
  then press Reconnect in Settings → Backup.
- Empty `.env` template: `panel env > .env.new`. Check what `.env` contains: `panel doctor`.
