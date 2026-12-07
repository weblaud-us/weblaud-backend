import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { UploadModule, UploadService } from '@weblaud/upload-pro';
import { createConnection, type FilterQuery, type Types } from 'mongoose';
import { uploadConfig } from '../src/config/upload.config';
import { ARCHIVE_INSIGHT_MEDIA } from '../src/migrations/insight-archive-media/manifest';
import { Insight, InsightSchema, type InsightImage } from '../src/modules/insights/schemas/insight.schema';

const { values } = parseArgs({
  options: {
    env: { type: 'string' },
    confirm: { type: 'string' },
    apply: { type: 'boolean' },
  },
});

const assetDirectory = resolve(__dirname, '../src/migrations/insight-archive-media/images');
type Asset = { file: string; alt: string; caption?: string };
type ExistingInsight = Pick<Insight, 'slug' | 'coverImage' | 'content'> & {
  _id: Types.ObjectId;
  updatedAt?: Date;
};
type MediaPlan = {
  current: ExistingInsight;
  pending: { path: string; asset: Asset }[];
  expectedHeadings: Record<string, string>;
};
type MediaUpdate = {
  slug: string;
  filter: FilterQuery<Insight>;
  fields: Record<string, InsightImage>;
};
const articles = ARCHIVE_INSIGHT_MEDIA;

async function main() {
  const assets = new Map<string, Buffer>();
  for (const { cover, sections } of articles) {
    for (const { file, alt } of [cover, ...sections]) {
      if (!/^[a-z0-9-]+\.webp$/.test(file) || !alt.trim() || assets.has(file)) {
        throw new Error(`Invalid or duplicate image entry: ${file}`);
      }
      const buffer = readFileSync(resolve(assetDirectory, file));
      if (buffer.toString('ascii', 8, 12) !== 'WEBP') throw new Error(`Invalid WebP: ${file}`);
      assets.set(file, buffer);
    }
  }
  console.log(`Validated ${assets.size} images for ${articles.length} existing posts.`);

  if (!values.env) {
    if (values.apply) throw new Error('Provide the backend environment file with --env.');
    return;
  }
  loadEnvFile(values.env);
  const { MONGODB_URI: uri, DB_NAME: dbName } = process.env;
  if (!uri || !dbName) throw new Error('The selected environment must define MONGODB_URI and DB_NAME.');
  if (values.apply && values.confirm !== dbName) throw new Error(`Confirm the target with --confirm=${dbName}.`);

  const connection = await createConnection(uri, {
    dbName,
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 5000,
  }).asPromise();
  try {
    const model = connection.model(Insight.name, InsightSchema);
    const plans: MediaPlan[] = [];
    for (const article of articles) {
      const current = await model
        .findOne({ _id: article.id, slug: article.slug, isActive: true })
        .select('slug coverImage content updatedAt')
        .lean<ExistingInsight>();
      if (!current) throw new Error(`Expected a published post with the given ID and slug: ${article.slug}`);
      const pending: { path: string; asset: Asset }[] = [];
      const expectedHeadings: Record<string, string> = {};
      if (!current.coverImage) pending.push({ path: 'coverImage', asset: article.cover });

      for (const { heading, ...asset } of article.sections) {
        const matches = current.content.flatMap((section, index) => section.heading === heading ? [index] : []);
        if (matches.length !== 1) throw new Error(`Cannot identify section "${heading}" in ${article.slug}`);
        const [index] = matches;
        if (current.content[index].image) continue;
        expectedHeadings[`content.${index}.heading`] = heading;
        pending.push({ path: `content.${index}.image`, asset });
      }

      console.log(`${article.slug}: ${pending.length} images to add`);
      if (pending.length) plans.push({ current, pending, expectedHeadings });
    }
    if (!values.apply || !plans.length) return;

    const options = uploadConfig(new ConfigService());
    if (options.driver === 'local') throw new Error('This backfill requires publicly hosted media.');

    @Module({ imports: [UploadModule.register(options)] })
    class ArchiveUploadsModule {}

    const uploads = await NestFactory.createApplicationContext(ArchiveUploadsModule, {
      logger: ['error'],
      abortOnError: false,
    });
    try {
      const media = uploads.get(UploadService);
      const updates: MediaUpdate[] = [];
      for (const { current, pending, expectedHeadings } of plans) {
        const fields: Record<string, InsightImage> = {};
        const emptyPaths: Record<string, null> = {};
        for (const { path, asset: { file, ...metadata } } of pending) {
          const buffer = assets.get(file)!;
          const upload = await media.upload({
            buffer,
            size: buffer.length,
            mimetype: 'image/webp',
            originalname: file,
          } as Express.Multer.File, { folder: 'insights' });
          const url = upload.url || upload.location;
          if (!url?.startsWith('https://')) throw new Error(`Expected an HTTPS URL for ${file}`);
          const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
          if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
            throw new Error(`The uploaded image is unavailable: ${file}`);
          }
          fields[path] = { ...metadata, url, width: 1280, height: 720 };
          emptyPaths[path] = null;
        }
        updates.push({
          slug: current.slug,
          filter: {
            _id: current._id,
            slug: current.slug,
            isActive: true,
            updatedAt: current.updatedAt ?? null,
            ...expectedHeadings,
            ...emptyPaths,
          },
          fields,
        });
      }
      const conflicts: string[] = [];
      for (const { slug, filter, fields } of updates) {
        const result = await model.updateOne(filter, { $set: fields }, { runValidators: true });
        if (result.modifiedCount === 1) {
          console.log(`${slug}: added ${Object.keys(fields).length} images`);
        } else {
          conflicts.push(slug);
        }
      }
      if (conflicts.length) throw new Error(`Concurrent edits preserved. Recheck: ${conflicts.join(', ')}`);
    } finally {
      await uploads.close();
    }
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message.split('\n')[0] : 'Unknown error';
  console.error(message.replace(/(?:mongodb(?:\+srv)?|https?):\/\/[^\s]*@/gi, '[redacted]@'));
  process.exitCode = 1;
});
