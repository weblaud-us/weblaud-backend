import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  CanActivate,
  ExecutionContext,
  Injectable,
  HttpCode,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { payslipPdf } from '../documents/payslip';
import { IsObjectIdPipe } from '@nestjs/mongoose';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enum/user.role.enum';
import { GetUser } from '../../common/decorators/get-user.decorator';
import type { User } from '../users/schemas/user.schema';
import { Actor } from '../finance/finance.controller';
import type { FinanceActor } from '../finance/finance-history.service';
import { partner } from './access';
import { todayIn, day, month } from './calendar';
import { revision } from './input';
import { EmploymentService } from './employment.service';
import { TimesheetService } from './timesheet.service';
import { PayrollService } from './payroll.service';
const period = (m?: string) => month(m ?? todayIn().slice(0, 7));
const Id = () => Param('userId', IsObjectIdPipe);
@Injectable()
export class PartnerGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    return partner(ctx.switchToHttp().getRequest().user);
  }
}
@Controller('users/:userId/employment')
@UseGuards(RolesGuard)
@Roles(Role.ADMIN)
export class EmploymentController {
  constructor(private service: EmploymentService) {}
  @Get() async get(@Id() id: string) {
    return { profile: await this.service.profile(id) };
  }
  @Put() update(
    @Id() id: string,
    @Body() b: unknown,
    @Actor() a: FinanceActor,
  ) {
    return this.service.update(id, b, a);
  }
}
@Controller()
@UseGuards(RolesGuard)
@Roles(Role.ADMIN, Role.MANAGER, Role.EMPLOYEE)
export class MyWorkController {
  constructor(
    private service: EmploymentService,
    private times: TimesheetService,
    private payroll: PayrollService,
  ) {}
  @Get('work/me') context(@GetUser() u: User) {
    return this.service.context(u);
  }
  @Get('timesheets/me') mine(
    @Actor() a: FinanceActor,
    @Query('month') m?: string,
  ) {
    return this.times.mine(String(a.id), period(m));
  }
  @Put('timesheets/me/days/:date') save(
    @Actor() a: FinanceActor,
    @Param('date') d: string,
    @Body() b: unknown,
  ) {
    return this.times.save(a, d, b);
  }
  @Delete('timesheets/me/days/:date') remove(
    @Actor() a: FinanceActor,
    @Param('date') d: string,
    @Query('revision') rev: string,
  ) {
    return this.times.save(a, d, { revision: revision(rev) }, true);
  }
  @Get('payroll/me') pay(@Actor() a: FinanceActor) {
    return this.payroll.mine(String(a.id));
  }
  @Get('payroll/me/:month/pdf')
  async downloadPayslip(
    @Actor() a: FinanceActor,
    @Param('month') m: string,
    @Res() res: Response,
  ) {
    const { payslip } = await this.payroll.payslip(String(a.id), m);
    const pdf = await payslipPdf(payslip);
    res
      .set({
        'Cache-Control': 'private, no-store, no-transform',
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="WebLaud-Payslip-${m}.pdf"`,
      })
      .send(pdf);
  }
  @Get('payroll/me/:month') slip(
    @Actor() a: FinanceActor,
    @Param('month') m: string,
  ) {
    return this.payroll.payslip(String(a.id), m);
  }
}
@Controller('timesheets/team')
@UseGuards(PartnerGuard)
export class TeamController {
  constructor(private t: TimesheetService) {}
  @Get() list(@Actor() a: FinanceActor, @Query('month') m?: string) {
    return this.t.team(String(a.id), period(m));
  }
  @Get('pending') pending(@Actor() a: FinanceActor) {
    return this.t.pending(String(a.id));
  }
  @Get(':userId') review(
    @Actor() a: FinanceActor,
    @Id() id: string,
    @Query('month') m?: string,
  ) {
    return this.t.review(a, id, period(m));
  }
  @Post(':userId/days/:date/return') returnDay(
    @Actor() a: FinanceActor,
    @Id() id: string,
    @Param('date') d: string,
    @Body() b: unknown,
  ) {
    return this.t.decide(a, id, day(d).slice(0, 7), 'return', b, d);
  }
  @Post(':userId/months/:month/approve') approve(
    @Actor() a: FinanceActor,
    @Id() id: string,
    @Param('month') m: string,
    @Body() b: unknown,
  ) {
    return this.t.decide(a, id, m, 'approve', b);
  }
  @Post(':userId/months/:month/reopen') reopen(
    @Actor() a: FinanceActor,
    @Id() id: string,
    @Param('month') m: string,
    @Body() b: unknown,
  ) {
    return this.t.decide(a, id, m, 'reopen', b);
  }
}
@Controller('payroll')
@UseGuards(PartnerGuard)
export class PayrollController {
  constructor(
    private p: PayrollService,
    private service: EmploymentService,
  ) {}
  @Get() list(@Actor() a: FinanceActor, @Query('month') m?: string) {
    return this.p.list(String(a.id), period(m));
  }
  @Get('settings') settings(@Query('year') year?: string) {
    return this.service.settings(year ?? todayIn().slice(0, 4));
  }
  @Patch('settings') rules(@Actor() a: FinanceActor, @Body() b: unknown) {
    return this.service.configure(a, b);
  }
  @Put('settings/holidays/:date') holiday(
    @Actor() a: FinanceActor,
    @Param('date') d: string,
    @Body() b: unknown,
  ) {
    return this.service.configure(a, b, d);
  }
  @Delete('settings/holidays/:date') remove(
    @Actor() a: FinanceActor,
    @Param('date') d: string,
    @Query('calendarRevision') calendarRevision: string,
  ) {
    return this.service.configure(a, { calendarRevision }, d, true);
  }
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @Post(':userId/months/:month/pay')
  @HttpCode(200)
  pay(
    @Actor() a: FinanceActor,
    @Id() id: string,
    @Param('month') m: string,
    @Body() b: unknown,
  ) {
    return this.p.pay(a, id.toLowerCase(), m, b);
  }
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @Post('payments/:paymentId/undo')
  @HttpCode(200)
  undo(
    @Actor() a: FinanceActor,
    @Param('paymentId', IsObjectIdPipe) id: string,
    @Body() b: unknown,
  ) {
    return this.p.undo(a, id.toLowerCase(), b);
  }
}
