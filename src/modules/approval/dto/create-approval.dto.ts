import {
  IsDateString,
  IsEnum,
  MaxLength,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';
import { ApprovalSubjectType } from '../schemas/approval.schema';

export class CreateApprovalDto {
  @IsNotEmpty()
  @IsEnum(ApprovalSubjectType)
  subjectType: ApprovalSubjectType;

  @IsOptional()
  @IsMongoId()
  subjectId?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  dueDate?: string;

  @IsNotEmpty()
  @MaxLength(200)
  @IsString()
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;
}
