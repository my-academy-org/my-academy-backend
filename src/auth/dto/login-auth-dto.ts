import { IsEmail, MinLength } from "class-validator";

export class LoginAuthDto {
  @IsEmail()
  email: string;
  @MinLength(6, { message: 'كلمة المرور يجب ألا تقل عن 6 أحرف' })
  password: string;
}