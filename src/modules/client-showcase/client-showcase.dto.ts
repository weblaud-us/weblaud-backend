import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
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
