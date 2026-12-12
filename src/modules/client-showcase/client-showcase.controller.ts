import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Public } from 'src/common/decorators/public.decorator';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enum/user.role.enum';
import { RolesGuard } from 'src/common/guards/roles.guard';
import {
  SaveClientShowcaseDto,
  UpdateClientShowcaseDto,
} from './client-showcase.dto';
import { SHOWCASE_IMAGE_UPLOAD_OPTIONS } from './client-showcase.images';
import { ClientShowcaseService } from './client-showcase.service';

@Controller('client-showcase')
export class ClientShowcaseController {
  constructor(private readonly showcase: ClientShowcaseService) {}

  @Public()
  @Get()
  @Header('X-Robots-Tag', 'noindex')
  @Header('Cache-Control', 'no-store')
  findPublished() {
    return this.showcase.findPublished();
  }
}

@Controller('client-showcase/admin')
@UseGuards(RolesGuard)
@Roles(Role.ADMIN)
export class ClientShowcaseAdminController {
  constructor(private readonly showcase: ClientShowcaseService) {}

  @Get()
  list() {
    return this.showcase.listAdmin();
  }

  @Post()
  create(@Body() dto: SaveClientShowcaseDto) {
    return this.showcase.create(dto);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateClientShowcaseDto) {
    return this.showcase.update(id, dto);
  }

  @Post('launch-drafts')
  addLaunchDrafts() {
    return this.showcase.addLaunchDrafts();
  }

  /** Logo or screenshot upload. Returns `{ url }` for the entry's next save. */
  @Post('images')
  @UseInterceptors(FileInterceptor('image', SHOWCASE_IMAGE_UPLOAD_OPTIONS))
  uploadImage(@UploadedFile() image?: Express.Multer.File) {
    return this.showcase.uploadImage(image);
  }
}
