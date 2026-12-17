import {
  IsEmail,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  Matches,
} from 'class-validator';

export class ConversionDto {
  @IsIn(['contact', 'estimates', 'audits']) source:
    'contact' | 'estimates' | 'audits';
  @IsMongoId() id: string;
  @IsOptional() @IsMongoId() organization?: string;
  @IsString() @Matches(/\S/) @MaxLength(180) organizationName: string;
  @IsEmail() email: string;
  @IsString() @Matches(/\S/) @MaxLength(100) firstName: string;
  @IsString() @Matches(/\S/) @MaxLength(100) lastName: string;
}

export class KickoffDto {
  @IsInt() @Min(0) revision: number;
  @IsIn(['complete', 'skip', 'reopen', 'activate']) action:
    'complete' | 'skip' | 'reopen' | 'activate';
  @IsOptional() @IsString() @MaxLength(40) step?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
