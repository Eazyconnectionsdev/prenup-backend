# Server setup prompt (for Claude on the server)

Open the server in VS Code (Remote - SSH) with the Claude extension, start a
new conversation, and paste everything below the line. Claude does the server
side of `DEPLOYMENT.md` and stops to ask before anything risky.

---

You are on the production Ubuntu server of the Prenup backend (NestJS +
MongoDB). The app is live and serving real users. I am setting up CI/CD: on
every push to `main`, GitHub Actions will SSH into this server as one Linux
user and pipe `scripts/deploy.sh` from the repo into `bash -s -- <commit-sha>`.
That script, in `/var/www/prenup-backend`: refuses to run over uncommitted
changes or on a branch other than `main`, does `git fetch` + fast-forward to
the commit, `yarn install --frozen-lockfile`, `yarn build` (keeping the old
`dist` as `dist.prev`), runs `scripts/doc-pipeline-check.js` (Chromium/PDF
self-check), then `pm2 startOrReload ecosystem.config.js --only prenup-backend
--update-env` + `pm2 save`, health-checks `http://127.0.0.1:5000/api`, and
rolls back if anything fails. `bash scripts/deploy.sh --check` reports whether
the server is ready and changes nothing. `docs/DEPLOYMENT.md` and
`docs/DOCUMENT_GENERATION_RUNBOOK.md` in the repo describe it.

Your job is to get this server ready for that, then give me the values for the
GitHub secrets.

## Rules

- Production is live. Do not stop, restart, reload or delete the pm2 app, and
  do not run a real deploy, unless I say so. `deploy.sh --check` is safe.
- Never discard anything on the server (uncommitted changes, local commits,
  files) without showing me what it is and getting my OK. Back it up first.
- Ask me before: `apt-get install`, `chown`/`chmod` on the app directory,
  changing sshd, the firewall, nginx, or users, and switching which user runs
  pm2.
- Never print or open `.env`, or any private key, in this chat. Checking that
  a file exists is fine. When I need to copy a private key, give me the
  command to run myself.
- Use `sudo` only where it is needed, and say why.
- Report each step's findings briefly as you go.

## Steps

1. **Find out how it runs today.** Which Linux user owns the pm2 daemon that
   runs `prenup-backend` (pm2 is per user: check `ps -eo user,pid,cmd | grep -i
   pm2`, then `pm2 list` as that user). How node, yarn and pm2 are installed
   for that user (nvm or system) and their versions (`node -v` matters: tell
   me so I can match `NODE_VERSION` in the workflow). Owner of
   `/var/www/prenup-backend` and its files, including `node_modules`, `dist`,
   `.cache`, `logs`. Free disk and memory. Whether pm2 is set to start on boot
   for that user (`systemctl status pm2-<user>`).

2. **Pick the deploy user.** It must be the user that owns that pm2 daemon,
   since the deploy reloads the app through it. If that user is `root`, stop
   and explain the options to me (keep root, or move the app to a dedicated
   `deploy` user, which means a short planned restart). Do not move it on
   your own.

