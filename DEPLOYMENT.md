# Backend deployment

## Portal and employee workspace upgrade

**For the first upgrade from legacy Finance, complete the cutover below before restarting the API.** The new Finance guard immediately requires an active partner. Reloading first can lock out existing Finance users. The deployment script installs and restarts the checkout it finds. It does not fetch code, build database indexes or apply the roster.

1. Record the current production revisions, back up the database and confirm recovery. Prepare the two reviewed revisions including new files. Keep secrets, private rosters and database dumps outside Git. Stage the new backend checkout with its production environment and run `pnpm install --frozen-lockfile`. Keep the current API serving from its existing checkout until the maintenance window.
2. Confirm the MongoDB target and transaction support. Run `pnpm sync:indexes` and inspect the host, database and proposed indexes. Apply only to the confirmed target as described in **Finance rollout**. Recheck the dry run afterwards.
3. During maintenance, stop old API writers, review the roster and run the paused bootstrap in **Finance rollout**. If the one-time cutover is already complete, preserve the existing roster and mode. A blind apply of the default mode would pause a working deployment.
4. Start the matching backend, check `/api/v1/health` and confirm partner access and non-partner denial before releasing the dashboard. Pushing dashboard `main` triggers automatic deployment. Its deploy script resets the server checkout to `origin/main` and replaces manual tracked edits. Check the dashboard's `API_BASE_URL`, session secrets and pilot switches first. Keep `PORTAL_CLIENT_HOME` and `PORTAL_EMPLOYEE_HOME` off until their pilot groups are ready.
5. Apply the targeted upload and download locations in `weblaud-dashboard/deploy/nginx.conf` before the general dashboard regex. On the API ingress, preserve existing headers and upstream routing. Set `client_max_body_size 5m` for `/api/v1/work/services/publish` and `11m` for `/api/v1/portal/projects/<id>/files` with the default 10 MB project limit. If `FILE_MAX_SIZE` differs, allow multipart overhead on both proxies. Keep authenticated downloads uncached. Run `nginx -t` before reloading. Verify an exact 4 MiB employment PDF and a project upload over 1 MiB through the public HTTPS routes, then compare the downloaded files and check for a single employment history entry. Verify sign-in, a client viewer, a client administrator, an employee and a designated administrator using test accounts. Check that employee project access is denied and only the designated reviewer sees private feedback.
6. Use the reviewed `work` mode transition to open staff submissions. In paused mode staff history remains readable and new staff service submissions return 503. Home switches control landing pages only. Enable `payroll` separately after reconciliation. Keep the maintenance window open if access or balances differ. After cutover use compatible releases for recovery and preserve the new partner policy.

## Deploying

```bash
cd /var/www/weblaud/backend
./scripts/deploy.sh
```

The repo is self-contained. `@weblaud/upload-pro` is a normal registry
dependency (`^1.1.0`), so the server needs only this checkout.

### Dashboard performance

Deploy the API before the dashboard so the admin counts are available. Run
`pnpm sync:indexes` on the API host to review missing indexes, including
the status indexes on contacts, estimates, claimed audits and applications.
Follow the database review and backup steps above before applying the plan.
The API can serve the new counts before those indexes finish building.

On a 1 GB VPS, keep the backend at one PM2 instance. Check `pm2 list`,
`free -h` and `vmstat 1 30` while opening lists, saving a change and
generating a PDF. Compare available memory, swap activity (`si` and `so`
after the first row) and restarts. PDF libraries load on first use and
stay loaded. A cold process can use less memory than a busy one. Avoid
running multiple production builds at once on this host.

The dashboard requests `?view=list` on the admin client project, contract
and invoice tables. The default API responses are unchanged. Verify search
by client, recipient and project manager, then open an invoice and a signed
contract to check full details and document generation.

From the deployed backend directory run `pnpm check:latency` during a slow
period. It reports host CPU availability, RAM, load where available, connection
setup and ten warm MongoDB pings. It reads the same environment as the API
and prints no credentials, hostnames or application data. A warm ping measures
round-trip time before query work. Compare it with the time for a simple
authenticated read. A 100 ms round trip adds roughly 100 ms for each sequential
command. Check the API and Atlas regions if this is high. The public health
route only checks connection state, so it cannot measure this delay.

