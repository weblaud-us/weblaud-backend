import {
  CanActivate,
  Controller,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  Get,
  Post,
  Query,
  Param,
  Body,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Role } from '../../common/enum/user.role.enum';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ReviewsService } from './reviews.service';
import { EMPLOYMENT_PDF_MAX_BYTES, SelfService } from './self-service';
import { controlId } from './models';
import { WorkStore } from './store';

// Honor the same release switch as employment and timesheets. Check before
// parsing uploaded documents. Existing files and decision history stay readable.
@Injectable()
class StaffWriteGuard implements CanActivate {
  constructor(private store: WorkStore) {}
  async canActivate(ctx: ExecutionContext) {
    const method = ctx.switchToHttp().getRequest().method;
    if (method === 'GET' || method === 'HEAD') return true;
    const active = await this.store.model('WorkSettings').exists({
      _id: controlId,
      cutover: true,
      enabled: true,
    });
    if (!active)
      throw new ServiceUnavailableException('Workspace writes are paused.');
    await this.store.ready();
    return true;
  }
}

@Controller('work/services')
@UseGuards(RolesGuard, StaffWriteGuard)
@Roles(Role.ADMIN, Role.MANAGER, Role.EMPLOYEE)
export class SelfServiceController {
  constructor(
    private service: SelfService,
    private reviews: ReviewsService,
  ) {}
  @Get('reviews') reviewsFor(@Req() req) {
    return this.reviews.list(req.user);
  }
  @Post('goal') goal(@Req() req, @Body() body: unknown) {
    return this.reviews.create(req.user, body);
  }
  @Post('review') review(@Req() req, @Body() body: unknown) {
    return this.reviews.change(req.user, body);
  }
  @Get('calendar') calendar(@Req() req, @Query('month') m?: string) {
    return this.service.calendarPage(req.user, m);
  }
  @Post('announce') announce(@Req() req, @Body() body: unknown) {
    return this.service.announce(req.user, body);
  }
  @Get('leave') leave(@Req() req) {
    return this.service.leavePage(req.user);
  }
  @Post('request') request(@Req() req, @Body() body: unknown) {
    return this.service.requestLeave(req.user, body);
  }
  @Post('decide') decide(@Req() req, @Body() body: unknown) {
    return this.service.decideLeave(req.user, body);
  }
  @Get('documents') docs(@Req() req) {
    return this.service.documentsPage(req.user);
  }
  @Post('publish')
  @Roles(Role.ADMIN)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: EMPLOYMENT_PDF_MAX_BYTES, files: 1 },
    }),
  )
  publish(
    @Req() req,
    @Body() body: unknown,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.service.publishFile(req.user, body, file);
  }
  @Get('documents/:id') async download(
    @Req() req,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const file = await this.service.download(req.user, id);
    res
      .set({
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="employment-document.pdf"',
      })
      .send(file);
  }
}
