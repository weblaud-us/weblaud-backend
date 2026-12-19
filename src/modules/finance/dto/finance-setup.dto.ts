import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { FinancePersonKind } from '../finance.constants';

const tidy = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

/** A whole person, for adding and for editing. */
export class FinancePersonDto {
  @Transform(tidy)
  @IsString()
  @IsNotEmpty({ message: 'Enter a name.' })
  @MaxLength(80, { message: 'Keep the name under 80 characters.' })
  name: string;

  @IsEnum(FinancePersonKind, { message: 'Choose what this person is.' })
  kind: FinancePersonKind;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Keep the note under 500 characters.' })
  note?: string;
}

export class UpdateFinanceSettingsDto {
  @IsOptional()
  @Transform(tidy)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  addCategory?: string;
  @IsNumber(
    { maxDecimalPlaces: 4 },
    { message: 'Enter the exchange rate as a number, such as 123.' },
  )
  @Min(1, { message: 'The exchange rate is how many BDT one USD costs.' })
  @Max(10_000, { message: 'The exchange rate is how many BDT one USD costs.' })
  defaultRate: number;
}

export class SetFinanceAccessDto {
  @Transform(({ obj }) => obj.isPartner)
  @IsBoolean()
  isPartner: boolean;
}
