import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class DeclineContractDto {
  /** Who is declining — recorded alongside the reason, like a signature is. */
  @IsNotEmpty()
  @IsString()
  @MaxLength(200)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}
