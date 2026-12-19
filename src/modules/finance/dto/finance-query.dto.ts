import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { FinanceEntryType } from '../finance.constants';
import { FinanceSubject } from '../schemas/finance-audit.schema';

class PageDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

/** Shared by the transactions list and its CSV export. */
export class FinanceEntryFilterDto extends PageDto {
  @IsOptional()
  @IsEnum(FinanceEntryType)
  type?: FinanceEntryType;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;

  /** A person's id, or 'company' for expenses the company paid itself. */
  @IsOptional()
  @Matches(/^([a-f\d]{24}|company)$/i)
  person?: string;

  /** A year ('2026') or a month ('2026-05'). */
  @IsOptional()
  @Matches(/^\d{4}(-\d{2})?$/)
  period?: string;

  /**
   * Strings, not flags: the API converts query values by type, and
   * Boolean('false') is true.
   */
  @IsOptional()
  @IsIn(['undated', 'deleted', 'review'])
  show?: 'undated' | 'deleted' | 'review';
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;

  /** Text in the description or note. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class FinanceReportQueryDto {
  /** A year. Left out, the report covers everything. */
  @IsOptional()
  @Matches(/^\d{4}$/)
  year?: string;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
}

export class FinanceHistoryQueryDto extends PageDto {
  @IsOptional()
  @IsEnum(FinanceSubject)
  entity?: FinanceSubject;
}