3. **Make the checkout deployable.** In `/var/www/prenup-backend`, as the
   deploy user: show the remote URL, branch, `git status`, and any commits not
   on `origin/main`. The goal is: on `main`, no uncommitted changes to tracked
   files, and `origin/main` reachable by fast-forward. If there are local
   changes or commits, back them up (a branch like `server-backup-<date>` plus
   a patch file in the deploy user's home), show me what they are, and wait
   for my decision before resetting anything. Make sure the deploy user can
   write to every tracked file, `node_modules`, `dist` and `.cache`; if not,
   tell me the `chown` you would run.

4. **Give the server read-only access to GitHub.** Test
   `GIT_TERMINAL_PROMPT=0 git fetch origin main` as the deploy user. If it
   needs a password, or works only because a personal token is stored in the
   remote URL or a credential file (tell me if so), set up a deploy key
   instead: `ssh-keygen -t ed25519 -N "" -C "prenup-backend server (read-only)"
   -f ~/.ssh/prenup_backend_github`, a `~/.ssh/config` entry `Host
   github-prenup-backend` with `HostName github.com`, `User git`, that
   `IdentityFile` and `IdentitiesOnly yes`, GitHub's host key in
   `~/.ssh/known_hosts` (check the fingerprint matches GitHub's published
   ed25519 key, `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU`), and
   the remote set to
   `git@github-prenup-backend:Eazyconnectionsdev/prenup-backend.git`. Show me
   the public key. I will add it under the repo's Settings → Deploy keys with
   write access off. Wait for me, then test the fetch again.

5. **Create the key GitHub Actions logs in with.** As the deploy user:
   `ssh-keygen -t ed25519 -N "" -C "github-actions deploy" -f
   ~/.ssh/github_actions_deploy`, and append the `.pub` to
   `~/.ssh/authorized_keys` (create it with mode 600, `~/.ssh` 700). Do not
   print the private key. Check sshd allows public-key login for this user
   (`sudo sshd -T | grep -E "^(port|pubkeyauthentication|passwordauthentication|allowusers|allowgroups)"`)
   and find the SSH port.

6. **Get `scripts/deploy.sh`.** It may not be merged to `main` yet. After
   `git fetch origin`, find the newest commit on any branch that has it:
   `git log --all -1 --format=%H -- scripts/deploy.sh`, and write it to
   `/tmp/deploy.sh` with `git show <sha>:scripts/deploy.sh > /tmp/deploy.sh`.
   Do not check that branch out on the server.

7. **Test the login the way GitHub will.** From the server to itself, with the
   new key and a non-interactive shell, run the readiness check:
   `ssh -i ~/.ssh/github_actions_deploy -p <port> -o BatchMode=yes -o
   StrictHostKeyChecking=accept-new <deploy-user>@127.0.0.1 'bash -s --
   --check' < /tmp/deploy.sh`. Fix every `PROBLEM` it lists. Ask me first
   where the rules above say to. A common one is node, yarn or pm2 missing
   from PATH in a non-interactive shell: the script already loads
   `~/.nvm/nvm.sh` and adds `/usr/local/bin` and `~/.yarn/bin`, so find where
   the binaries really are. Repeat until it prints `Ready to deploy.`

8. **PDF generation.** As the deploy user, in the app directory, run
   `node scripts/doc-pipeline-check.js` (it uses the existing `dist`). If a
   stage fails, follow `docs/DOCUMENT_GENERATION_RUNBOOK.md`: Chromium into
   `.cache/puppeteer` with `npx puppeteer browsers install chrome`, the
   shared libraries, and the Carlito/Caladea fonts. Ask me before the
   `apt-get` lines.

9. **Survive a reboot.** If pm2 is not already started on boot for the deploy
   user, show me the `pm2 startup` command it prints. I will approve, then you
   run it and `pm2 save`.

10. **Firewall.** Report how SSH is exposed (`sudo ufw status verbose`, and
    note if this is a cloud server where a security group may also apply).
    GitHub-hosted runners connect from changing IPs, so SSH must accept
    connections from the internet on that port (key-only login). Do not
    change anything here; tell me what you found.

11. **Hand over.** Give me:
    - `DEPLOY_HOST`: the server's public IP or DNS name (ask me which name I
      want if there is a DNS name),
    - `DEPLOY_PORT`: the SSH port (or "leave unset" if it is 22),
    - `DEPLOY_USER`: the deploy user,
    - `DEPLOY_KNOWN_HOSTS`: one line per key in `/etc/ssh/ssh_host_*_key.pub`,
      each as `<host> <type> <key>`, or `[<host>]:<port> <type> <key>` when the
      port is not 22, using exactly the host I will put in `DEPLOY_HOST`,
    - for `DEPLOY_SSH_KEY`: the command I run myself to display
      `~/.ssh/github_actions_deploy`, so I can paste the whole file into the
      secret.
    After I confirm the secret is saved, delete the private key file
    `~/.ssh/github_actions_deploy` from the server (the `.pub` line stays in
    `authorized_keys`). Finish with a short summary: what you changed, what you
    backed up and where, the node version, and anything still open.
