import { IsIn } from 'class-validator';
import { EnrollmentCodeStatus } from '../../../generated/prisma/enums.js';

// Only the status changes, and only between available and disabled: a code
// becomes USED by being redeemed.
export class UpdateEnrollmentCodeDto {
  @IsIn([EnrollmentCodeStatus.AVAILABLE, EnrollmentCodeStatus.DISABLED])
  status: EnrollmentCodeStatus;
}
