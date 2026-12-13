import {
  Body,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { IsObjectIdPipe } from '@nestjs/mongoose';
import type { Request, Response } from 'express';
import type { Types } from 'mongoose';
import { Roles } from 'src/common/decorators/roles.decorator';
import { FinanceAccess } from 'src/common/enum/finance-access.enum';
import { Role } from 'src/common/enum/user.role.enum';
import { RolesGuard } from 'src/common/guards/roles.guard';
import type { User } from 'src/modules/users/schemas/user.schema';
import {
  DeleteFinanceEntryDto,
  FinanceEntryDto,
  RestoreFinanceEntryDto,
  UpdateFinanceEntryDto,
} from './dto/finance-entry.dto';
import {
  FinanceEntryFilterDto,
  FinanceHistoryQueryDto,
  FinanceReportQueryDto,
} from './dto/finance-query.dto';
import {
  FinancePersonDto,
  SetFinanceAccessDto,
  UpdateFinanceSettingsDto,
} from './dto/finance-setup.dto';
import {
  FinanceAccessGuard,
  RequireFinanceAccess,
} from './finance-access.guard';
import { FinanceHistoryService } from './finance-history.service';
import type { FinanceActor } from './finance-history.service';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceService } from './finance.service';

/** The signed-in person, as the history will name them. */
const Actor = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): FinanceActor => {
    const req = ctx
      .switchToHttp()
      .getRequest<Request & { user: User; clientIp?: string }>();
    const { firstName, lastName, email } = req.user;
    return {
      id: req.user._id as Types.ObjectId,
      name: [firstName, lastName].filter(Boolean).join(' ') || email,
      ip: req.clientIp ?? req.ip,
    };
  },
);

/**
 * The company's books. Reading needs finance access and changing anything
 * needs edit access, both checked by FinanceAccessGuard. Nothing here removes
 * an entry for good, and nothing writes to the history except by making a
 * change.
 */
@Controller('finance')
@UseGuards(FinanceAccessGuard)
@RequireFinanceAccess(FinanceAccess.VIEW)
export class FinanceController {
  constructor(
    private readonly finance: FinanceService,
    private readonly setup: FinanceSetupService,
    private readonly history: FinanceHistoryService,
  ) {}

  @Get('report')
  report(@Query() query: FinanceReportQueryDto) {
    return this.finance.report(query.year);
  }

  @Get('entries')
  listEntries(@Query() query: FinanceEntryFilterDto) {
    return this.finance.listEntries(query);
  }

  // Before ':id', which would take "export" for an id.
  @Get('entries/export')
  exportCsv(@Query() query: FinanceEntryFilterDto, @Res() res: Response) {
    return this.finance.exportCsv(query, res);
  }

  @Get('entries/:id')
  getEntry(@Param('id', IsObjectIdPipe) id: string) {
    return this.finance.getEntry(id);
  }

  @Get('history')
  listHistory(@Query() query: FinanceHistoryQueryDto) {
    return this.history.list(query);
  }

  @Get('settings')
  getSettings() {
    return this.setup.get();
  }

  @RequireFinanceAccess(FinanceAccess.EDIT)
  @Post('entries')
  createEntry(@Body() dto: FinanceEntryDto, @Actor() actor: FinanceActor) {
    return this.finance.createEntry(dto, actor);
  }

  @RequireFinanceAccess(FinanceAccess.EDIT)
  @Patch('entries/:id')
  updateEntry(
    @Param('id', IsObjectIdPipe) id: string,
    @Body() dto: UpdateFinanceEntryDto,
    @Actor() actor: FinanceActor,
  ) {
    return this.finance.updateEntry(id, dto, actor);
  }

  /** POST rather than DELETE: it carries a reason, and nothing is really removed. */
  @RequireFinanceAccess(FinanceAccess.EDIT)
  @HttpCode(200)
  @Post('entries/:id/delete')
  deleteEntry(
    @Param('id', IsObjectIdPipe) id: string,
    @Body() dto: DeleteFinanceEntryDto,
    @Actor() actor: FinanceActor,
  ) {
    return this.finance.deleteEntry(id, dto, actor);
  }

  @RequireFinanceAccess(FinanceAccess.EDIT)
  @HttpCode(200)
  @Post('entries/:id/restore')
  restoreEntry(
    @Param('id', IsObjectIdPipe) id: string,
    @Body() dto: RestoreFinanceEntryDto,
    @Actor() actor: FinanceActor,
  ) {
    return this.finance.restoreEntry(id, dto, actor);
  }

  @RequireFinanceAccess(FinanceAccess.EDIT)
  @Post('people')
  createPerson(@Body() dto: FinancePersonDto, @Actor() actor: FinanceActor) {
    return this.setup.createPerson(dto, actor);
  }

  @RequireFinanceAccess(FinanceAccess.EDIT)
  @Patch('people/:id')
  updatePerson(
    @Param('id', IsObjectIdPipe) id: string,
    @Body() dto: FinancePersonDto,
    @Actor() actor: FinanceActor,
  ) {
    return this.setup.updatePerson(id, dto, actor);
  }

  @RequireFinanceAccess(FinanceAccess.EDIT)
  @Patch('settings')
  updateSettings(
    @Body() dto: UpdateFinanceSettingsDto,
    @Actor() actor: FinanceActor,
  ) {
    return this.setup.setDefaultRate(dto.defaultRate, actor);
  }
}

/**
 * Who may open Finance. Any admin can set it, with or without access of their
 * own, because someone has to be able to give it out the first time. Every
 * change goes into the finance history.
 */
@Controller('finance/access')
@UseGuards(RolesGuard)
@Roles(Role.ADMIN)
export class FinanceAccessController {
  constructor(private readonly setup: FinanceSetupService) {}

  @Patch(':userId')
  setAccess(
    @Param('userId', IsObjectIdPipe) userId: string,
    @Body() dto: SetFinanceAccessDto,
    @Actor() actor: FinanceActor,
  ) {
    return this.setup.setAccess(userId, dto.access, actor);
  }
}
