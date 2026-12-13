# Product Insights release

The batch contains six posts and 18 WebP assets under `src/migrations/product-insights`. Each staged article records the batch ID internally. Staging preserves existing documents and refuses conflicting slugs. A rerun with the same batch ID resumes any missing drafts.

Run from the backend checkout. Use the same production configuration as the deployed API, confirm the database name from the read-only result, and compare its latest public slug to the live Insights endpoint.

```sh
pnpm run publish:product-insights
pnpm run publish:product-insights --env=.env
pnpm run publish:product-insights --env=.env --confirm=weblaud --stage=product-insights-v1
```

Deploy the backend, site and dashboard through their normal production paths. Verify backend health and that the public site works before activating the staged batch.

```sh
pnpm run publish:product-insights --env=.env --confirm=weblaud --publish=product-insights-v1
```

Check the published API and website, each image, product links, sitemap and AI-readable feeds. Clear any affected CDN cache entries where warranted. From the site checkout, run `node scripts/submit-insights-indexnow.mjs <six canonical URLs>` once the live pages and sitemap are ready. Use the verified Google, Bing and Yandex properties for sitemap checks and URL inspection where access permits.

To apply the individual bylines to an earlier copy of the batch, run `pnpm run publish:product-insights --env=.env --confirm=weblaud --sync-authors=product-insights-v1`. This replaces the original company byline and preserves any named bylines already set in the CMS.

If a live regression requires taking these articles down, deactivate the batch. Existing articles are outside this operation.

```sh
pnpm run publish:product-insights --env=.env --confirm=weblaud --rollback=product-insights-v1
```

## Add pictures to existing Insights posts from a local checkout

The live site already reads article images from the database. From the local backend checkout, use the configured production environment file to preview the image backfill and apply it. This uses the existing media provider and production MongoDB, so the change appears without rebuilding the public site.

```sh
npm run backfill:insight-media -- --env=.env.prod
npm run backfill:insight-media -- --env=.env.prod --confirm=weblaud --apply
```

The backfill fills empty slots on the published posts listed in the archive manifest. It keeps existing pictures, bylines, URLs and publication dates.

## Image direction

Built-in ImageGen created the six covers as wide editorial photographs with natural light, a subject centred for landscape crops, and no legible text, branding overlays, watermarks, personal data or software mockups.

- Dental missed calls shows a front desk telephone while a staff member helps a visitor in the background.
- Cliniko booking shows a coordinator with a phone and a generic appointment planner.
- Dental receptionist pricing shows a calculator, phone and plain working paper.
- Bangla shop support shows a seller answering a customer beside folded textiles in a Dhaka home studio.
- Messenger order approvals shows a seller packing a parcel beside a phone.
- AI receptionist ROI shows a dental practice manager reviewing a paper call tally.

The 12 supporting figures are original diagrams and worksheets using the article text and illustrative figures. Keep future changes in agreement with the accessible text in each article.
