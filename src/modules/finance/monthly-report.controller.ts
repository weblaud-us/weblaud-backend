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
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import type { Response } from 'express';
import { FinanceAccess } from 'src/common/enum/finance-access.enum';
import { Role } from 'src/common/enum/user.role.enum';
import {
  FinanceAccessGuard,
  RequireFinanceAccess,
} from './finance-access.guard';
import { Actor } from './finance.controller';
import type { FinanceActor } from './finance-history.service';
import { renderFinanceReport } from './finance-report-pdf';
import { MonthlyReportService } from './monthly-report.service';

class ReportSelector {
  @IsOptional() @IsIn(['1']) draft?: string;
  @IsOptional() @IsInt() @Min(1) version?: number;
}
class ReportEdit {
  @IsString() @MaxLength(5000) commentary: string;
  @Matches(/^[0-9a-f]{64}$/) revision: string;
}
type SignedIn = { user: { role: Role } };

@Controller('finance/reports')
@UseGuards(FinanceAccessGuard)
@RequireFinanceAccess(FinanceAccess.VIEW)
export class MonthlyReportController {
  constructor(private readonly reports: MonthlyReportService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  archive(@Req() req: SignedIn, @Query('published') published?: string) {
    return this.reports.archive(
      published !== '1' && req.user.role === Role.ADMIN,
    );
  }
  @Get(':month')
  @Header('Cache-Control', 'private, no-store')
  get(
    @Param('month') month: string,
    @Req() req: SignedIn,
    @Query() query: ReportSelector,
  ) {
    return this.reports.get(month, req.user.role === Role.ADMIN, query);
  }
  @Get(':month/pdf')
  async pdf(
    @Param('month') month: string,
    @Req() req: SignedIn,
    @Query() query: ReportSelector,
    @Res() res: Response,
  ) {
    const detail = await this.get(month, req, query);
    const pdf = await renderFinanceReport(detail);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="Weblaud-' +
        month +
        '-' +
        (detail.isDraft ? 'draft' : 'v' + detail.version) +
        '.pdf"',
    );
    res.type('application/pdf').send(pdf);
  }
  @Patch(':month')
  @RequireFinanceAccess(FinanceAccess.EDIT)
  save(
    @Param('month') month: string,
    @Body() body: ReportEdit,
    @Actor() actor: FinanceActor,
  ) {
    return this.reports.change(month, actor, 'save', body);
  }
  @Post(':month/publish')
  @RequireFinanceAccess(FinanceAccess.EDIT)
  publish(
    @Param('month') month: string,
    @Body() body: ReportEdit,
    @Actor() actor: FinanceActor,
  ) {
    return this.reports.change(month, actor, 'publish', body);
  }
  @Post(':month/revise')
  @RequireFinanceAccess(FinanceAccess.EDIT)
  revise(@Param('month') month: string, @Actor() actor: FinanceActor) {
    return this.reports.change(month, actor, 'revise');
  }
}
