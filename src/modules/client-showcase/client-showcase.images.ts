import { BadRequestException } from '@nestjs/common';
import { extname } from 'path';

/**
 * Client logos and project screenshots for the public /clients page.
 *
 * The upload module is registered with `registerAsync`, which does not export
 * its multer config, so this route sets its own limits and filter. SVG is left
 * out on purpose: an SVG served from our storage origin can carry script.
 */
export const SHOWCASE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const SHOWCASE_IMAGE_FOLDER = 'client-showcase';

const EXTENSIONS_BY_MIME: Record<string, string[]> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Checks the file's leading bytes, since the multipart mimetype is whatever the client sent. */
export function hasImageSignature(mimetype: string, buffer?: Buffer): boolean {
  if (!buffer) return false;
  switch (mimetype) {
    case 'image/png':
      return buffer.length > PNG_SIGNATURE.length && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
    case 'image/jpeg':
      return buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/webp':
      return (
        buffer.length > 12 &&
        buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP'
      );
    default:
      return false;
  }
}

export const SHOWCASE_IMAGE_TYPES_MESSAGE = 'Use a PNG, JPG or WebP image.';

export const SHOWCASE_IMAGE_UPLOAD_OPTIONS = {
  limits: { fileSize: SHOWCASE_IMAGE_MAX_BYTES, files: 1, fields: 0 },
  fileFilter: (
    _req: unknown,
    file: { originalname: string; mimetype: string },
    callback: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    const extensions = EXTENSIONS_BY_MIME[file.mimetype];
    const extension = extname(file.originalname).toLowerCase();
    if (!extensions?.includes(extension)) {
      return callback(new BadRequestException(SHOWCASE_IMAGE_TYPES_MESSAGE), false);
    }
    callback(null, true);
  },
};
