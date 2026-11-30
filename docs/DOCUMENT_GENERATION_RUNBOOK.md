# Document generation: why it works locally and not on the server

## The pipeline

Generating an agreement version runs four steps, in `src/agreement/`:

| # | Step | Code | Needs |
|---|------|------|-------|
| 1 | Build the `.docx` | `agreement-document.builder.ts` (`docx` + `jszip`) | nothing but Node |
| 2 | Upload the `.docx` to S3 | `agreement.service.ts` → `s3.service.ts` | S3 credentials |
| 3 | `.docx` → HTML | `agreement.service.ts` (`mammoth`) | nothing but Node |
| 4 | HTML → PDF | `pdf-renderer.ts` (`puppeteer`) | **a working Chromium on the host** |

Only step 4 depends on anything outside Node, and it is the only step that
behaves differently on a laptop than on a server. Steps 1 and 3 are pure
JavaScript: if they work locally they work anywhere.

Step 4 failing is also **silent by design**. In `uploadDocxAndPdf()` the PDF is
wrapped in its own `try/catch`, because the `.docx` is the master file and a
missing preview should not fail the request. The version row is still written,
with `pdfS3Key` and `pdfUrl` set to `null`. So "document generation stopped
working in production" and "Chromium cannot start in production" look identical
from the outside — the only visible difference is a missing PDF preview.

## Run the self-check

```bash
cd /var/www/prenup-backend
yarn build                     # the check runs the built code, as the server does
node scripts/doc-pipeline-check.js
```

It runs every stage above against a synthetic case — no login, no database, no
S3 — and prints PASS/FAIL per stage, so the failure lands on one line. Run it
**as the user pm2 runs the app as**, because that is the whole point:

```bash
sudo -u <pm2-user> node scripts/doc-pipeline-check.js
```

Exit code is 0 only if every stage passes, so it can gate a deploy.

## The three things that break step 4 on a server

### 1. Chromium is not on disk for the user running the app (most likely)

Puppeteer caches Chromium under `$HOME/.cache/puppeteer`. The path therefore
depends on **who is asking**. Locally, install and run are the same user, so it
always resolves. On the server they are often not: dependencies installed as a
deploy user, pm2 running the app as root with `HOME=/root`, or pm2 resurrected
by systemd with a different environment again. The install succeeded, the app
starts, and every render fails with `Could not find Chrome`.

This repo now pins the cache into the project in `.puppeteerrc.cjs`, so install
and runtime agree regardless of user. After pulling that change the browser has
to be installed once into the new location:

```bash
cd /var/www/prenup-backend
npx puppeteer browsers install chrome
ls .cache/puppeteer/chrome        # expect a version directory
```

Also check the install was not skipped altogether — `--production`,
`--ignore-scripts`, or a cached `node_modules` restored from elsewhere all skip
the download that normally happens on `yarn install`.

### 2. Chromium is on disk but the OS lacks its shared libraries

A desktop has them; a minimal Ubuntu/Debian server image does not. The error is
`error while loading shared libraries: libnss3.so` or similar. Stage 2 of the
self-check reports this with the install line to run:

```bash
sudo apt-get install -y libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
  libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
  libgbm1 libpango-1.0-0 libcairo2 libasound2
```

### 3. Memory

Each render holds a Chromium process alongside Node. On a small box the kernel
OOM killer takes out the Node process, which is a `SIGKILL` — no handler runs
and nothing is written to any log. `ecosystem.config.js` now sets
`max_memory_restart: "700M"` so pm2 restarts at a threshold we chose, which is
logged, rather than waiting for a kill that is not.

To confirm an OOM kill after the fact:

```bash
dmesg -T | grep -i -E "killed process|out of memory"
```

The renderer already mitigates the usual causes: one browser is shared and
reused rather than launched per request, renders are serialized, and pages are
always closed.

### Not a break, but a difference: fonts

`THEME` asks for Cambria and Calibri. Those are Microsoft fonts, present on a
Windows or Mac dev machine and absent from a stock Linux server, so a PDF
rendered on the server silently falls back to Chromium's defaults and does not
match a locally rendered one. The `.docx` is unaffected — Word substitutes on
the reader's machine. If the PDFs need to match, install the metric-compatible
substitutes:

```bash
sudo apt-get install -y fonts-crosextra-carlito fonts-crosextra-caladea
```

Carlito matches Calibri and Caladea matches Cambria, both metric-for-metric, so
line breaks and page counts stay put.

## Crash logging

`src/common/crash-logger.ts` appends every fatal event to `logs/crash.log`
(override with `CRASH_LOG_PATH`), synchronously, with the stack and the memory
in use at the time. It records:

- `uncaughtException` and `unhandledRejection` — logged; the process keeps
  serving, which is deliberate, so one bad request cannot take down the API.
  Set `EXIT_ON_UNCAUGHT=true` to get Node's exit-and-restart behaviour back.
- `SIGTERM` / `SIGINT` — logged, then Chromium is closed before exit.
- bootstrap failure — previously this exited with only stdout to say why, which
  made a restart loop hard to read.
- **a previous run that left no exit record.** Each handled exit writes
  `logs/.last-shutdown-clean`. If a run starts and that marker is absent, the
  previous process was killed rather than stopped, and the log says so along
  with what to check. This is the only trace an OOM kill leaves.

pm2's own stdout/stderr go to `logs/pm2-out.log` and `logs/pm2-error.log`
instead of the default `~/.pm2/logs`, which live in the HOME of whoever started
the daemon.

```bash
tail -50 /var/www/prenup-backend/logs/crash.log
```

## Note

`libreoffice-convert` is in `package.json` but is not imported anywhere; the
PDF path is mammoth + puppeteer. It can be removed.
