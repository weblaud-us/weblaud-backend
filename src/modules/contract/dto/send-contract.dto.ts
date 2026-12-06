import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export enum SendMode {
  /** Notify the client org's admins in the portal. */
  PORTAL = 'portal',
  /** Email a tokenised signing link to someone with no portal account. */
  LINK = 'link',
}

export class SendContractDto {
  @IsOptional()
  @IsEnum(SendMode)
  mode?: SendMode;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  recipientName?: string;

  /** Overrides the stored recipient for this send; also saved back onto it. */
  @IsOptional()
  @IsEmail()
  recipientEmail?: string;
}
