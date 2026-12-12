import {
  BadRequestException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import type { UploadService } from '@weblaud/upload-pro';
import { Model } from 'mongoose';
import { ROLES_KEY } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enum/user.role.enum';
import { RolesGuard } from 'src/common/guards/roles.guard';
import {
  ClientShowcaseAdminController,
  ClientShowcaseController,
} from './client-showcase.controller';
import {
  SaveClientShowcaseDto,
  UpdateClientShowcaseDto,
} from './client-showcase.dto';
import { SHOWCASE_IMAGE_UPLOAD_OPTIONS } from './client-showcase.images';
import { CLIENT_SHOWCASE_LAUNCH_DRAFTS } from './client-showcase.launch';
import { ClientShowcase } from './client-showcase.schema';
import {
  CLIENT_SHOWCASE_PUBLIC_FIELDS,
  ClientShowcaseService,
} from './client-showcase.service';

describe('Client showcase publishing', () => {
  const { id, ...draft } = CLIENT_SHOWCASE_LAUNCH_DRAFTS[0];
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const find = jest.fn();
  const create = jest.fn();
  const findByIdAndUpdate = jest.fn();
  const bulkWrite = jest.fn();
  const upload = jest.fn();
  const service = new ClientShowcaseService(
    {
      find,
      create,
      findByIdAndUpdate,
      bulkWrite,
    } as unknown as Model<ClientShowcase>,
    { upload } as unknown as UploadService,
  );

  beforeEach(() => jest.resetAllMocks());

  it('reads only published entries with an explicit public field list', () => {
    const lean = jest.fn();
    const sort = jest.fn().mockReturnValue({ lean });
    const select = jest.fn().mockReturnValue({ sort });
    find.mockReturnValue({ select });

    service.findPublished();

    expect(find).toHaveBeenCalledWith({ published: true });
    expect(select).toHaveBeenCalledWith(CLIENT_SHOWCASE_PUBLIC_FIELDS);
    const fields = CLIENT_SHOWCASE_PUBLIC_FIELDS.split(' ');
    for (const field of [
      'name',
      'logo',
      'quote.text',
      'quote.author',
      'quote.role',
      'projects.contribution',
      'projects.image',
      'projects.imageAlt',
      'projects.highlights',
      'projects.links.url',
    ]) {
      expect(fields).toContain(field);
    }
    expect(CLIENT_SHOWCASE_PUBLIC_FIELDS).not.toMatch(/published|createdAt|updatedAt/);
  });

  it('keeps new records and imported launch records in draft', async () => {
    service.create(draft);
    expect(create).toHaveBeenCalledWith({ ...draft, published: false });

    bulkWrite.mockResolvedValue({ upsertedCount: 2 });
    await expect(service.addLaunchDrafts()).resolves.toEqual({ added: 2 });
    const operations = bulkWrite.mock.calls[0][0];
    expect(operations).toHaveLength(2);
    for (const { updateOne } of operations) {
      expect(updateOne.upsert).toBe(true);
      expect(updateOne.update).toEqual({
        $setOnInsert: expect.objectContaining({ published: false }),
      });
    }
  });

  it('rejects incomplete published records and allows unpublishing', async () => {
    await expect(
      service.update(id, { name: draft.name, projects: [], published: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findByIdAndUpdate).not.toHaveBeenCalled();

    const unpublished = { ...draft, published: false };
    findByIdAndUpdate.mockReturnValue({ lean: async () => unpublished });
    await expect(service.update(id, unpublished)).resolves.toBe(unpublished);
    expect(findByIdAndUpdate).toHaveBeenCalledWith(
      id,
      { $set: unpublished },
      { new: true, runValidators: true },
    );
  });

  it('will not publish a quote without the person who said it', async () => {
    await expect(
      service.update(id, {
        ...draft,
        quote: { text: 'They shipped on time.', author: '', role: 'Founder' },
        published: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('validates all four launch links and rejects unsafe URLs or a string publication flag', async () => {
    const meta = { type: 'body' as const, metatype: SaveClientShowcaseDto };
    for (const { id: _id, ...client } of CLIENT_SHOWCASE_LAUNCH_DRAFTS) {
      await expect(pipe.transform(client, meta)).resolves.toMatchObject(client);
    }
    const project = {
      ...draft.projects[0],
      links: [{ label: 'Visit website', url: 'javascript:alert(1)' }],
    };
    await expect(
      pipe.transform({ ...draft, projects: [project] }, meta),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform({ ...draft, published: 'false' }, {
        ...meta,
        metatype: UpdateClientShowcaseDto,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts optional images, highlights and a quote, and rejects unsafe or oversized values', async () => {
    const meta = { type: 'body' as const, metatype: SaveClientShowcaseDto };
    const project = {
      ...draft.projects[0],
      image: 'https://res.cloudinary.com/demo/image/upload/v1/client-showcase/shot.webp',
      imageAlt: 'Course page on a laptop',
      highlights: ['  Live classes every day  ', '', 'Android and web'],
    };
    const client = {
      ...draft,
      logo: 'https://res.cloudinary.com/demo/image/upload/v1/client-showcase/logo.png',
      quote: { text: 'They shipped on time.', author: 'A. Rahman', role: 'Founder' },
      projects: [project],
    };

    const saved = await pipe.transform(client, meta);
    expect(saved.projects[0].highlights).toEqual([
      'Live classes every day',
      'Android and web',
    ]);
    expect(saved.logo).toBe(client.logo);
    await expect(pipe.transform({ ...draft, logo: '' }, meta)).resolves.toMatchObject({
      logo: '',
    });

    for (const invalid of [
      { ...draft, logo: 'http://example.com/logo.png' },
      { ...draft, projects: [{ ...project, image: 'javascript:alert(1)' }] },
      { ...draft, projects: [{ ...project, highlights: ['a', 'b', 'c', 'd'] }] },
      { ...draft, projects: [{ ...project, highlights: ['x'.repeat(61)] }] },
      { ...draft, quote: { text: 'x'.repeat(401), author: 'A', role: '' } },
    ]) {
      await expect(pipe.transform(invalid, meta)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });
});

describe('Client showcase images', () => {
  const upload = jest.fn();
  const service = new ClientShowcaseService(
    {} as Model<ClientShowcase>,
    { upload } as unknown as UploadService,
  );
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(16),
  ]);
  const file = (overrides: Partial<Express.Multer.File> = {}) =>
    ({
      fieldname: 'image',
      originalname: 'logo.png',
      mimetype: 'image/png',
      buffer: png,
      size: png.length,
      ...overrides,
    }) as Express.Multer.File;
  const publicUrl =
    'https://res.cloudinary.com/demo/image/upload/v1/client-showcase/logo.png';

  beforeEach(() => jest.resetAllMocks());

  it('uploads verified images to the showcase folder and returns the public URL', async () => {
    upload.mockResolvedValue({ key: 'client-showcase/logo', url: publicUrl });

    await expect(service.uploadImage(file())).resolves.toEqual({ url: publicUrl });
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({ originalname: 'logo.png' }),
      { folder: 'client-showcase' },
    );
  });

  it('rejects missing files, disguised files and storage without a public URL', async () => {
    await expect(service.uploadImage(undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.uploadImage(file({ buffer: Buffer.from('<svg onload="alert(1)">') })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(upload).not.toHaveBeenCalled();

    upload.mockResolvedValue({
      key: 'uploads/client-showcase/1-logo.png',
      location: 'uploads/client-showcase/1-logo.png',
    });
    await expect(service.uploadImage(file())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('lets only PNG, JPG and WebP through, up to 2 MB, one file at a time', () => {
    const run = (originalname: string, mimetype: string) => {
      let outcome: { error: Error | null; accepted: boolean } | undefined;
      SHOWCASE_IMAGE_UPLOAD_OPTIONS.fileFilter(
        undefined,
        { originalname, mimetype },
        (error, accepted) => {
          outcome = { error, accepted };
        },
      );
      return outcome;
    };

    expect(run('logo.png', 'image/png')).toEqual({ error: null, accepted: true });
    expect(run('shot.JPG', 'image/jpeg')?.accepted).toBe(true);
    expect(run('shot.webp', 'image/webp')?.accepted).toBe(true);
    expect(run('logo.svg', 'image/svg+xml')?.error).toBeInstanceOf(BadRequestException);
    expect(run('logo.png', 'image/jpeg')?.error).toBeInstanceOf(BadRequestException);
    expect(SHOWCASE_IMAGE_UPLOAD_OPTIONS.limits).toEqual({
      fileSize: 2 * 1024 * 1024,
      files: 1,
      fields: 0,
    });
  });

  it('serves the upload from the admin-only controller', () => {
    expect(Reflect.getMetadata(ROLES_KEY, ClientShowcaseAdminController)).toEqual([
      Role.ADMIN,
    ]);
    expect(Reflect.getMetadata(GUARDS_METADATA, ClientShowcaseAdminController)).toContain(
      RolesGuard,
    );
    expect(typeof ClientShowcaseAdminController.prototype.uploadImage).toBe('function');
    expect('uploadImage' in ClientShowcaseController.prototype).toBe(false);
  });
});
