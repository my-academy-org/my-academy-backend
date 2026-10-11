import { Module } from '@nestjs/common';
import { LessonsService } from './lessons.service.js';
import { LessonsController } from './lessons.controller.js';
import { VideoProcessingService } from './video-processing.service.js';

@Module({
  controllers: [LessonsController],
  providers: [LessonsService, VideoProcessingService],
})
export class LessonsModule {}
