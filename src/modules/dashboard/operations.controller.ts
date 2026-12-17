import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enum/user.role.enum';
import { CreateClientProjectDto } from '../client-project/dto/create-client-project.dto';
import { ConversionDto, KickoffDto } from './operations.dto';
import { TodayService } from './today.service';
import { KickoffService } from './kickoff.service';
import { ConversionService } from './conversion.service';

@Controller()
export class OperationsController {
  constructor(
    private today: TodayService,
    private kickoff: KickoffService,
    private conversions: ConversionService,
  ) {}
  @Get('work/today')
  @Header('Cache-Control', 'private, no-store')
  actions(@Req() req, @Query() query: Record<string, string>) {
    return this.today.list(req.user, query);
  }
  @Get('onboarding/projects/:id')
  @Header('Cache-Control', 'private, no-store')
  checklist(@Req() req, @Param('id') id: string) {
    return this.kickoff.read(id, req.user);
  }
  @Patch('onboarding/projects/:id')
  change(@Req() req, @Param('id') id: string, @Body() body: KickoffDto) {
    return this.kickoff.change(id, body, req.user);
  }
  @Get('onboarding/conversions/:key')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @Header('Cache-Control', 'private, no-store')
  resume(@Param('key') key: string) {
    return this.conversions.resume(key);
  }
  @Post('onboarding/convert')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  convert(@Req() req, @Body() body: ConversionDto) {
    return this.conversions.convert(body, String(req.user._id));
  }
  @Post('onboarding/conversions/:key/project')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  project(
    @Req() req,
    @Param('key') key: string,
    @Body() body: CreateClientProjectDto,
  ) {
    return this.conversions.project(key, body, String(req.user._id));
  }
}
