import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  MediaProvider,
  MediaStatus,
  MediaType,
} from '../../generated/prisma/enums.js';
import { VIDEO_JOB, VIDEO_QUEUE, VideoJob, videoJobId } from './video-queue.js';

// States in which a job will still run (or is running): nothing to add.
const LIVE_STATES = new Set(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children']);

@Injectable()
export class VideoQueueService {
  private readonly logger = new Logger(VideoQueueService.name);

  constructor(
    @InjectQueue(VIDEO_QUEUE) private readonly queue: Queue<VideoJob>,
    private readonly prismaService: PrismaService,
  ) {}

  // Queues a video for conversion. Never throws: returns false when Redis
  // could not be reached, and reconcile() queues the video later.
  async enqueue(mediaId: number) {
    const jobId = videoJobId(mediaId);
    try {
      const previous = await this.queue.getJob(jobId);
      if (previous) {
        const state = await previous.getState();
        if (LIVE_STATES.has(state)) {
          return true;
        }
        // A finished job keeps its id; it must go for the video to be
        // converted again (saved again after it FAILED).
        await previous.remove();
      }
      await this.queue.add(VIDEO_JOB, { mediaId }, { jobId });
      this.logger.log(`Video #${mediaId} queued (job ${jobId})`);
      return true;
    } catch (error) {
      this.logger.error(`Could not queue video #${mediaId}: ${error}`);
      return false;
    }
  }

  // How far the video's conversion has got, from 0 to 100. Null when there
  // is no job to ask (Redis unreachable, or the job is gone).
  async getProgress(mediaId: number): Promise<number | null> {
    try {
      const job = await this.queue.getJob(videoJobId(mediaId));
      return typeof job?.progress === 'number' ? job.progress : job ? 0 : null;
    } catch (error) {
      this.logger.error(`Could not read progress of video #${mediaId}: ${error}`);
      return null;
    }
  }

  // Brings PROCESSING rows and their jobs back in line: queues the ones
  // whose job is missing (Redis was down when they were saved, or emptied)
  // and marks FAILED the ones whose job failed without saying so (the worker
  // died while running it too many times).
  async reconcile() {
    const pending = await this.prismaService.media.findMany({
      where: {
        status: MediaStatus.PROCESSING,
        provider: MediaProvider.BACKBLAZE,
        type: MediaType.VIDEO,
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    let queued = 0;
    let failed = 0;
    for (const { id } of pending) {
      const job = await this.queue.getJob(videoJobId(id));
      const state = job ? await job.getState() : 'missing';
      if (LIVE_STATES.has(state)) {
        continue;
      }
      if (state === 'failed') {
        await this.prismaService.media.updateMany({
          where: { id, status: MediaStatus.PROCESSING },
          data: { status: MediaStatus.FAILED },
        });
        failed++;
      } else if (await this.enqueue(id)) {
        queued++;
      }
    }
    if (queued || failed) {
      this.logger.log(`Reconciled videos: ${queued} queued, ${failed} marked FAILED`);
    }
  }
}
