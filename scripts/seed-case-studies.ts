/**
 * Inserts the 14 illustrative case studies from
 * src/migrations/case-studies/case-studies.content.ts, with stock photos from
 * Pexels (scripts/output/case-study-images.json) re-uploaded to our own
 * storage so the published site never hotlinks the stock CDN.
 *
 *   Dry run (default; checks every image URL, writes nothing):
 *     npm run seed:case-studies
 *   Apply:
 *     npm run seed:case-studies -- --apply --confirm=<database name>
 *   Local database:
 *     npm run seed:case-studies:local -- --apply --confirm=<database name>
 *
 * Insert-only: a slug that already exists is left untouched, so admin edits
 * are never overwritten and the script is safe to re-run. New records are
 * written as `illustrative` (public, labelled), never `verified`.
 */
import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Logger } from '@nestjs/common';
import { Model } from 'mongoose';
import { AppModule } from '../src/app.module';
import { UploadService } from '@weblaud/upload-pro';
import { Project } from '../src/modules/project/schema/project.schema';
import {
  CASE_STUDIES,
  CASE_STUDY_EVIDENCE_NOTES,
} from '../src/migrations/case-studies/case-studies.content';

const logger = new Logger('SeedCaseStudies');

const IMAGES_PATH = path.resolve(__dirname, 'output/case-study-images.json');

interface PexelsRef {
  id: number;
  alt: string;
}
type ImageManifest = Record<string, { cover: PexelsRef; details: PexelsRef[] }>;

const pexelsUrl = (id: number, width: number) =>
  `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&w=${width}`;

function loadManifest(): ImageManifest {
  const manifest = JSON.parse(
    fs.readFileSync(IMAGES_PATH, 'utf-8'),
  ) as ImageManifest;
  const ids = new Set<number>();
  for (const study of CASE_STUDIES) {
    const entry = manifest[study.slug];
    if (!entry?.cover || !entry.details?.length) {
      throw new Error(`No images in ${IMAGES_PATH} for "${study.slug}"`);
    }
    for (const ref of [entry.cover, ...entry.details]) {
      if (!ref.alt?.trim())
        throw new Error(`Missing alt text for ${ref.id} (${study.slug})`);
      if (ids.has(ref.id))
        throw new Error(`Photo ${ref.id} is used more than once`);
      ids.add(ref.id);
    }
  }
  return manifest;
}

async function checkReachable(url: string): Promise<boolean> {
  const res = await fetch(url, { method: 'HEAD' }).catch(() => null);
  return !!res?.ok;
}

async function uploadRemote(
  uploadService: UploadService,
  url: string,
  filename: string,
): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} responded ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const mimetype =
    res.headers.get('content-type')?.split(';')[0] ?? 'image/jpeg';
  const file = {
    buffer,
    originalname: filename,
    mimetype,
  } as unknown as Express.Multer.File;
  const uploaded = await uploadService.upload(file, { folder: 'projects' });
  const location = uploaded.url ?? uploaded.path ?? '';
  if (!location) throw new Error(`Upload of ${filename} returned no location`);
  return location;
}

async function bootstrap() {
  const apply = process.argv.includes('--apply');
  const confirm = process.argv
    .find((a) => a.startsWith('--confirm='))
    ?.slice('--confirm='.length);
  const manifest = loadManifest();

  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    const projectModel = app.get<Model<any>>(getModelToken(Project.name));
    const uploadService = app.get(UploadService);
    const dbName = projectModel.db.name;

    if (apply && confirm !== dbName) {
      throw new Error(
        `Refusing to write: pass --confirm=${dbName} to confirm the target database.`,
      );
    }
    logger.log(`${apply ? 'APPLY' : 'DRY RUN'} against database "${dbName}"`);

    let inserted = 0;
    let skipped = 0;
    let failed = 0;

    for (const study of CASE_STUDIES) {
      if (await projectModel.exists({ slug: study.slug })) {
        logger.log(`skip   ${study.slug} (already exists)`);
        skipped += 1;
        continue;
      }

      const images = manifest[study.slug];
      const sources = [
        {
          ref: images.cover,
          url: pexelsUrl(images.cover.id, 1600),
          name: `${study.slug}-cover.jpg`,
        },
        ...images.details.map((ref, i) => ({
          ref,
          url: pexelsUrl(ref.id, 1200),
          name: `${study.slug}-${i + 1}.jpg`,
        })),
      ];

      if (!apply) {
        const reachable = await Promise.all(
          sources.map((s) => checkReachable(s.url)),
        );
        const bad = sources
          .filter((_, i) => !reachable[i])
          .map((s) => s.ref.id);
        if (bad.length) failed += 1;
        logger.log(
          `plan   ${study.slug} (${sources.length} images${bad.length ? `, UNREACHABLE: ${bad.join(', ')}` : ''})`,
        );
        continue;
      }

      try {
        const [cover, ...details] = await Promise.all(
          sources.map((s) => uploadRemote(uploadService, s.url, s.name)),
        );
        await projectModel.create({
          slug: study.slug,
          name: study.name,
          description: study.description,
          featureList: study.featureList,
          coverImage: cover,
          coverImageAlt: images.cover.alt,
          detailImages: details,
          problem: study.problem,
          solution: study.solution,
          techStack: study.techStack,
          businessImpact: study.businessImpact,
          publicationStatus: 'illustrative',
          evidenceNotes: CASE_STUDY_EVIDENCE_NOTES,
        });
        logger.log(`insert ${study.slug}`);
        inserted += 1;
      } catch (err) {
        failed += 1;
        logger.error(`FAILED ${study.slug}: ${(err as Error).message}`);
      }
    }

    logger.log(
      apply
        ? `Done: inserted ${inserted}, skipped ${skipped}, failed ${failed}.`
        : `Dry run complete: ${CASE_STUDIES.length - skipped} to insert, ${skipped} existing, ${failed} with unreachable images. Re-run with --apply --confirm=${dbName} to write.`,
    );
    if (failed) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

bootstrap().catch((err) => {
  logger.error('Seeding failed', err instanceof Error ? err.stack : err);
  process.exit(1);
});
