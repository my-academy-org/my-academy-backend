import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { VideoProcessingService } from './video-processing.service.js';
import { VideoQueueModule } from './video-queue.module.js';
import { redisConnection } from './video-queue.js';
import { VideoProcessor } from './video.processor.js';

// Everything the background worker needs, and nothing of the HTTP API.
@Module({
  imports: [
    BullModule.forRoot({ connection: redisConnection('worker') }),
    PrismaModule,
    StorageModule,
    VideoQueueModule,
  ],
  providers: [VideoProcessingService, VideoProcessor],
})
export class WorkerModule {}
