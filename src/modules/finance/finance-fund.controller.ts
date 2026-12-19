import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsObjectIdPipe } from '@nestjs/mongoose';
import { FinanceAccess } from 'src/common/enum/finance-access.enum';
import {
  FinanceObligationDto,
  FinanceSettlementDto,
} from './dto/finance-fund.dto';
import {
  FinanceAccessGuard,
  RequireFinanceAccess,
} from './finance-access.guard';
import { FinanceFundService } from './finance-fund.service';
import type { FinanceActor } from './finance-history.service';
import { Actor } from './finance.controller';

@Controller('finance/fund')
@UseGuards(FinanceAccessGuard)
export class FinanceFundController {
  constructor(private readonly fund: FinanceFundService) {}

  @Get()
  @RequireFinanceAccess(FinanceAccess.VIEW)
  get() {
    return this.fund.get();
  }

  @Post('obligations')
  @RequireFinanceAccess(FinanceAccess.EDIT)
  create(@Body() dto: FinanceObligationDto, @Actor() actor: FinanceActor) {
    return this.fund.create(dto, actor);
  }

  @Post('obligations/:id/settle')
  @HttpCode(200)
  @RequireFinanceAccess(FinanceAccess.EDIT)
  settle(
    @Param('id', IsObjectIdPipe) id: string,
    @Body() dto: FinanceSettlementDto,
    @Actor() actor: FinanceActor,
  ) {
    return this.fund.settle(id, dto, actor);
  }
}
