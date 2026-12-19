import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import {
  ArabicExceptionFilter,
  arabicValidationExceptionFactory,
} from './helpers/arabic-errors.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
  });
  
    app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: arabicValidationExceptionFactory,
    }),
  );

  // Every error message that reaches a client is in Arabic.
  app.useGlobalFilters(
    new ArabicExceptionFilter(app.get(HttpAdapterHost).httpAdapter),
  );


  app.use(cookieParser());

  // Cookies are only sent cross-origin when the origin is echoed back
  // explicitly (no "*") together with Allow-Credentials.
  const extraOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const platformOrigin = /^https:\/\/([a-z0-9-]+\.)?my-academy\.online$/;

  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      const allowed =
        !origin || platformOrigin.test(origin) || extraOrigins.includes(origin);
      callback(null, allowed);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  // Lets the video worker hand its running job back when the app stops.
  app.enableShutdownHooks();

  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
