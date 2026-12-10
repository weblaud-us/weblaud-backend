# Backend deployment

## Deploying

```bash
cd /var/www/weblaud-backend
./scripts/deploy.sh
```

The repo is self-contained. `@weblaud/upload-pro` is a normal registry
dependency (`^1.1.0`), so the server needs nothing beside this checkout — no
sibling `upload-pro` directory, no pre-build step.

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

Finance (`/cpadmin/finance`, `/portal/finance`) writes each change and its history row in one MongoDB transaction, so it needs a replica set too (Atlas is one). Nobody has access until an admin gives it, admins included.

1. Deploy the backend, then run `pnpm sync:indexes` (dry run) and `pnpm sync:indexes --apply`.
2. Deploy the dashboard.
3. On People, choose **Edit** on each staff member and set **Finance access** (Can edit / Can view). Invite anyone without an account as Staff first. Every change shows in Finance → History.
4. Stop editing the Google Sheet and download it as `.xlsx`. Keep the file out of git (`*.xlsx` is ignored).
5. `pnpm import:finance "path/to/sheet.xlsx"` is a dry run against the database in `.env` and prints the database it uses. It compares 63 totals with the sheet's own and lists anything to fix. When it says the sheet is ready, run it again with `--apply`. It refuses to write if Finance already has entries.
6. Compare Finance → Overview with the sheet, then make the sheet view-only.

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
