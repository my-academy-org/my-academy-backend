import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { EnrollmentCodeStatus } from '../../../generated/prisma/enums.js';

export class QueryEnrollmentCodesDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  courseId?: number;

  @IsOptional()
  @IsEnum(EnrollmentCodeStatus)
  status?: EnrollmentCodeStatus;

  // Only applied for a super admin; an academy admin is limited to their tenant.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  tenantId?: number;

  // Matches the code itself.
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 10;
}
