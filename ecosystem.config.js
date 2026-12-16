module.exports = {
  apps: [
    {
      name: "prenup-backend",
      script: "dist/main.js",
      cwd: "/var/www/prenup-backend",
      instances: 1,
      exec_mode: "fork",
      watch: false,

      // Named files instead of pm2's defaults under ~/.pm2/logs, which live in
      // the HOME of whoever started the daemon and are easy to lose track of.
      // The app's own crash log sits beside these at logs/crash.log.
      error_file: "/var/www/prenup-backend/logs/pm2-error.log",
      out_file: "/var/www/prenup-backend/logs/pm2-out.log",
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      time: true,

      // A PDF render holds a Chromium process next to Node. Restarting at a
      // threshold we choose produces a logged restart; waiting for the kernel
      // OOM killer produces a SIGKILL, which logs nothing at all.
      max_memory_restart: "700M",

      // Long enough for the SIGTERM hook to close Chromium (its own deadline
      // is 8s) before pm2 escalates to SIGKILL.
      kill_timeout: 12000,

      // Do not let a process that dies on startup spin in a restart loop; stop
      // after 10 tries so the failure stays visible in `pm2 list`.
      min_uptime: 10000,
      max_restarts: 10,
      restart_delay: 2000,

      env: {
        NODE_ENV: "production",
        PORT: 5000,
        HOST: "127.0.0.1",
        // Must match .puppeteerrc.cjs, and must be the path the browser was
        // installed into. Set here so the value does not depend on the HOME of
        // whichever user started the pm2 daemon.
        PUPPETEER_CACHE_DIR: "/var/www/prenup-backend/.cache/puppeteer",
        CRASH_LOG_PATH: "/var/www/prenup-backend/logs/crash.log",
      }
    },

    // The development API (branch dev, api-dev.letsprenup.co.uk): a second
    // checkout on the same server with its own folder, port, .env and logs.
    // Always start one app by name (--only), never this whole file, so that
    // working on one never restarts the other.
    {
      name: "prenup-backend-dev",
      script: "dist/main.js",
      cwd: "/var/www/prenup-backend-dev",
      instances: 1,
      exec_mode: "fork",
      watch: false,

      error_file: "/var/www/prenup-backend-dev/logs/pm2-error.log",
      out_file: "/var/www/prenup-backend-dev/logs/pm2-out.log",
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      time: true,

      // Lower than production's, which shares this server's memory.
      max_memory_restart: "500M",
      kill_timeout: 12000,
      min_uptime: 10000,
      max_restarts: 10,
      restart_delay: 2000,

      env: {
        // "production" here too: it is what makes the login cookie Secure.
        // SENTRY_ENVIRONMENT tells the two apart in Sentry.
        NODE_ENV: "production",
        SENTRY_ENVIRONMENT: "development",
        PORT: 5100,
        HOST: "127.0.0.1",
        PUPPETEER_CACHE_DIR: "/var/www/prenup-backend-dev/.cache/puppeteer",
        CRASH_LOG_PATH: "/var/www/prenup-backend-dev/logs/crash.log",
      }
    }
  ]
};
