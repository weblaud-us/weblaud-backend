import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

function trimText() {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
}

/**
 * Logos and screenshots come from `POST /client-showcase/admin/images`, which
 * only returns public https URLs. An empty string clears the image.
 */
function OptionalImageUrl() {
  return applyDecorators(
    IsOptional(),
    trimText(),
    ValidateIf((_, value) => value !== ''),
    IsUrl({ protocols: ['https'], require_protocol: true, disallow_auth: true }),
    MaxLength(2000),
  );
}

class ShowcaseQuoteDto {
  @trimText()
  @IsString()
  @MaxLength(400)
  text: string;

  @trimText()
  @IsString()
  @MaxLength(120)
  author: string;

  @trimText()
  @IsString()
  @MaxLength(120)
  role: string;
}

class ShowcaseLinkDto {
  @trimText()
  @IsString()
  @MaxLength(80)
  label: string;

  @trimText()
  @ValidateIf((_, value) => value !== '')
  @IsUrl({
    protocols: ['http', 'https'],
    require_protocol: true,
    disallow_auth: true,
  })
  @MaxLength(2000)
  url: string;
}

class ShowcaseProjectDto {
  @trimText()
  @IsString()
  @MaxLength(160)
  name: string;

  @trimText()
  @IsString()
  @MaxLength(500)
  summary: string;

  @trimText()
  @IsString()
  @MaxLength(500)
  contribution: string;

  @OptionalImageUrl()
  image?: string;

  @IsOptional()
  @trimText()
  @IsString()
  @MaxLength(200)
  imageAlt?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value
          .map((item) => (typeof item === 'string' ? item.trim() : item))
          .filter((item) => item !== '')
      : value,
  )
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  highlights?: string[];

  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => ShowcaseLinkDto)
  links: ShowcaseLinkDto[];
}

export class SaveClientShowcaseDto {
  @trimText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name: string;

  @OptionalImageUrl()
  logo?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => ShowcaseQuoteDto)
  quote?: ShowcaseQuoteDto;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ShowcaseProjectDto)
  projects: ShowcaseProjectDto[];
}

export class UpdateClientShowcaseDto extends SaveClientShowcaseDto {
  // The global pipe enables implicit conversion, where "false" becomes true.
  @Type(() => Object)
  @IsBoolean()
  published: boolean;
}
