import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { UploadService } from '@weblaud/upload-pro';
import {
  FileVisibility,
  ProjectFile,
  ProjectFileDocument,
} from './schemas/project-file.schema';
import { UploadFileDto } from './dto/upload-file.dto';
import { UpdateFileDto } from './dto/update-file.dto';
import { ClientProjectService } from 'src/modules/client-project/client-project.service';
import {
  assertProjectAccess,
  ProjectAccessActor,
} from 'src/common/utils/project-access.util';
import { OrgRole } from 'src/common/enum/org-role.enum';
import { Role } from 'src/common/enum/user.role.enum';
import { streamStoredFile } from 'src/common/utils/stored-file-streamer.util';

const UPLOADER_PICK = 'firstName lastName avatar';

@Injectable()
export class FileService {
  private readonly logger = new Logger(FileService.name);

  constructor(
    @InjectModel(ProjectFile.name)
    private readonly model: Model<ProjectFileDocument>,
    private readonly uploadService: UploadService,
    private readonly projects: ClientProjectService,
    private readonly config: ConfigService,
  ) {}

  private assertFileWrite(actor: ProjectAccessActor) {
    if (actor.role === Role.USER && actor.orgRole !== OrgRole.CLIENT_ADMIN)
      throw new ForbiddenException(
        'Only a client administrator can manage project files.',
      );
  }

  async upload(
    projectId: string,
    file: Express.Multer.File,
    dto: UploadFileDto,
    actor: ProjectAccessActor & { role: Role },
  ) {
    const subject = await this.projects.findAccessSubject(projectId);
    assertProjectAccess(subject, actor);

    this.assertFileWrite(actor);
    if (!file) throw new BadRequestException('Choose a file to upload.');

    // A client uploading their own file obviously wants to see it — and
    // "internal" (hidden from the client) makes no sense for something a
    // client themselves put there, so their choice of visibility (if any)
    // is ignored, not merely defaulted.
    const visibility =
      actor.role === Role.USER
        ? FileVisibility.CLIENT
        : (dto.visibility ?? FileVisibility.INTERNAL);

    let version = 1;
    if (dto.supersedes) {
      const previous = await this.model.findById(dto.supersedes);
      if (
        !previous ||
        String(previous.project) !== projectId ||
        previous.visibility !== visibility ||
        (actor.role === Role.USER &&
          String(previous.uploadedBy) !== String(actor._id))
      )
        throw new BadRequestException(
          'Select an accessible version with the same visibility in this project.',
        );
      if (
        await this.model.exists({
          project: projectId,
          supersedes: previous._id,
        })
      )
        throw new ConflictException('Upload against the latest version.');
      version = previous.version + 1;
    }

    const uploaded = await this.uploadService.upload(file, {
      folder: 'project-files',
    });
    // The local buffer driver returns { key, location } without a URL.
    const storageKey =
      uploaded.url || uploaded.path || uploaded.location || uploaded.key;
    if (!storageKey)
      throw new BadRequestException('The file could not be stored.');

    const created = await this.model
      .create({
        // One successor per version, including concurrent uploads before either request can see the other.
        ...(dto.supersedes && {
          _id: new Types.ObjectId(
            createHash('sha256')
              .update('supersedes:' + dto.supersedes.toLowerCase())
              .digest('hex')
              .slice(0, 24),
          ),
        }),
        project: projectId,
        name: file.originalname,
        storageKey,
        mimeType: file.mimetype,
        size: file.size,
        uploadedBy: actor._id,
        visibility,
        version,
        supersedes: dto.supersedes,
        folder: dto.folder,
      })
      .catch((error) => {
        if (error.code === 11000)
          throw new ConflictException(
            'A new version already exists. Refresh the files.',
          );
        throw error;
      });

    const found = await this.findOne(
      (created._id as Types.ObjectId).toString(),
      actor,
    );
    return this.stripStorageKey(found.toObject());
  }

  async findForProject(projectId: string, actor: ProjectAccessActor) {
    const subject = await this.projects.findAccessSubject(projectId);
    assertProjectAccess(subject, actor);

    const query: Record<string, unknown> = { project: projectId };
    if (actor.role === Role.USER) query.visibility = FileVisibility.CLIENT;

    const files = await this.model
      .find(query)
      .sort({ createdAt: -1 })
      .populate('uploadedBy', UPLOADER_PICK)
      .lean();
    return files.map((f) => this.stripStorageKey(f));
  }

  private async findOne(id: string, actor: ProjectAccessActor) {
    const file = await this.model
      .findById(id)
      .populate('uploadedBy', UPLOADER_PICK);
    if (!file) throw new NotFoundException('File not found');
    const subject = await this.projects.findAccessSubject(
      file.project.toString(),
    );
    assertProjectAccess(subject, actor);
    if (actor.role === Role.USER && file.visibility !== FileVisibility.CLIENT) {
      throw new ForbiddenException('You do not have access to this file');
    }
    return file;
  }

  async update(
    id: string,
    dto: UpdateFileDto,
    actor: ProjectAccessActor & { role: Role },
  ) {
    const file = await this.findAccessibleForWrite(id, actor);
    const updated = await this.model.updateOne(
      { _id: file._id, reviewPinned: { $ne: true } },
      { $set: dto },
      { runValidators: true },
    );
    if (!updated.matchedCount)
      throw new ConflictException(
        'This version is part of a review. Upload a new version instead.',
      );
    const found = await this.findOne(id, actor);
    return this.stripStorageKey(found.toObject());
  }

  async remove(id: string, actor: ProjectAccessActor & { role: Role }) {
    const file = await this.findAccessibleForWrite(id, actor);
    const removed = await this.model.deleteOne({
      _id: file._id,
      reviewPinned: { $ne: true },
    });
    if (!removed.deletedCount)
      throw new ConflictException(
        'This version must remain available for its review.',
      );
    return { deleted: true };
  }

  /** Staff can edit/delete any file on a project they're on; a client can only touch their own upload. */
  private async findAccessibleForWrite(
    id: string,
    actor: ProjectAccessActor & { role: Role },
  ): Promise<ProjectFileDocument> {
    this.assertFileWrite(actor);
    const file = await this.model.findById(id);
    if (!file) throw new NotFoundException('File not found');
    const subject = await this.projects.findAccessSubject(
      file.project.toString(),
    );
    assertProjectAccess(subject, actor);

    if (
      actor.role === Role.USER &&
      file.uploadedBy.toString() !== actor._id?.toString()
    ) {
      throw new ForbiddenException('You can only manage files you uploaded');
    }
    return file;
  }

  async streamFile(
    id: string,
    actor: ProjectAccessActor,
    res: NodeJS.WritableStream & {
      setHeader: (name: string, value: string) => void;
    },
  ) {
    const raw = await this.model.findById(id);
    if (!raw) throw new NotFoundException('File not found');
    const subject = await this.projects.findAccessSubject(
      raw.project.toString(),
    );
    assertProjectAccess(subject, actor);
    if (actor.role === Role.USER && raw.visibility !== FileVisibility.CLIENT) {
      throw new ForbiddenException('You do not have access to this file');
    }

    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', raw.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(raw.name)}"`,
    );

    await streamStoredFile(
      raw.storageKey,
      res,
      this.config,
      this.logger,
      'File',
    );
  }

  /** Mirrors ContractService.stripDocumentUrl — the raw storage key never reaches a portal caller; downloads go through streamFile instead. */
  private stripStorageKey<T extends { storageKey?: string }>(
    doc: T,
  ): Omit<T, 'storageKey'> {
    const { storageKey, ...rest } = doc;
    return rest;
  }
}
