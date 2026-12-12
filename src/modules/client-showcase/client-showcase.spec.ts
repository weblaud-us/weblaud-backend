import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Model } from 'mongoose';
import {
  SaveClientShowcaseDto,
  UpdateClientShowcaseDto,
} from './client-showcase.dto';
import { CLIENT_SHOWCASE_LAUNCH_DRAFTS } from './client-showcase.launch';
import { ClientShowcase } from './client-showcase.schema';
import { ClientShowcaseService } from './client-showcase.service';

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
  const service = new ClientShowcaseService({
    find,
    create,
    findByIdAndUpdate,
    bulkWrite,
  } as unknown as Model<ClientShowcase>);

  beforeEach(() => jest.resetAllMocks());

  it('reads only published entries with an explicit public field list', () => {
    const lean = jest.fn();
    const sort = jest.fn().mockReturnValue({ lean });
    const select = jest.fn().mockReturnValue({ sort });
    find.mockReturnValue({ select });

    service.findPublished();

    expect(find).toHaveBeenCalledWith({ published: true });
    expect(select).toHaveBeenCalledWith(
      'name projects.name projects.summary projects.contribution projects.links.label projects.links.url',
    );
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
});
