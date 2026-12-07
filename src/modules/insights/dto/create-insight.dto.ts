import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { INSIGHT_PRODUCTS, InsightCategory, InsightImage, InsightProduct } from '../schemas/insight.schema';

export class InsightImageDto implements InsightImage {
  @IsString()
  @Matches(/^(?:https?:\/\/[^/\s]+\/|\/?uploads\/)[^\s]+$/i)
  url: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(250)
  alt: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;

  @IsInt()
  @Min(1)
  width: number;

  @IsInt()
  @Min(1)
  height: number;
}

class InsightAuthorDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsString()
  @IsNotEmpty()
  role: string;

  @IsOptional()
  @IsString()
  avatarUrl?: string;
}

class InsightContentSectionDto {
  @IsString()
  @IsNotEmpty()
  heading: string;

  @IsString()
  @IsNotEmpty()
  text: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => InsightImageDto)
  image?: InsightImageDto;
}

export class CreateInsightDto {
  @IsOptional()
  @IsString()
  slug?: string;

  @IsString()
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsNotEmpty()
  summary: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => InsightImageDto)
  coverImage?: InsightImageDto | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  seoTitle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  seoDescription?: string;

  @IsOptional()
  @IsIn([...INSIGHT_PRODUCTS])
  relatedProduct?: InsightProduct | null;

  @IsEnum(InsightCategory)
  category: InsightCategory;

  @IsString()
  @IsNotEmpty()
  readTime: string;

  @IsDateString()
  publishedAt: string;

  @ValidateNested()
  @Type(() => InsightAuthorDto)
  author: InsightAuthorDto;

  @IsString()
  @IsNotEmpty()
  directAnswer: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  keyTakeaways?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InsightContentSectionDto)
  content?: InsightContentSectionDto[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