When the dashboard and API share a host and network namespace, test
`curl -fsS http://127.0.0.1:4000/api/v1/health` from the dashboard host.
Confirm that this is the intended API, both apps use the same
`INTERNAL_API_SECRET`, and no required proxy checks would be bypassed.
Then set `API_LOOPBACK_PORT=4000` in the dashboard environment, adjusting
the port if needed. Keep the public `API_BASE_URL` for media. Restart the
dashboard with the updated environment. Verify sign-in, uploads and images.
Clear `API_LOOPBACK_PORT` and restart to restore public routing. The dashboard
never retries a failed write against a second destination.

## Upgrading @weblaud/upload-pro

That package is developed in its own repo and published to npm. Changing its
source has **no effect on this backend** until it is published and the range
here is updated:

```bash
# in the upload-pro repo
npm version minor && npm publish

# here
pnpm update @weblaud/upload-pro    # or edit the range in package.json
pnpm install                       # commit the updated pnpm-lock.yaml
```

Because `pnpm install --frozen-lockfile` runs on the server, a version bump
that is not reflected in `pnpm-lock.yaml` fails the deploy rather than
silently installing something else.

## Environment

Copy `.env.example` to `.env` and fill in every key marked REQUIRED. The app
validates its environment at boot (`src/config/env.validation.ts`) and exits
non-zero with a specific message if anything is missing, too short, or still a
placeholder. A failed start here means read the error — do not retry.

Production must set:

- `NODE_ENV=production` — gates helmet, the CORS allowlist, `trust proxy`, and
  suppressed validation error detail. PM2 also sets this, but `@nestjs/config`
  never overwrites an already-set variable, so the two agree.
- `CORS_ORIGINS` — comma-separated, scheme+host only, no trailing slash. An
  empty value blocks every browser request to the API including the admin
  panel; validation rejects it rather than letting it through.
- `RESEND_API_KEY` — all mail is sent through Resend. A key with "Sending
  access" is enough.
- `EMAIL_FROM` — an address on a domain verified in Resend (Resend → Domains,
  then add the DNS records it lists). Until the domain shows as verified, every
  send is rejected.
- `MAIL_ADMIN` — where contact submissions and estimates are announced.
- Two distinct `JWT_SECRET` / `JWT_REFRESH_SECRET` values of 32+ characters.

Generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## Invoice rollout

Before enabling invoice checkout, run `pnpm audit:invoices` against the target database. The audit reports ownership mismatches, historical amount discrepancies, duplicate invoice codes, and unsettled legacy Stripe records without writing data. Resolve duplicate codes before `pnpm sync:indexes --apply`. Payment settlement uses MongoDB transactions, so the billing database must be a replica set or sharded cluster.

The dashboard nginx configuration disables raw request logging on guest payment URLs. On the API ingress, apply the equivalent policy to `/api/v1/public/invoices/` and retain the existing upstream and forwarded headers. After deploying both apps, verify an issued PDF through Stripe test checkout and inspect the invoice ledger and project budget after delivering the same webhook twice.

## Finance rollout

Finance uses MongoDB transactions. This release requires the approved partner roster before the first production launch. Previous view and edit grants do not authorize Finance in the new API. Use a coordinated maintenance window to avoid a lockout during cutover.

1. Back up the target and verify recovery. Run `pnpm sync:indexes` and review the target and missing indexes before `pnpm sync:indexes --apply`. The script uses `DB_NAME`, defaulting to `weblaud`, even with a database path in the URI.
2. Prepare a private JSON array of active partner user ID strings, including a partner admin. With the old API stopped, run `pnpm work:bootstrap --roster <file> --mode paused` from the new backend. Verify the printed host, port, database, activation changes and partner IDs against the owner-approved list. Resolve ambiguous records before applying. Re-run the identical command with `--apply --confirm-database <database> --plan-digest <digest>`. This transaction sets partners, clears old grants and records changes in Finance History. Do not commit the roster.
3. Start the new API and dashboard together. Confirm that only active partner admins can edit Finance, publish reports or record and reverse payroll payments. Other partners can read the books and published reports. Verify that non-partners, including admins, cannot access Finance. Manage subsequent partner changes through People. Run `pnpm work:bootstrap --mode work` without a roster, then apply the reviewed digest as above to enable employment, timesheets and calendar setup. Enter employment dates and first unpaid periods. Reconcile manual payouts. Use `--mode payroll` with the same review and apply process after reconciliation. A second partner admin must record or reverse another partner admin’s pay. `--mode paused` stops new work writes and payroll posting while preserving partner restrictions. Recover using compatible releases only. Reconcile active payments, month links and ledger entries before re-enabling writes.
4. For a first-time Finance import only, stop editing the Google Sheet and download it as `.xlsx`. Keep the file out of git (`*.xlsx` is ignored).
5. `pnpm import:finance "path/to/sheet.xlsx"` is a dry run against the database in `.env` and prints the database it uses. It compares 63 totals with the sheet's own and lists anything to fix. When it says the sheet is ready, run it again with `--apply`. It refuses to write if Finance already has entries.
6. For an **existing import**, run `pnpm import:finance "path/to/sheet.xlsx" --upgrade-import` with the same workbook and filename originally used. This checks each audited original transaction and compares the original cohort with the workbook. Only after reviewing the target and comparison, repeat with `--apply` to attach source rows, client names, payer review flags and historical fund items. Other transactions stay in place. If the originals have changed or fund items already exist, reconcile those records manually. Never reset a populated ledger to force an import.
7. Compare Finance → Overview with the sheet, accounting separately for any additional transactions. Archive the workbook read-only. Keep the original filename for audit purposes.

