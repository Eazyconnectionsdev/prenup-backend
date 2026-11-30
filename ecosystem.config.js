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
    }
  ]
};
