import {
  ArgumentsHost,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateEnrollmentCodeDto } from '../enrollment-codes/dto/create-enrollment-code.dto.js';
import { UpdateEnrollmentCodeDto } from '../enrollment-codes/dto/update-enrollment-code.dto.js';
import { LoginAuthDto } from '../auth/dto/login-auth-dto.js';
import {
  ArabicExceptionFilter,
  arabicValidationExceptionFactory,
} from './arabic-errors.js';

async function validationMessages(dto: object) {
  const exception = arabicValidationExceptionFactory(await validate(dto));
  return (exception.getResponse() as { message: string[] }).message;
}

function runFilter(exception: unknown) {
  const reply = vi.fn();
  const filter = new ArabicExceptionFilter({
    reply,
    isHeadersSent: () => false,
    end: vi.fn(),
  } as never);
  const host = {
    getArgByIndex: () => ({}),
    switchToHttp: () => ({ getResponse: () => ({}) }),
  } as unknown as ArgumentsHost;

  filter.catch(exception, host);
  return reply.mock.calls[0] as [unknown, { message: string }, number];
}

describe('arabicValidationExceptionFactory', () => {
  it('translates default messages and keeps their limits', async () => {
    const dto = plainToInstance(CreateEnrollmentCodeDto, {
      count: 51,
      courseId: 'x',
    });

    expect(await validationMessages(dto)).toEqual([
      'count يجب ألا يزيد عن 50',
      'courseId يجب أن يكون رقماً صحيحاً',
    ]);
  });

  it('lists the allowed values', async () => {
    const dto = plainToInstance(UpdateEnrollmentCodeDto, { status: 'USED' });

    expect(await validationMessages(dto)).toEqual([
      'status يجب أن يكون واحداً من القيم التالية: AVAILABLE, DISABLED',
    ]);
  });

  it('keeps a message written on the decorator', async () => {
    const dto = plainToInstance(LoginAuthDto, {
      email: 'a@b.com',
      password: '123',
    });

    expect(await validationMessages(dto)).toEqual([
      'كلمة المرور يجب ألا تقل عن 6 أحرف',
    ]);
  });
});

describe('ArabicExceptionFilter', () => {
  it('leaves an Arabic message alone', () => {
    const [, body, status] = runFilter(
      new NotFoundException('الكورس رقم 5 غير موجود'),
    );

    expect(status).toBe(404);
    expect(body.message).toBe('الكورس رقم 5 غير موجود');
  });

  it('replaces a built-in English message', () => {
    const [, body, status] = runFilter(new UnauthorizedException());

    expect(status).toBe(401);
    expect(body.message).toBe('يجب تسجيل الدخول أولاً');
  });

  it('answers an unexpected error with 500', () => {
    const [, body, status] = runFilter(new Error('boom'));

    expect(status).toBe(500);
    expect(body.message).toBe('حدث خطأ في الخادم');
  });

  it('keeps the status of a middleware error', () => {
    const [, body, status] = runFilter(
      Object.assign(new SyntaxError('Unexpected token'), { statusCode: 400 }),
    );

    expect(status).toBe(400);
    expect(body.message).toBe('طلب غير صحيح');
  });
});
