import { ConfigService } from '@nestjs/config';
import type { UploadModuleOptions } from '@weblaud/upload-pro';

export function uploadConfig(config: ConfigService): UploadModuleOptions {
  const storage = config.get<string>('FILE_STORAGE');
  return {
    driver: storage === 's3' || storage === 'cloudinary' ? storage : 'local',
    maxSize: config.get('FILE_MAX_SIZE') || '10mb',
    allowedTypes: config.get<string>('FILE_ALLOWED_TYPES')?.split(','),
    localConfig: {
      destination: config.get('LOCAL_UPLOAD_PATH') || './uploads',
    },
    s3Config: {
      accessKeyId: config.get('AWS_ACCESS_KEY_ID') || '',
      secretAccessKey: config.get('AWS_SECRET_ACCESS_KEY') || '',
      region: config.get('AWS_REGION') || '',
      bucket: config.get('AWS_S3_BUCKET') || '',
    },
    cloudinaryConfig: {
      cloudName: config.get('CLOUDINARY_CLOUD_NAME') || '',
      apiKey: config.get('CLOUDINARY_API_KEY') || '',
      apiSecret: config.get('CLOUDINARY_API_SECRET') || '',
    },
  };
}
