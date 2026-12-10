import {
  ArrayUnique,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { PaymentMethod } from '../payment-methods';

export class UpdateInvoiceSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  companyName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  companyEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  companyPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  paymentHeading?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  paymentCurrency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  accountHolder?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  accountType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  routingNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  accountNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  swiftBic?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  paymentHint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  paymentNotes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  wiseLink?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  paypalLink?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  otherName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  otherLink?: string;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsEnum(PaymentMethod, { each: true })
  defaultPaymentMethods?: PaymentMethod[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  defaultTerms?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(120)
  closingLine?: string;
}
