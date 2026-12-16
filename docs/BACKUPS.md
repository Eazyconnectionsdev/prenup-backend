# Database backups

The API backs up its whole database: on a schedule, and from **Admin ->
Backups -> Back up now**. Code: `src/backups`.

How often they run (Sunday 02:00 UTC, daily 02:00 UTC, or off) and how many
are kept are set on the same page; there is nothing to put in `.env`. Until
someone changes them: weekly in production, off elsewhere, keeping 4. Backups
and these settings are in `backups/` in the app folder.

- A backup is read back and checked before any old one is removed.
- If it has less than half the records of the one before, nothing is removed.
- A failure shows on the Backups page and under Admin -> Internal Errors.
- A backup missed while the API was down is made within an hour or so of its
  return.
- Only the database is included. Uploaded files and agreements are in S3: turn
  on versioning for that bucket.
- The files hold all client data and are not encrypted. Delete any copy made
  for a test or a download once it is no longer needed.

## Downloading

**Admin -> Backups -> Download** saves one backup as a ZIP. The admin enters
their password each time; five wrong ones stop that admin for 15 minutes. Each
download is in the security log as "Downloaded a database backup", with who,
when and which one. Unzip it to get the backup folder used below. Backups over
4 GB have to be copied from the server instead.

## Restoring

Needs MongoDB Database Tools (`mongorestore`). On the server each backup is a folder such as
`/var/www/prenup-backend/backups/backup-2026-12-20T02-00-00Z`, holding one
folder named after the database.

**Check a backup** by restoring it under another name, on a test server:

```bash
mongorestore --gzip --uri="mongodb://127.0.0.1:27017" \
  --nsFrom="PrenupApp_DB_Prod.*" --nsTo="restore_test.*" <backup folder>
```

**Recover production.** This replaces the live data, so anything saved after
the backup is lost. Make a new backup first if the database can still be read,
and stop the API (`pm2 stop prenup-backend`) while it runs:

```bash
mongorestore --gzip --drop --uri="<MONGODB_URI>" \
  --nsInclude="PrenupApp_DB_Prod.*" <backup folder>
pm2 start prenup-backend
```
