import { Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
} from 'class-validator';
import { TenantPlan } from '../../../generated/prisma/enums.js';

export class UpdateAcademyDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  // Subdomain: <slug>.myacademy.com
  @IsOptional()
  @IsString()
  @MaxLength(63)
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    message: 'الرابط (slug) يجب أن يحتوي على حروف إنجليزية صغيرة وأرقام وشرطات فقط',
  })
  slug?: string;

  @IsOptional()
  @IsEnum(TenantPlan)
  plan?: TenantPlan;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  templateId?: number;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsUrl()
  logoUrl?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  address?: string;
}
