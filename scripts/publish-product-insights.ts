import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { parseArgs } from 'node:util';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { UploadModule, UploadService } from '@weblaud/upload-pro';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { createConnection } from 'mongoose';
import { uploadConfig } from '../src/config/upload.config';
import { PRODUCT_INSIGHTS } from '../src/migrations/product-insights/articles';
import { CreateInsightDto } from '../src/modules/insights/dto/create-insight.dto';
import { Insight, InsightSchema } from '../src/modules/insights/schemas/insight.schema';

const { values } = parseArgs({
  options: {
    env: { type: 'string' },
    confirm: { type: 'string' },
    stage: { type: 'string' },
    publish: { type: 'string' },
    rollback: { type: 'string' },
    'sync-authors': { type: 'string' },
  },
});
const assetsDirectory = resolve(__dirname, '../src/migrations/product-insights/images');
const slugs = PRODUCT_INSIGHTS.map(({ slug }) => slug);
const width = 1280;
const height = 720;

type Article = (typeof PRODUCT_INSIGHTS)[number];
type Asset = Article['coverImage'];

function articleData(article: Article, images: Map<string, string>) {
  function imageData({ file, ...metadata }: Asset) {
    const url = images.get(file);
    if (!url) throw new Error(`Missing image ${file}`);
    return { ...metadata, url, width, height };
  }

  return {
    ...article,
    readTime: `${Math.ceil(article.content.map(({ text }) => text).join(' ').split(/\s+/).length / 200)} min read`,
    publishedAt: new Date().toISOString(),
    isActive: false,
    coverImage: imageData(article.coverImage),
    content: article.content.map(({ image, ...section }) => ({
      ...section,
      ...(image ? { image: imageData(image) } : {}),
    })),
  };
}

function readAssets() {
  const images = new Map<string, Buffer>();
  for (const article of PRODUCT_INSIGHTS) {
    const assets = [article.coverImage, ...article.content.flatMap(({ image }) => image ? [image] : [])];
    if (assets.length < 2) throw new Error(`Expected multiple images for ${article.slug}`);
    for (const { file } of assets) {
      if (!/^[a-z0-9-]+\.webp$/.test(file) || images.has(file)) throw new Error(`Invalid or duplicate article asset ${file}`);
      const buffer = readFileSync(resolve(assetsDirectory, file));
      if (buffer.toString('ascii', 8, 12) !== 'WEBP') throw new Error(`Invalid WebP image ${file}`);
      images.set(file, buffer);
    }
  }
  return images;
}

async function dryRun() {
  if (slugs.length !== 6 || new Set(slugs).size !== slugs.length) throw new Error('Expected six unique article slugs');
  const images = readAssets();
  const urls = new Map([...images.keys()].map((file) => [file, `/uploads/insights/${file}`]));
  for (const article of PRODUCT_INSIGHTS) {
    const dto = plainToInstance(CreateInsightDto, articleData(article, urls));
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length) throw new Error(`Invalid article ${article.slug}: ${errors.map(({ property }) => property).join(', ')}`);
  }
  console.log(`Validated ${slugs.length} articles and ${images.size} images.`);
  return images;
}

