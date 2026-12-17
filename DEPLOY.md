# Deploying Siyawat to a VPS

Target: one small Ubuntu server, Node 22, Caddy for HTTPS, systemd to run it. About 45 minutes the first time.
Run one instance only (the email worker runs inside the process).

## 1. Server basics
```
adduser --system --group --home /opt/siyawat siyawat
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable      # port 3000 stays closed
```
Install Node 22 (Ubuntu's apt Node is older): use NodeSource or `nvm`, then `node -v` must print v22.5 or higher. Install Python 3 and Caddy (`apt install python3 caddy`).

## 2. Get the code and build
```
git clone https://github.com/DipurajThapa/siyawat /opt/siyawat   # then: chown -R siyawat:siyawat /opt/siyawat
cd /opt/siyawat
python3 src/build.py --out dist --index --base-url https://YOUR-DOMAIN
```
`--index` publishes a sitemap and lets search engines in. Only use it for the approved launch (see "Launch gates"). Without `--index` the build stays noindex with `Disallow: /`.

## 3. Settings
```
cp deploy/siyawat.env.example /etc/siyawat.env && chmod 600 /etc/siyawat.env
openssl rand -base64 36        # run three times: TOKEN_SECRET, ADMIN_SECRET, BACKUP_PASSPHRASE
nano /etc/siyawat.env
set -a; . /etc/siyawat.env; set +a; node tools/check-env.mjs      # must print "ready"
```
The server also refuses to start in production if the settings are unsafe, and says why. Keep BACKUP_PASSPHRASE in your password manager as well: without it a backup cannot be restored.

## 4. Run it
```
cp deploy/siyawat.service deploy/siyawat-backup.service deploy/siyawat-backup.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now siyawat siyawat-backup.timer
journalctl -u siyawat -f              # logs (journald rotates them; cap with SystemMaxUse in /etc/systemd/journald.conf)
```
Data lives in `/var/lib/siyawat` (mode 700, owned by the service user).

## 5. HTTPS
Edit `deploy/Caddyfile` with your domain, copy it to `/etc/caddy/Caddyfile`, `systemctl reload caddy`. Caddy gets the certificate itself. Point the domain's DNS A record at the server first. If you use nginx instead, you must send `proxy_set_header Host $host;` and `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, and keep `TRUSTED_HOPS=1`. If Cloudflare sits in front as well, set `TRUSTED_HOPS=2`.

## 6. Check it
```
curl https://YOUR-DOMAIN/healthz     # {"ok":true}
curl https://YOUR-DOMAIN/readyz      # database, disk, failed-email count, email configured
```
Then open `/admin/`, sign in with ADMIN_SECRET, add a test client, and send a test enquiry from the contact form. Point an uptime monitor (UptimeRobot or similar) at `/readyz`: it returns 503 when something needs attention.

Optional, strongly advised: allow `/admin/` and `/api/owner/` only from your own IP in Caddy, or put basic auth in front.

## 7. Backups
`siyawat-backup.timer` runs daily at 02:30. Each run writes an encrypted copy of the main database and every client database to `/var/lib/siyawat/backups/<timestamp>/`, checks each copy, and keeps the last 14 runs (BACKUP_KEEP).
Run one now: `sudo -u siyawat env $(cat /etc/siyawat.env | xargs) node tools/backup.mjs /var/lib/siyawat/backups`.

## 8. Restore (test this once before you rely on it)
```
systemctl stop siyawat
set -a; . /etc/siyawat.env; set +a
node tools/restore.mjs /var/lib/siyawat/backups/<timestamp> /var/lib/siyawat
chown -R siyawat:siyawat /var/lib/siyawat && systemctl start siyawat
```
Current files are moved to `pre-restore-<time>/`, never deleted. Restoring a single client means putting back that client's file only.

## 9. Off-server copy
A backup on the same disk is not a backup. Install `rclone`, configure a remote (S3, Backblaze, Google Drive), then uncomment the `ExecStartPost` line in `siyawat-backup.service`. The files are already encrypted.

## 10. Updating
```
cd /opt/siyawat && sudo -u siyawat git pull && python3 src/build.py --out dist --index --base-url https://YOUR-DOMAIN
node --no-warnings --test tests/*.test.mjs && systemctl restart siyawat
```
Take a backup first. Databases upgrade themselves on start.

## Launch gates only you can clear
1. Legal pages: replace every `[square bracket]` placeholder and get the text approved. They stay noindex until you change that in `src/build.py`.
2. Real domain, and a business email address for MAIL_FROM and OWNER_EMAIL (Gmail works with an app password, but a domain address is better for deliverability: set SPF, DKIM and DMARC).
3. Registered address in MAILING_ADDRESS, and the correct Arabic company name from the trade licence.
4. Confirm the India phone number should be public.
5. Booking confirms instantly with no email check, so a determined person could fill slots with fake bookings. Limits slow this down. The full fix is email-confirmed holds plus a CAPTCHA. Decide before heavy promotion.