### Monthly reports

Before starting the new release, check that the unique indexes for `financemonths.month` and `financepublications.{month,version}` are present using the index sync in step 1. The API fills in missing closed months on startup and daily at 00:05 Asia/Dhaka. After an import into a running API, restart it for immediate backfill or wait for the scheduled run. Check the API logs for `Monthly draft generation failed` if any months are missing.

1. Open **Finance → Transactions → Needs review**. Assign the month or exact date from payment evidence and verify any automatically assigned payer. Undated records count toward the live balance and block release until allocated. Unconfirmed payers affect their month and later opening balances.
2. Reconcile the opening and closing balances, expenses, work payments, outstanding obligations and reimbursements. Record cash movements once in Transactions or Payroll. Use **Company fund** to link existing payments to obligations.
3. In **Monthly reports**, open the draft, add commentary, save and refresh, and check the PDF. Confirm publication only after review. Access to draft text and draft PDFs is limited to partner admins.
4. After a historical edit, review all months flagged as changed. Create and publish a revision for each affected month. Prior versions stay available to partners. Check the latest report link from the partner dashboard and verify the versioned download.

The history can't be changed or deleted through the app. Anyone with the database password still can, so keep that to one or two people.

## Mail templates

`.hbs` templates are copied into `dist/` by the `assets` entry in
`nest-cli.json` and resolved relative to `__dirname`, not `process.cwd()`.
If you change the build pipeline, verify they survive:

```bash
ls dist/modules/mail/templates/
ls dist/modules/invoice/pdf/fonts/   # invoice PDFs fail without these
```

An empty result means every email will throw at send time.

## Upload limits

`FILE_MAX_SIZE` and `FILE_ALLOWED_TYPES` are enforced by multer's `limits` and
a `fileFilter`, applied before any bytes reach S3 or Cloudinary. This matters
because `POST /careers/:id/apply` is a public, unauthenticated endpoint. The
filter requires the extension and the mime type to agree, so a renamed
executable is rejected.

Do not override `multerOptions.fileFilter` or `multerOptions.limits` in
`domain.module.ts` without replacing the checks.

---

## Credential rotation checklist

The values previously in `.env` should be treated as compromised — they sat in
plaintext on developer machines, and `weblaud-site`'s Dockerfile baked its
`.env` into image layers before `.dockerignore` was fixed. Rotate all of these
before go-live, then update the server's `.env` (never commit it):

| Credential | Where to rotate | Notes |
|---|---|---|
| `MONGODB_URI` password | Atlas → Database Access → Edit user | Also restrict the IP allowlist to the VPS |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | IAM → Users → Security credentials | Deactivate the old key before deleting; scope the policy to the one bucket |
| `CLOUDINARY_API_SECRET` | Cloudinary → Settings → Access Keys | |
| `GOOGLE_CLIENT_SECRET` | Google Cloud Console → Credentials | |
| `RESEND_API_KEY` | Resend → API Keys | Create the new key before deleting the old one |
| `MAIL_PASS` (no longer used) | Google Account → App passwords | Revoke it once mail is going through Resend, and remove `MAIL_HOST`, `MAIL_PORT`, `MAIL_USER` and `MAIL_PASS` from the server |
| `ADMIN_PASSWORD` | Change via the admin panel | The seed only runs when no admin exists, so editing `.env` does **not** change an existing account |
| `SESSION_SECRET` (weblaud-site) | Generate a new random value | Already rotated; invalidates existing admin sessions |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | Generate new random values | Already rotated; invalidates all issued tokens |

Any image built from `weblaud-site` before the `.dockerignore` fix still
contains the old `SESSION_SECRET` in a layer. Delete those images from wherever
they are stored rather than relying on the rotation alone.
