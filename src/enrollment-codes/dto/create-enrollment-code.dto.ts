import { IsInt, Max, Min } from 'class-validator';

export class CreateEnrollmentCodeDto {
  // How many codes to generate.
  @IsInt()
  @Min(1)
  @Max(50)
  count: number;
  @IsInt()
  courseId: number;
}
