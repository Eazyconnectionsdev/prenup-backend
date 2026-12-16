# Development server setup prompt (for Claude on the server)

Open the EC2 server in VS Code (Remote - SSH) with the Claude extension, start
a new conversation, and paste everything below the line. It sets up the
development API next to production. Background: `DEPLOYMENT.md`.

---

You are on the Ubuntu EC2 server that runs the LIVE Prenup API (NestJS +
MongoDB): folder `/var/www/prenup-backend`, pm2 app `prenup-backend`, port
5000, `https://api.letsprenup.co.uk`. Set up a second, separate development
copy beside it:

| | Development |
|---|---|
| Git branch | `dev` |
| Folder | `/var/www/prenup-backend-dev` |
| pm2 app | `prenup-backend-dev` (already defined in `ecosystem.config.js` on `dev`) |
| Port | 5100, on 127.0.0.1 only |
| API address | `https://api-dev.letsprenup.co.uk` |
| Website | `https://dev.letsprenup.co.uk` (on Vercel, not on this server) |

Afterwards, GitHub Actions deploys every push to `dev` by running
`scripts/deploy.sh` here over SSH, as it already does for `main`.

## Rules

- Production is live. Never change, stop, restart, reload or delete the pm2
  app `prenup-backend`, its folder, its `.env` or its nginx site. The pm2 apps
  called `dev` and `main` belong to something else: leave them alone too.
- Never run `pm2 restart all`, `pm2 reload all`, `pm2 delete all`, `pm2 kill`
  or `pm2 update`, and never start `ecosystem.config.js` without `--only
  prenup-backend-dev`. Do not reboot, even if Ubuntu says a restart is needed.
- Never print a `.env` file, a secret or a private key in this chat. I type the
  secret values in myself. Checking key names is fine.
- Ask me before: `apt-get install`, any change to nginx, running certbot,
  adding swap, or changing the firewall, users or sshd.
- Use `sudo` only where it is needed, and say why. Report each step briefly.

## Steps

1. **Look first, change nothing.** Report: the Linux user that owns the pm2
   daemon running `prenup-backend` (do the rest as that user); `pm2 list`;
   whether port 5100 is free (`sudo ss -ltnp`); whether
   `/var/www/prenup-backend-dev` already exists; free disk and memory, and
   swap. The second copy needs about 3 GB of disk, and building needs about
   1.5 GB of free memory plus swap. If there is less, or the port or folder is
   taken, stop and tell me the options.

2. **Get the code.** Use the same git remote as production
   (`git -C /var/www/prenup-backend remote get-url origin`; if it contains a
   token, tell me without printing it). Create the folder owned by the pm2
   user and clone: `git clone --branch dev --single-branch <remote>
   /var/www/prenup-backend-dev`. Confirm that `ecosystem.config.js` there has
   `prenup-backend-dev`.

3. **Prepare `.env`.** Create `/var/www/prenup-backend-dev/.env` with mode 600
   and this content. Do not copy production's file.

   ```
   MONGODB_URI=
   TRUST_PROXY=true
   JWT_SECRET=
   JWT_EXPIRES_IN=
   FRONTEND_URL=https://dev.letsprenup.co.uk
   APP_BASE_URL=https://dev.letsprenup.co.uk
   APP_SERVER_URL=https://api-dev.letsprenup.co.uk
   AWS_REGION=
   AWS_ACCESS_KEY=
   AWS_SECRET_ACCESS_KEY=
   AWS_S3_BUCKET=
   AWS_S3_BUCKET_URL=
   EMAIL_USER=
   INVITE_TOKEN_EXPIRY_HOURS=72
   RESET_TOKEN_EXPIRY_HOURS=2
   INACTIVITY_REMINDERS_ENABLED=false
   STRIPE_SECRET_KEY=
   STRIPE_WEBHOOK_SECRET=
   SENTRY_DSN=
   GOOGLE_CLIENT_ID=
   ```

   `NODE_ENV`, `PORT`, `HOST` and `SENTRY_ENVIRONMENT` come from
   `ecosystem.config.js`, so leave them out. Fill `JWT_SECRET` with a new
   `openssl rand -hex 48` value without showing it. Copy only `JWT_EXPIRES_IN`
   from production's file, also without showing it. Then give me the `nano`
   command and wait while I fill in the rest.

4. **Check `.env` without showing it.** When I say it is ready, write a small
   script that prints key names only. It must list keys that are still empty,
   and say "same" or "different" compared with production's `.env` for
   `MONGODB_URI` (compare host and database name), `JWT_SECRET`,
   `AWS_S3_BUCKET`, `AWS_ACCESS_KEY` and `STRIPE_SECRET_KEY`. Also say whether
   `STRIPE_SECRET_KEY` starts with `sk_test_` or `rk_test_`.
   - If the database, `JWT_SECRET` or bucket is the same as production's, or
     the Stripe key is not a test key, stop. Do not start the app until I have
     fixed it.
   - If `AWS_ACCESS_KEY` is the same, warn me that the development copy can
     email real people and reach production files, and wait for my decision.
   - An empty Stripe key is fine: payments just will not work yet.

5. **First deploy.** Run this as the pm2 user. It installs, builds, starts only
   `prenup-backend-dev` and checks its health:

   ```bash
   cd /var/www/prenup-backend-dev
   APP_DIR=/var/www/prenup-backend-dev APP_NAME=prenup-backend-dev BRANCH=dev \
     HEALTH_URL=http://127.0.0.1:5100/api bash scripts/deploy.sh
   ```

   If it fails, read `pm2 logs prenup-backend-dev --lines 60 --nostream`, fix
   the cause and run it again. A MongoDB connection error usually means this
   server's IP is not on the database's allow list. Then run the same command
   with `--check` at the end; it should print `Ready to deploy.` Confirm that
   production's pid and restart count are the same as in step 1.

6. **DNS.** Tell me this server's public IP and ask me to add an `A` record
   `api-dev` for `letsprenup.co.uk`. Wait, then check it with `dig +short
   api-dev.letsprenup.co.uk @8.8.8.8`.

7. **nginx and HTTPS.** Read production's nginx site and write a separate new
   one for `api-dev.letsprenup.co.uk` that proxies to `http://127.0.0.1:5100`,
   with the same proxy headers, upload size and timeouts. Show it to me first.
   After my OK: enable it, run `sudo nginx -t`, and only if that passes run
   `sudo systemctl reload nginx` (reload, not restart). Then get a certificate
   for this name only: `sudo certbot --nginx -d api-dev.letsprenup.co.uk`. Do
   not edit production's site or certificate.

8. **Final check.** `https://api-dev.letsprenup.co.uk/api` and
   `https://api.letsprenup.co.uk/api` must both answer 200. Show `pm2 list`.

9. **Hand over.** Tell me what you changed, what is still empty in `.env`, and
   anything still open. Then remind me to:
   - copy `JWT_SECRET` from the development `.env` into Vercel (Preview, branch
     `dev`), since the website needs the same value, and give me the command to
     view it myself;
   - open GitHub → Actions → Backend CI/CD → Run workflow, choose `dev`, and
     check that the deploy turns green.
