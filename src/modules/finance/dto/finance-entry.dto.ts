import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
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
import { FinanceCurrency, FinanceEntryType } from '../finance.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * A whole entry, for adding and for editing: an edit sends every field, so
 * there is no question of what an omitted one means. Which fields a type needs
 * is checked in FinanceService.checkEntry.
 */
export class FinanceEntryDto {
  @IsEnum(FinanceEntryType, { message: 'Choose what kind of entry this is.' })
  type: FinanceEntryType;

  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'Enter the amount as a number with at most 2 decimals.' },
  )
  @Min(0.01, { message: 'The amount must be above 0.' })
  @Max(1_000_000_000, { message: 'That amount is too large.' })
  amount: number;

  @IsEnum(FinanceCurrency, { message: 'Choose BDT or USD.' })
  currency: FinanceCurrency;

  @IsNumber(
    { maxDecimalPlaces: 4 },
    { message: 'Enter the exchange rate as a number, such as 123.' },
  )
  @Min(1, { message: 'The exchange rate is how many BDT one USD costs.' })
  @Max(10_000, { message: 'The exchange rate is how many BDT one USD costs.' })
  rate: number;

  /** 'YYYY-MM-DD'. Only an imported entry that never had a date may go without. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Choose a date.' })
  date?: string;

  /** Keep only the month of `date`. */
  @IsOptional()
  @IsBoolean()
  monthOnly?: boolean;

  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Enter a description.' })
  @MaxLength(200, { message: 'Keep the description under 200 characters.' })
  description: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  clientSource?: string;
  @IsOptional()
  @Transform(({ obj }) => obj.confirmPayer)
  @IsBoolean()
  confirmPayer?: boolean;

  @IsOptional()
  @IsMongoId({ message: 'Choose a person from the list.' })
  person?: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Keep the note under 1,000 characters.' })
  note?: string;
}

export class UpdateFinanceEntryDto extends FinanceEntryDto {
  /** The version the editor was looking at. */
  @IsInt()
  version: number;
}

export class RestoreFinanceEntryDto {
  @IsInt()
  version: number;
}

export class DeleteFinanceEntryDto extends RestoreFinanceEntryDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Say why you are deleting this entry.' })
  @MaxLength(300, { message: 'Keep the reason under 300 characters.' })
  reason: string;
}
