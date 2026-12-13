import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { InvoiceType, InvoiceUnit } from '../schemas/invoice.schema';
import { LineItemDto } from './line-item.dto';
import { PaymentMethod } from 'src/modules/invoice-settings/payment-methods';

export class CreateInvoiceDto {
  @IsNotEmpty()
  @IsMongoId()
  organization: string;

  @IsNotEmpty()
  @IsMongoId()
  project: string;

  /** Left out, the next number in the client's own sequence is used — see InvoiceService.nextNumber. */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9-]{1,29}$/, {
    message: 'Invoice number can only use letters, digits and hyphens',
  })
  number?: string;

  @IsOptional()
  @IsEnum(InvoiceType)
  type?: InvoiceType;

  @IsOptional()
  @IsString()
  subject?: string;

  @IsOptional()
  @IsString()
  reference?: string;

  @IsOptional()
  @IsString()
  billToName?: string;

  @IsOptional()
  @IsEnum(InvoiceUnit)
  unit?: InvoiceUnit;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineItemDto)
  lineItems: LineItemDto[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  tax?: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsNotEmpty()
  @IsDateString()
  issueDate: string;

  @IsNotEmpty()
  @IsDateString()
  dueDate: string;

  @IsOptional()
  @IsBoolean()
  dueOnReceipt?: boolean;

  @IsOptional()
  @IsString()
  notes?: string;

  /** Left out, the default terms from InvoiceSettings are used. An empty list means none. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  terms?: string[];

  /** Left out, the default methods from InvoiceSettings are used. An empty list means none. */
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsEnum(PaymentMethod, { each: true })
  paymentMethods?: PaymentMethod[];

  @IsOptional()
  @IsBoolean()
  recurring?: boolean;

  @ValidateIf((o) => o.recurring === true)
  @IsNotEmpty()
  @IsNumber()
  @IsPositive()
  recurrenceIntervalDays?: number;
}
