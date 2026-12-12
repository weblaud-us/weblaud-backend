import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { UploadService } from '@weblaud/upload-pro';
import { isObjectIdOrHexString, Model, Types } from 'mongoose';
import type {
  SaveClientShowcaseDto,
  UpdateClientShowcaseDto,
} from './client-showcase.dto';
import {
  hasImageSignature,
  SHOWCASE_IMAGE_FOLDER,
  SHOWCASE_IMAGE_TYPES_MESSAGE,
} from './client-showcase.images';
import { CLIENT_SHOWCASE_LAUNCH_DRAFTS } from './client-showcase.launch';
import { ClientShowcase } from './client-showcase.schema';

/** Every field the public /clients page may read. Anything else stays private. */
export const CLIENT_SHOWCASE_PUBLIC_FIELDS = [
  'name',
  'logo',
  'quote.text',
  'quote.author',
  'quote.role',
  'projects.name',
  'projects.summary',
  'projects.contribution',
  'projects.image',
  'projects.imageAlt',
  'projects.highlights',
  'projects.links.label',
  'projects.links.url',
].join(' ');

@Injectable()
export class ClientShowcaseService {
  constructor(
    @InjectModel(ClientShowcase.name)
    private readonly clients: Model<ClientShowcase>,
    private readonly uploads: UploadService,
  ) {}

  findPublished() {
    return this.clients
      .find({ published: true })
      .select(CLIENT_SHOWCASE_PUBLIC_FIELDS)
      .sort({ name: 1, _id: 1 })
      .lean();
  }

  async listAdmin() {
    const clients = await this.clients.find().sort({ name: 1, _id: 1 }).lean();
    const ids = new Set(clients.map((client) => String(client._id)));

    return {
      clients,
      launchDraftsAvailable: CLIENT_SHOWCASE_LAUNCH_DRAFTS.some(
        ({ id }) => !ids.has(id),
      ),
    };
  }

  create(data: SaveClientShowcaseDto) {
    return this.clients.create({ ...data, published: false });
  }

  async update(id: string, data: UpdateClientShowcaseDto) {
    if (!isObjectIdOrHexString(id)) {
      throw new NotFoundException('Client showcase entry not found');
    }

    if (
      data.published &&
      (!data.projects.length ||
        data.projects.some(
          ({ name, summary, links }) =>
            !name ||
            !summary ||
            !links.length ||
            links.some(({ label, url }) => !label || !url),
        ))
    ) {
      throw new BadRequestException(
        'To publish, add at least one project and give each project a title, summary, and complete link.',
      );
    }

    if (data.published && data.quote?.text && !data.quote.author) {
      throw new BadRequestException(
        'To publish a client quote, add the name of the person who said it.',
      );
    }

    const client = await this.clients
      .findByIdAndUpdate(id, { $set: data }, { new: true, runValidators: true })
      .lean();

    if (!client) throw new NotFoundException('Client showcase entry not found');
    return client;
  }

  async addLaunchDrafts() {
    const now = new Date();
    const result = await this.clients.bulkWrite(
      CLIENT_SHOWCASE_LAUNCH_DRAFTS.map(({ id, ...client }) => ({
        updateOne: {
          filter: { _id: new Types.ObjectId(id) },
          update: {
            $setOnInsert: { ...client, published: false, createdAt: now, updatedAt: now },
          },
          upsert: true,
          timestamps: false,
        },
      })),
    );
    return { added: result.upsertedCount };
  }

  /** Stores a logo or screenshot and returns the public URL to save on the entry. */
  async uploadImage(file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose an image to upload.');
    if (!hasImageSignature(file.mimetype, file.buffer)) {
      throw new BadRequestException(SHOWCASE_IMAGE_TYPES_MESSAGE);
    }

    const uploaded = await this.uploads.upload(file, {
      folder: SHOWCASE_IMAGE_FOLDER,
    });
    const url = typeof uploaded.url === 'string' ? uploaded.url : '';

    // The local storage driver returns a filesystem path that nothing serves,
    // so saving it would publish a broken image.
    if (!/^https:\/\//.test(url)) {
      throw new ServiceUnavailableException(
        'Image storage has no public URL. Set FILE_STORAGE to cloudinary or s3.',
      );
    }
    return { url };
  }
}
