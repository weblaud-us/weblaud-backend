import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UploadModule } from '@weblaud/upload-pro';
import {
  ClientShowcaseAdminController,
  ClientShowcaseController,
} from './client-showcase.controller';
import {
  ClientShowcase,
  ClientShowcaseSchema,
} from './client-showcase.schema';
import { ClientShowcaseService } from './client-showcase.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ClientShowcase.name, schema: ClientShowcaseSchema },
    ]),
    UploadModule,
  ],
  controllers: [ClientShowcaseController, ClientShowcaseAdminController],
  providers: [ClientShowcaseService],
})
export class ClientShowcaseModule {}
