import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  HttpException,
  Logger,
  ValidationError,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

const ARABIC = /[؀-ۿ]/;

// Keyed by class-validator constraint name. `detail` is the limit or the
// allowed values, taken from the default English message.
const validationMessages: Record<
  string,
  (property: string, detail: string) => string
> = {
  isString: (property) => `${property} يجب أن يكون نصاً`,
  isInt: (property) => `${property} يجب أن يكون رقماً صحيحاً`,
  isNumber: (property) => `${property} يجب أن يكون رقماً`,
  isBoolean: (property) => `${property} يجب أن يكون true أو false`,
  isArray: (property) => `${property} يجب أن يكون قائمة`,
  isNotEmpty: (property) => `${property} مطلوب`,
  isEmail: (property) => `${property} يجب أن يكون بريداً إلكترونياً صحيحاً`,
  isUrl: (property) => `${property} يجب أن يكون رابطاً صحيحاً`,
  matches: (property) => `صيغة ${property} غير صحيحة`,
  min: (property, detail) => `${property} يجب ألا يقل عن ${detail}`,
  max: (property, detail) => `${property} يجب ألا يزيد عن ${detail}`,
  minLength: (property, detail) =>
    `${property} يجب ألا يقل عن ${detail} أحرف`,
  maxLength: (property, detail) =>
    `${property} يجب ألا يزيد عن ${detail} أحرف`,
  isEnum: (property, detail) =>
    `${property} يجب أن يكون واحداً من القيم التالية: ${detail}`,
  isIn: (property, detail) =>
    `${property} يجب أن يكون واحداً من القيم التالية: ${detail}`,
  whitelistValidation: (property) => `الحقل ${property} غير مسموح به`,
};

// For anything that reaches the client without an Arabic message of its own:
// Nest's built-in pipes and guards, unknown routes, unexpected errors.
const statusMessages: Record<number, string> = {
  400: 'طلب غير صحيح',
  401: 'يجب تسجيل الدخول أولاً',
  403: 'ليس لديك صلاحية للوصول إلى هذا المورد',
  404: 'العنصر المطلوب غير موجود',
  405: 'هذه العملية غير مسموح بها',
  409: 'تعارض مع البيانات الحالية',
  413: 'حجم البيانات المرسلة أكبر من المسموح',
  415: 'نوع البيانات المرسلة غير مدعوم',
  422: 'تعذرت معالجة البيانات المرسلة',
  429: 'عدد الطلبات كبير جداً، حاول مرة أخرى لاحقاً',
  500: 'حدث خطأ في الخادم',
  503: 'الخدمة غير متاحة حالياً',
};
const fallbackMessage = 'حدث خطأ غير متوقع';

function translateConstraint(
  property: string,
  constraint: string,
  message: string,
): string {
  // A message written on the decorator is already Arabic.
  if (ARABIC.test(message)) {
    return message;
  }

  const translate = validationMessages[constraint];
  if (!translate) {
    return `قيمة ${property} غير صحيحة`;
  }

  const values = message.split('following values: ')[1];
  const limit = message.replace(property, '').match(/-?\d+(\.\d+)?/)?.[0];
  return translate(property, values ?? limit ?? '');
}

function collectMessages(errors: ValidationError[]): string[] {
  return errors.flatMap((error) => [
    ...Object.entries(error.constraints ?? {}).map(([constraint, message]) =>
      translateConstraint(error.property, constraint, message),
    ),
    ...collectMessages(error.children ?? []),
  ]);
}

// For ValidationPipe: the same response as the default, with Arabic messages.
export function arabicValidationExceptionFactory(errors: ValidationError[]) {
  return new BadRequestException(collectMessages(errors));
}

function hasArabicMessage(message: unknown): boolean {
  return (Array.isArray(message) ? message : [message]).some(
    (item) => typeof item === 'string' && ARABIC.test(item),
  );
}

@Catch()
export class ArabicExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(ArabicExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    if (!(exception instanceof HttpException)) {
      // Errors raised by express middleware (a malformed JSON body, a body
      // that is too large) carry their own status.
      const status = this.middlewareStatus(exception) ?? 500;
      if (status >= 500) {
        this.logger.error(
          exception instanceof Error ? exception.stack : exception,
        );
      }
      return super.catch(this.withStatusMessage(status, {}), host);
    }

    const response = exception.getResponse();
    const body = typeof response === 'string' ? { message: response } : response;
    if (hasArabicMessage((body as { message?: unknown }).message)) {
      return super.catch(exception, host);
    }

    return super.catch(
      this.withStatusMessage(exception.getStatus(), body),
      host,
    );
  }

  private withStatusMessage(status: number, body: object) {
    return new HttpException(
      {
        ...body,
        statusCode: status,
        message: statusMessages[status] ?? fallbackMessage,
      },
      status,
    );
  }

  private middlewareStatus(exception: unknown): number | undefined {
    const status =
      (exception as { statusCode?: unknown } | null)?.statusCode ??
      (exception as { status?: unknown } | null)?.status;
    return typeof status === 'number' && status >= 400 && status < 600
      ? status
      : undefined;
  }
}
