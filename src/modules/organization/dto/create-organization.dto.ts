import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';

export class CreateOrganizationDto {
  @IsNotEmpty()
  @IsString()
  name: string;

  @IsNotEmpty()
  @IsEmail()
  billingEmail: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  taxId?: string;

  @IsOptional()
  @IsString()
  defaultCurrency?: string;

  /** Empty means "work it out from the name when the first invoice is made". */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{0,6}$/, {
    message: 'Invoice code can be up to 6 letters or digits',
  })
  invoiceCode?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
