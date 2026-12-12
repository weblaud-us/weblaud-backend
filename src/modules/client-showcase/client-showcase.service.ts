import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isObjectIdOrHexString, Model, Types } from 'mongoose';
import type {
  SaveClientShowcaseDto,
  UpdateClientShowcaseDto,
} from './client-showcase.dto';
import { CLIENT_SHOWCASE_LAUNCH_DRAFTS } from './client-showcase.launch';
import { ClientShowcase } from './client-showcase.schema';

@Injectable()
export class ClientShowcaseService {
  constructor(
    @InjectModel(ClientShowcase.name)
    private readonly clients: Model<ClientShowcase>,
  ) {}

  findPublished() {
    return this.clients
      .find({ published: true })
      .select(
        'name projects.name projects.summary projects.contribution projects.links.label projects.links.url',
      )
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
}
