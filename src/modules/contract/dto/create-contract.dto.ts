import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ContractType } from '../schemas/contract.schema';

/**
 * Multipart form fields arrive as strings ("true"/"false"/""), so booleans
 * need coercing before @IsBoolean sees them — this DTO is only ever bound
 * from a FileInterceptor request.
 */
const toBoolean = ({ value }: { value: unknown }) => {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 'on' || value === '1') return true;
  if (value === 'false' || value === 'off' || value === '0') return false;
  return value;
};

/** Empty multipart fields come through as "" — treat them as absent. */
const emptyToUndefined = ({ value }: { value: unknown }) =>
  value === '' ? undefined : value;

export class CreateContractDto {
  /**
   * Optional: a quotation or NDA can go to a prospect who has no
   * organization yet. The schema requires an organization *or* a recipient
   * email, so one of the two must be present.
   */
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsMongoId()
  organization?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsMongoId()
  project?: string;

  @IsOptional()
  @IsEnum(ContractType)
  type?: ContractType;

  @IsNotEmpty()
  @IsString()
  title: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  validUntil?: string;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  requiresCountersign?: boolean;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  @MaxLength(200)
  recipientName?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEmail()
  recipientEmail?: string;
}