async function main() {
  const operations = [values.stage, values.publish, values.rollback, values['sync-authors']]
    .filter((value) => value !== undefined);
  const [batch] = operations;
  if (operations.length > 1 || (batch !== undefined && !/^[a-zA-Z0-9-]{8,80}$/.test(batch))) {
    throw new Error('Pass one of --stage, --publish, --rollback or --sync-authors with a batch ID.');
  }

  const assets = !batch || values.stage ? await dryRun() : undefined;
  if (!batch && !values.env) return;
  if (!values.env) throw new Error('Specify the backend environment file with --env.');
  loadEnvFile(values.env);
  const { MONGODB_URI: uri, DB_NAME: dbName } = process.env;
  if (!uri || !dbName) throw new Error('The selected environment must specify MONGODB_URI and DB_NAME.');
  if (batch && values.confirm !== dbName) throw new Error(`Use --confirm=${dbName} to confirm the database name.`);
  const connection = await createConnection(uri, {
    dbName,
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 5000,
  }).asPromise();
  try {
    const model = connection.model(Insight.name, InsightSchema);
    const target = { slug: { $in: slugs } };
    const existing = await model.find(target).select('slug isActive publishedAt author +editorialBatchId').lean();
    console.log(`Database ${connection.name}: ${existing.length} matching records.`);

    if (!batch) {
      const publicSample = await model.findOne({ isActive: true }).sort({ publishedAt: -1 }).select('slug').lean();
      console.log(`Latest public slug: ${publicSample?.slug ?? '(none)'}`);
      return;
    }
    if (values.stage && assets) {
      const missing = PRODUCT_INSIGHTS.filter((article) => !existing.some(({ slug }) => slug === article.slug));
      const conflicts = existing.filter((article) => article.editorialBatchId !== batch);
      if (conflicts.length) throw new Error(`Existing slugs belong to other batches: ${conflicts.map(({ slug }) => slug).join(', ')}`);
      if (!missing.length) {
        console.log('All six slugs already exist in this batch.');
        return;
      }
      const indexes = await model.collection.indexes();
      if (!indexes.some((index) => index.unique && index.key.slug === 1 && Object.keys(index.key).length === 1)) {
        throw new Error('The Insights collection must have its unique slug index before staging.');
      }

      const options = uploadConfig(new ConfigService());
      @Module({ imports: [UploadModule.register(options)] })
      class EditorialUploadsModule {}
      const uploads = await NestFactory.createApplicationContext(EditorialUploadsModule, { logger: ['error'], abortOnError: false });
      try {
        const uploadedUrls = new Map<string, string>();
        for (const article of missing) {
          const images = [article.coverImage, ...article.content.flatMap(({ image }) => image ? [image] : [])];
          for (const { file } of images) {
            const buffer = assets.get(file)!;
            const upload = await uploads.get(UploadService).upload({
              buffer,
              size: buffer.length,
              originalname: file,
              mimetype: 'image/webp',
            } as Express.Multer.File, { folder: 'insights' });
            const location = upload.url || upload.path || upload.location;
            if (!location) throw new Error(`No media location returned for ${file}`);
            let url = location;
            if (options.driver === 'local') {
              const relativePath = relative(options.localConfig!.destination, location);
              if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
                throw new Error(`Unexpected local media path for ${file}`);
              }
              url = `/uploads/${relativePath.replace(/\\/g, '/')}`;
            }
            if (process.env.NODE_ENV === 'production') {
              if (!url.startsWith('https://')) throw new Error(`Expected a public HTTPS media URL for ${file}`);
              const asset = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
              if (!asset.ok || !asset.headers.get('content-type')?.startsWith('image/')) {
                throw new Error(`Uploaded image failed public verification: ${file}`);
              }
            }
            uploadedUrls.set(file, url);
          }
        }
        for (const article of missing) {
          const now = new Date();
          const draft = new model({
            ...articleData(article, uploadedUrls),
            editorialBatchId: batch,
            createdAt: now,
            updatedAt: now,
          });
          await draft.validate();
          const result = await model.updateOne(
            { slug: article.slug },
            { $setOnInsert: draft.toObject() },
            { upsert: true, timestamps: false },
          );
          console.log(`${article.slug}: ${result.upsertedId ? `draft ${result.upsertedId}` : 'existing record preserved'}`);
        }
      } finally {
        await uploads.close();
      }
      return;
    }

    const batchFilter = { ...target, editorialBatchId: batch };
    if (values.publish) {
      if (existing.length !== slugs.length || existing.some((article) => article.editorialBatchId !== batch)) {
        throw new Error('All six slugs must belong to the specified batch before publication.');
      }
      const result = await model.updateMany({ ...batchFilter, isActive: false }, {
        $set: { isActive: true, publishedAt: new Date() },
      });
      console.log(`Published ${result.modifiedCount} articles. Batch ${batch}:`);
      for (const item of existing) console.log(`${item._id} https://weblaud.com/insights/${item.slug}`);
    } else if (values.rollback) {
      const result = await model.updateMany({ ...batchFilter, isActive: true }, { $set: { isActive: false } });
      console.log(`Deactivated ${result.modifiedCount} articles in batch ${batch}.`);
    } else if (values['sync-authors']) {
      if (existing.length !== slugs.length || existing.some((article) => article.editorialBatchId !== batch)) {
        throw new Error('All six slugs must belong to the specified batch before changing bylines.');
      }
      for (const { slug, author } of PRODUCT_INSIGHTS) {
        const result = await model.updateOne(
          { slug, editorialBatchId: batch, 'author.name': 'Weblaud LLC', 'author.role': 'Editorial team' },
          { $set: { author } },
          { runValidators: true },
        );
        console.log(`${slug}: ${result.modifiedCount ? author.name : 'existing byline preserved'}`);
      }
    }
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  // Connection and upload drivers can include credentials or headers in their errors.
  const message = error instanceof Error ? error.message.split('\n')[0] : 'Unknown error';
  console.error(message.replace(/(?:mongodb(?:\+srv)?|https?):\/\/[^\s]*@/gi, '[redacted]@'));
  process.exitCode = 1;
});
