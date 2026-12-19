import { Module } from '@nestjs/common';
import { LessonsService } from './lessons.service.js';
import { LessonsController } from './lessons.controller.js';
import { VideoQueueModule } from '../video-processing/video-queue.module.js';

@Module({
  // Videos are converted by the background worker (src/worker.ts).
  imports: [VideoQueueModule],
  controllers: [LessonsController],
  providers: [LessonsService],
})
export class LessonsModule {}
