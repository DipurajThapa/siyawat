# Production runbook

## Release gate

Use a clean release directory for each version. Keep the previous release for rollback. The included templates assume one Linux host, a local persistent disk, systemd, Caddy and Node 24.12+ at /usr/bin/node. Adjust paths for the chosen host. Multiple app processes on the same database are outside this deployment model.

1. Run the checks in the root README. GitHub Actions runs the build and Node suites on Linux and Windows and browser checks on Linux. It has no deployment credentials.
2. Export a fresh review copy with `python3 src/build.py --export-policies policies.review.json`. This command refuses to overwrite an existing file. Obtain final text for all six policies. Keep each entry as a list of heading and paragraph pairs. Resolve bracketed text, unfinished sections, processor information, retention and all contacts. Confirm commercial terms, owner details, booking hours and the reply commitment separately.
3. Supply the approved JSON from outside the public tree. In the build environment set BASE_URL to the canonical lowercase HTTPS origin, POLICY_FILE to the approved JSON path and POLICIES_APPROVED=1 only after review. Run `npm run build:production`. A failed build must never be promoted. The approval flag records an operator decision. Automated text checks cannot establish legal approval.
4. Install the release under /opt/siyawat/releases/ and point /opt/siyawat/current at it. Do not rebuild in the active directory. Keep only generated pages and assets in dist-production/.

## Hosting

- Create an unprivileged siyawat user and group. Give it read access to the release and write access to /var/lib/siyawat and /var/backups/siyawat. Use persistent local storage. Set both data directories to mode 0700. Monitor free space.
- Place private copies of server.env.example and backup.env.example in /etc/siyawat as server.env and backup.env, owned by root with mode 0600. Use a secret manager. Generate TOKEN_SECRET, ADMIN_SECRET and BACKUP_KEY independently using a cryptographic random generator. Use 32 random bytes encoded as 64 hex characters per value. Store the backup key separately from snapshots and keep it available for recovery. Keep the token secret stable across releases to preserve signed links.
- Set the production origin, verified sender, owner mailbox, postal address and Resend key. Alternatively set EMAIL_MODE=smtp and provide SMTP_HOST, SMTP_PORT=465, SMTP_SECURE=1, SMTP_USER and SMTP_PASS for implicit TLS. Leave MEETING_URL empty to offer phone calls only. WhatsApp, campaigns and sequences default to disabled. Set a dedicated WEBHOOK_SECRET if enabling a lead webhook.
- Install the service and timer files in /etc/systemd/system. Run `systemctl daemon-reload` then `systemctl enable --now siyawat.service siyawat-backup.timer`. Check both units and run the backup service manually before release. Confirm the disk is mounted before starting the app. A missing main database starts a fresh installation.
- Configure the Caddy service with SIYAWAT_DOMAIN set to the host name only. Merge the supplied site block into its configuration, validate it and reload. Point DNS to this host when approved. Keep the Node listener on loopback behind the proxy. Only use TRUST_PROXY=1 with a trusted proxy.

## Verification and alerting

Keep traffic restricted during acceptance testing. Use controlled addresses. Verify HTTPS, the expected canonical origin, sitemap, policy text and direct navigation. Confirm that /book/confirmed/ stays out of the sitemap. Test enquiry receipt, owner alerts, booking invitations, rescheduling, cancellation, reminders, opt-in and unsubscribe in real inboxes. Confirm the owner can sign in and see a test workspace. Remove synthetic records before launch.

Monitor /healthz externally for process and database availability and /readyz for delivery and scheduler issues. Alert on persistent non-200 results. Allow time for the first worker tick. Readiness fails for a worker silent for three minutes, mail queued or sending ten minutes late, three queued delivery failures or a terminal failure within 24 hours. It cannot verify inbox placement. Check the service journal, provider dashboard and authenticated /api/admin/stats. Route alerts independently of the application mail provider. Monitor the daily timer and alert if no complete snapshot arrives within 26 hours.

## Backup and recovery

The timer runs daily at 02:00 Dubai time. Supply DATABASE_PATH, BACKUP_DIR and BACKUP_KEY to the backup process. Run `npm run backup` or `npm run backup -- /path/to/new-snapshot`. A snapshot directory contains authenticated encrypted files, their metadata and a batch identifier. Copy the complete directory to separate storage. Exclude partial directories. Configure retention with the owner. A scheduled local copy alone cannot recover a lost host.

Each SQLite file is captured consistently with VACUUM INTO. The files are captured sequentially. Pause writes for a single cross-database recovery point, especially before upgrades. Use a private temporary volume with room for the largest unencrypted database. Verify off-host recovery on a clean host with the same BACKUP_KEY using `npm run restore -- /path/to/snapshot /path/to/new-directory`. The destination must be absent and its parent must exist. The restored main file is siyawat.sqlite with a sibling clients directory. Validate a lead, appointment, contact, post and KPI in isolation with email and webhooks disabled. Review pending deliveries before reconnecting mail.

## Rollback and incident response

If acceptance fails, keep the site private. For a live incident, restrict traffic, stop the service when writes or delivery may compound the issue, preserve logs and take a snapshot. Notify the designated owner through the agreed incident channel. Repoint current to the previous release if its schema is compatible. Otherwise restore a verified snapshot to a new location and reconcile later writes before switching both database paths. Restart, repeat the probes and verify data and pending mail before reopening traffic. Record impact, actions and follow-up with the owner.
