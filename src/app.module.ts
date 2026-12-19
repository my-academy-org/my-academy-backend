import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { UsersModule } from './users/users.module.js';
import { AcademiesModule } from './academies/academies.module.js';
import { CoursesModule } from './courses/courses.module.js';
import { LessonsModule } from './lessons/lessons.module.js';
import { EnrollmentCodesModule } from './enrollment-codes/enrollment-codes.module.js';
import { EnrollmentsModule } from './enrollments/enrollments.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { LandingPageModule } from './landing-page/landing-page.module.js';
import { UploadsModule } from './uploads/uploads.module.js';
import { TenantsModule } from './tenants/tenants.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { MailModule } from './mail/mail.module.js';
import { RedisModule } from './redis/redis.module.js';
import { StorageModule } from './storage/storage.module.js';
import { redisConnection } from './video-processing/video-queue.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Queues only: the jobs run in the background worker (src/worker.ts).
    BullModule.forRoot({ connection: redisConnection('api') }),
    AuthModule,
    UsersModule,
    AcademiesModule,
    CoursesModule,
    LessonsModule,
    EnrollmentCodesModule,
    EnrollmentsModule,
    NotificationsModule,
    LandingPageModule,
    UploadsModule,
    TenantsModule,
    PrismaModule,
    MailModule,
    RedisModule,
    StorageModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
