import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { FinanceCurrency } from '../finance.constants';
import {
  OBLIGATION_KINDS,
  type ObligationKind,
} from '../schemas/finance-obligation.schema';

const period = /^(?:20[2-9]\d)-(?:0[1-9]|1[0-2])$/;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class FinanceObligationDto {
  @IsIn(OBLIGATION_KINDS)
  kind: ObligationKind;

  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(200)
  description: string;

  @Matches(period, { message: 'Choose a valid month.' })
  month: string;

  @IsOptional()
  @IsMongoId()
  person?: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000_000)
  amount: number;

  @IsEnum(FinanceCurrency)
  currency: FinanceCurrency;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(1)
  @Max(10_000)
  rate: number;

  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(1000)
  note?: string;
}

export class FinanceSettlementDto {
  @IsInt()
  @Min(1)
  version: number;

  @IsIn(['link', 'unlink', 'close', 'reopen'])
  operation: 'link' | 'unlink' | 'close' | 'reopen';

  @IsOptional()
  @IsMongoId()
  payment?: string;

  @IsOptional()
  @Matches(period, { message: 'Choose a valid month.' })
  month?: string;

  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  reason?: string;
}
