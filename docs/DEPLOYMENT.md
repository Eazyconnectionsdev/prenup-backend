# Deployment (CI/CD with pm2)

The backend runs on the Ubuntu server under pm2, from the git checkout at
`/var/www/prenup-backend` (`ecosystem.config.js`, app `prenup-backend`,
`127.0.0.1:5000`). GitHub Actions builds every change and deploys `main`. The `dev` branch
deploys to a second, separate copy on the same server: see "Production and
development" below.

## What happens

| When | Workflow job | What it does |
|------|--------------|--------------|
| A pull request is opened or updated | `Install and build` | `yarn install --frozen-lockfile` and `yarn build`. A red check means the PR would break the server build. |
| A PR is merged (push to `main`) | `Install and build`, then `Deploy to production (pm2)` | Builds again, then SSHes to the server and runs `scripts/deploy.sh` for that commit. |
| **Actions → Backend CI/CD → Run workflow** on `main` | same as above | Redeploys the tip of `main` (rebuild and reload). |

`scripts/deploy.sh` on the server, as the user that owns pm2:

1. Refuses to run if the checkout is not on `main` or has uncommitted changes
   to tracked files, or if another deploy is running.
2. `git fetch`, then fast-forwards to the commit. It never goes backwards: an
   older commit than the one running is a no-op.
3. `yarn install --frozen-lockfile` (also fetches Chromium into
   `.cache/puppeteer` when puppeteer changes).
4. Keeps the running build as `dist.prev`, then `yarn build`.
5. Runs `scripts/doc-pipeline-check.js` (see
   `DOCUMENT_GENERATION_RUNBOOK.md`). A failure is a warning by default; set
   `DOC_CHECK=strict` to block the deploy, or `off` to skip it.
6. `pm2 startOrReload ecosystem.config.js --only prenup-backend --update-env`
   and `pm2 save`.
7. Waits for `http://127.0.0.1:5000/api` to answer, and to still answer 12
   seconds later (pm2 restarts a process that dies within 10 seconds).

If install or build fails, the code and `dist/` are put back and the running
app is never touched. If the new version does not come up healthy, the previous
commit and its `dist/` are restored and reloaded. Either way the job fails and
its log shows why.

The server's `.env`, `logs/` and `.cache/` are not in git and are never touched.

## Production and development

| | Production | Development |
|---|---|---|
| Branch | `main` | `dev` |
| Address | `https://api.letsprenup.co.uk/api` | `https://api-dev.letsprenup.co.uk/api` |
| Folder | `/var/www/prenup-backend` | `/var/www/prenup-backend-dev` |
| pm2 app | `prenup-backend` | `prenup-backend-dev` |
| Port | 5000 | 5100 |
| GitHub Environment | `production` | `development` |

Work goes: feature branch -> PR to `dev` -> test -> PR from `dev` to `main`.
A push to either branch deploys only that environment. An urgent fix branches
from `main`, and `main` is then merged back into `dev`.

Each folder has its own `.env`. Development must have its own database, S3
bucket, `JWT_SECRET` and Stripe test keys. Both use the same server and the
same `DEPLOY_*` repository secrets. To set up the development side, follow
`DEV_SERVER_SETUP_PROMPT.md`.

The manual commands below are for production. For development, set `APP_DIR`,
`APP_NAME`, `BRANCH` and `HEALTH_URL` as shown at the top of
`scripts/deploy.sh`.

## One-time setup

Server side (deploy user, SSH key, read access to GitHub, pm2 on boot,
Chromium): follow `SERVER_SETUP_PROMPT.md`. It ends with the values for the
secrets below.

GitHub: **Settings → Secrets and variables → Actions → New repository secret**

| Secret | Value |
|--------|-------|
| `DEPLOY_HOST` | Server IP or hostname |
| `DEPLOY_PORT` | SSH port; leave unset for 22 |
| `DEPLOY_USER` | The Linux user that runs pm2 for `prenup-backend` |
| `DEPLOY_SSH_KEY` | Private key (whole file, including the `BEGIN`/`END` lines) whose public key is in that user's `~/.ssh/authorized_keys` |
| `DEPLOY_KNOWN_HOSTS` | The server's host key lines, so the runner only connects to this server |

Optional: under **Settings → Environments → production** add required
reviewers, so every deploy waits for an approval click.

The server's SSH port must accept connections from GitHub-hosted runners. If
the firewall only allows known IPs, deploys will time out at the SSH step.

## Checking the server

```bash
cd /var/www/prenup-backend
bash scripts/deploy.sh --check
```

Lists each requirement as `OK` or `PROBLEM` and changes nothing.

## Deploying by hand

```bash
cd /var/www/prenup-backend
bash scripts/deploy.sh            # tip of origin/main
bash scripts/deploy.sh <sha>      # a specific commit on main
```

## Rolling back

The normal way is to revert the bad commit on `main` (a revert PR); merging it
deploys the previous code.

In an emergency, on the server as the pm2 user:

```bash
cd /var/www/prenup-backend
git reset --hard <last-good-sha>          # a commit on main
yarn install --frozen-lockfile && yarn build
pm2 reload ecosystem.config.js --only prenup-backend --update-env
```

The next push to `main` deploys forward from there.

## When a deploy fails

| Job log says | Cause |
|--------------|-------|
| `Missing repository secrets` | A secret from the table above is not set. |
| `Host key verification failed` | `DEPLOY_KNOWN_HOSTS` does not match the server (rebuilt server, or wrong host). |
| `Permission denied (publickey)` | `DEPLOY_SSH_KEY` is not authorised for `DEPLOY_USER`. |
| `Connection timed out` | The firewall blocks GitHub runners on the SSH port. |
| `... is not on PATH ...` | node, yarn or pm2 are not available to that user in a non-interactive shell. |
| `uncommitted changes` | Someone edited files on the server. Commit them to git properly, then `git checkout -- <file>` on the server. |
| `git fetch ... fails` | The server lost read access to the GitHub repo (deploy key removed). |
| `did not come up healthy` | The new build crashes on start; the log shows the last pm2 log lines. The previous version is running again. |
