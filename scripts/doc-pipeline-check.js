#!/usr/bin/env node
/**
 * Document-generation self-check.
 *
 * Runs the real agreement pipeline — docx build, docx -> html, html -> PDF —
 * one stage at a time and prints PASS/FAIL per stage. The point is that
 * "document generation is broken on the server" is four different bugs, and
 * this says which one it is without needing a case, a login or S3.
 *
 *   node scripts/doc-pipeline-check.js             # needs a build (dist/)
 *   node scripts/doc-pipeline-check.js --out /tmp  # where to drop the files
 *
 * Exit code is 0 only if every stage passed, so it can gate a deploy.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const argOut = process.argv.indexOf('--out');
const OUT = argOut > -1 ? process.argv[argOut + 1] : os.tmpdir();
const DIST = path.join(__dirname, '..', 'dist');

let failures = 0;

function stage(name) {
  const started = Date.now();
  return function done(ok, info) {
    if (!ok) failures++;
    const ms = String(Date.now() - started).padStart(6);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(32)} ${ms}ms  ${info || ''}`);
  };
}

function hint(lines) {
  for (const line of lines) console.log(`        ${line}`);
}

function firstLine(err) {
  return String((err && err.message) || err).split('\n')[0];
}

function printEnvironment() {
  console.log('--- environment -------------------------------------------');
  console.log('node                     :', process.version);
  console.log('platform                 :', `${process.platform} ${process.arch}`);
  console.log(
    'user                     :',
    os.userInfo().username,
    typeof process.getuid === 'function' ? `(uid ${process.getuid()})` : '',
  );
  console.log('HOME                     :', process.env.HOME || process.env.USERPROFILE || '(UNSET)');
  console.log('NODE_ENV                 :', process.env.NODE_ENV || '(unset)');
  console.log('PUPPETEER_CACHE_DIR      :', process.env.PUPPETEER_CACHE_DIR || '(unset)');
  console.log('PUPPETEER_EXECUTABLE_PATH:', process.env.PUPPETEER_EXECUTABLE_PATH || '(unset)');
  console.log('PDF_TIMEOUT_MS           :', process.env.PDF_TIMEOUT_MS || '(unset -> 60000)');
  console.log(
    'free / total memory      :',
    `${(os.freemem() / 1e9).toFixed(2)} GB / ${(os.totalmem() / 1e9).toFixed(2)} GB`,
  );
  console.log('');
}

function checkBuild() {
  const done = stage('0 compiled build present');
  const needed = ['agreement/agreement-document.builder.js', 'agreement/pdf-renderer.js'].map((f) =>
    path.join(DIST, f),
  );
  const missing = needed.filter((f) => !fs.existsSync(f));
  done(missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : 'dist/ ok');
  if (missing.length) {
    hint([
      '-> run `yarn build` first; this script checks the built code, which',
      '   is what the server actually runs.',
    ]);
    return false;
  }
  return true;
}

async function checkChromiumBinary() {
  const done = stage('1 chromium binary on disk');
  try {
    const mod = require('puppeteer');
    // Async since puppeteer 23; awaiting a plain string is harmless, so this
    // reads the path correctly on either version.
    const exe = await (mod.default || mod).executablePath();
    const exists = typeof exe === 'string' && fs.existsSync(exe);
    done(exists, exists ? exe : `${exe}  <-- NOT FOUND`);
    if (!exists) {
      hint([
        '-> Puppeteer resolves Chromium under $HOME/.cache/puppeteer. When the',
        '   app runs as a different user than the one that installed deps',
        '   (pm2 under root vs. deploying as a normal user), the path above is',
        '   empty even though the install itself succeeded. This is the most',
        '   common reason PDFs work locally and not on a server.',
        '   Fix by installing for the runtime user:',
        '     npx puppeteer browsers install chrome',
        '   or by pinning the cache for everyone, in .puppeteerrc.cjs and the',
        '   pm2 env:  PUPPETEER_CACHE_DIR=/var/www/prenup-backend/.cache/puppeteer',
      ]);
    }
    return exists;
  } catch (err) {
    done(false, firstLine(err));
    return false;
  }
}

async function checkChromiumLaunch() {
  const done = stage('2 chromium starts (shared libs)');
  let browser;
  try {
    const mod = require('puppeteer');
    const puppeteer = mod.default || mod;
    browser = await puppeteer.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });
    const version = await browser.version();
    done(true, version);
    return true;
  } catch (err) {
    done(false, firstLine(err));
    const message = String((err && err.message) || '');
    if (/error while loading shared libraries|cannot open shared object/i.test(message)) {
      hint([
        '-> Chromium is on disk but the OS lacks its libraries. A desktop has',
        '   them already, a minimal server image does not. On Debian/Ubuntu:',
        '     sudo apt-get install -y libnss3 libatk1.0-0 libatk-bridge2.0-0 \\',
        '       libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 \\',
        '       libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2',
      ]);
    } else if (/No usable sandbox/i.test(message)) {
      hint(['-> Sandbox refused; --no-sandbox is already passed, so check kernel/container policy.']);
    } else if (/Failed to launch/i.test(message)) {
      hint(['-> Launch failed. Check that /tmp is writable and that memory is not exhausted.']);
    }
    console.log(
      String((err && err.stack) || '')
        .split('\n')
        .slice(0, 6)
        .map((l) => `        ${l}`)
        .join('\n'),
    );
    return false;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
  }
}

async function run() {
  printEnvironment();
  console.log('--- stages ------------------------------------------------');

  if (!checkBuild()) return;
  await checkChromiumBinary();
  const canLaunch = await checkChromiumLaunch();

  // ---- 3. build the docx (pure JS: docx + jszip) ----
  let docx;
  {
    const done = stage('3 build agreement docx');
    try {
      const { buildAgreementDocxBuffer } = require(
        path.join(DIST, 'agreement/agreement-document.builder.js'),
      );
      docx = await buildAgreementDocxBuffer({
        caseId: 'DOC-PIPELINE-CHECK',
        myInformation: {
          fullName: 'Alice Example',
          dateOfBirth: new Date('1990-04-02'),
          annualIncome: 55000,
          ownsProperty: true,
          notes: '',
        },
        partnerInformation: {
          fullName: 'Bob Example',
          dateOfBirth: new Date('1988-11-20'),
          annualIncome: 61000,
          debts: ['Car loan', 'Student loan'],
        },
        jointInformation: { weddingDate: new Date('2026-08-15'), jointAccounts: 2 },
      });
      const isZip = docx.subarray(0, 2).toString() === 'PK';
      fs.writeFileSync(path.join(OUT, 'doc-check.docx'), docx);
      done(isZip && docx.length > 0, `${docx.length} bytes -> ${path.join(OUT, 'doc-check.docx')}`);
    } catch (err) {
      done(false, firstLine(err));
      console.log(String((err && err.stack) || ''));
      return;
    }
  }

  // ---- 4. the track-changes flag the reviewers depend on ----
  {
    const done = stage('4 track changes flag set');
    try {
      const JSZip = require('jszip');
      const zip = await JSZip.loadAsync(docx);
      const settings = await zip.file('word/settings.xml').async('string');
      const present = settings.includes('<w:trackRevisions');
      done(present, present ? 'w:trackRevisions present' : 'w:trackRevisions MISSING');
    } catch (err) {
      done(false, firstLine(err));
    }
  }

  // ---- 5. docx -> html ----
  let html;
  {
    const done = stage('5 docx -> html (mammoth)');
    try {
      const mammoth = require('mammoth');
      const result = await mammoth.convertToHtml(
        { buffer: docx },
        { styleMap: ["p[style-name='Title'] => h1.doc-title:fresh"] },
      );
      html = result.value;
      const titled = html.includes('doc-title');
      done(
        !!html && titled,
        `${html.length} chars, doc-title=${titled}, ${(result.messages || []).length} mammoth messages`,
      );
      if (!titled) {
        hint(['-> the Title style map did not apply; the PDF loses its heading styling.']);
      }
    } catch (err) {
      done(false, firstLine(err));
      return;
    }
  }

  // ---- 6 / 7 / 8. html -> pdf through the real renderer ----
  if (!canLaunch) {
    failures++;
    console.log('SKIP  6 html -> pdf (puppeteer)          chromium cannot launch (see above)');
    console.log('      The docx stages above passing while this fails is exactly the');
    console.log('      production symptom: a version row is still written, pdfUrl is null.');
  } else {
    const { renderHtmlToPdf, closePdfRenderer } = require(
      path.join(DIST, 'agreement/pdf-renderer.js'),
    );
    try {
      {
        const done = stage('6 html -> pdf (puppeteer)');
        try {
          const pdf = await renderHtmlToPdf(`<html><body>${html}</body></html>`);
          const magic = pdf.subarray(0, 5).toString();
          fs.writeFileSync(path.join(OUT, 'doc-check.pdf'), pdf);
          done(
            magic === '%PDF-' && pdf.length > 1000,
            `${pdf.length} bytes, magic=${magic} -> ${path.join(OUT, 'doc-check.pdf')}`,
          );
        } catch (err) {
          done(false, firstLine(err));
          console.log(
            String((err && err.stack) || '')
              .split('\n')
              .slice(0, 8)
              .map((l) => `        ${l}`)
              .join('\n'),
          );
        }
      }

      {
        const done = stage('7 browser reused on 2nd render');
        try {
          const started = Date.now();
          const pdf = await renderHtmlToPdf('<html><body><h1>second render</h1></body></html>');
          const ms = Date.now() - started;
          done(
            pdf.subarray(0, 5).toString() === '%PDF-',
            `${pdf.length} bytes in ${ms}ms (should be well under stage 6)`,
          );
        } catch (err) {
          done(false, firstLine(err));
        }
      }

      {
        const done = stage('8 survives a failing render');
        try {
          await renderHtmlToPdf(null);
          done(false, 'a null render was expected to throw but did not');
        } catch (expected) {
          try {
            const pdf = await renderHtmlToPdf('<html><body>after a failure</body></html>');
            done(
              pdf.subarray(0, 5).toString() === '%PDF-',
              `recovered; the queue survived "${firstLine(expected)}"`,
            );
          } catch (err) {
            done(false, `renderer stuck after one failure: ${firstLine(err)}`);
          }
        }
      }
    } finally {
      await closePdfRenderer();
    }
  }

  console.log('');
  console.log(
    failures === 0
      ? 'RESULT: document generation is healthy on this host.'
      : `RESULT: ${failures} stage(s) failed — see the hints above.`,
  );
}

run().then(
  () => process.exit(failures === 0 ? 0 : 1),
  (err) => {
    console.error('\nself-check crashed:', (err && err.stack) || err);
    process.exit(1);
  },
);
