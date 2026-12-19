import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { VideoQueueService } from './video-queue.service.js';
import { VIDEO_JOB_OPTIONS, VIDEO_QUEUE } from './video-queue.js';

// The video queue as both the API and the worker see it. The Redis
// connection comes from BullModule.forRoot() in each one's root module.
@Module({
  imports: [
    BullModule.registerQueue({
      name: VIDEO_QUEUE,
      defaultJobOptions: VIDEO_JOB_OPTIONS,
    }),
  ],
  providers: [VideoQueueService],
  exports: [VideoQueueService],
})
export class VideoQueueModule {}
