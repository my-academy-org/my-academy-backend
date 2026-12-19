import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { DelayedError, Job } from 'bullmq';
import { redactSecrets } from './hls.js';
import { VideoProcessingService } from './video-processing.service.js';
import { VideoQueueService } from './video-queue.service.js';
import { VIDEO_QUEUE, VideoJob } from './video-queue.js';
import 'dotenv/config';

// Converting is CPU and disk heavy: one video at a time unless told more.
const CONCURRENCY = Math.max(1, Number(process.env.VIDEO_WORKER_CONCURRENCY) || 1);
const RECONCILE_EVERY = 5 * 60 * 1000;
const OLD_WORK = 2 * 24 * 60 * 60 * 1000;

@Processor(VIDEO_QUEUE, {
  concurrency: CONCURRENCY,
  // The lock is renewed while ffmpeg runs; a dead worker's job is taken
  // over after this long. Stalling (a crash or a kill) is allowed twice.
  lockDuration: 60_000,
  maxStalledCount: 2,
})
export class VideoProcessor
  extends WorkerHost
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(VideoProcessor.name);
  private shuttingDown = false;
  private reconcileTimer?: NodeJS.Timeout;

  constructor(
    private readonly videoProcessingService: VideoProcessingService,
    private readonly videoQueueService: VideoQueueService,
  ) {
    super();
  }

  async onApplicationBootstrap() {
    this.logger.log(`Video worker started (concurrency ${CONCURRENCY})`);
    await this.videoProcessingService.removeOldWork(OLD_WORK);
    const reconcile = () =>
      this.videoQueueService
        .reconcile()
        .catch((error) => this.logger.error(`Reconcile failed: ${error}`));
    await reconcile();
    this.reconcileTimer = setInterval(reconcile, RECONCILE_EVERY);
  }

  // Render stops the worker on every deploy: kill ffmpeg and put the job
  // back without spending one of its attempts.
  onModuleDestroy() {
    this.shuttingDown = true;
    clearInterval(this.reconcileTimer);
    this.worker.cancelAllJobs('worker shutting down');
  }

  async process(job: Job<VideoJob>, token?: string, signal?: AbortSignal) {
    const { mediaId } = job.data;
    this.logger.log(
      `Video #${mediaId}: picked up job ${job.id} (attempt ${job.attemptsMade + 1}/${job.opts.attempts ?? 1})`,
    );
    try {
      const result = await this.videoProcessingService.process(mediaId, {
        signal,
        onProgress: (percent) => job.updateProgress(percent),
      });
      await job.updateProgress(100);
      return result;
    } catch (error) {
      if (this.shuttingDown && signal?.aborted && token) {
        await job.moveToDelayed(Date.now() + 5000, token);
        this.logger.warn(`Video #${mediaId}: interrupted by shutdown, requeued`);
        throw new DelayedError();
      }
      // Kept on the job (failedReason), so no secrets in it.
      throw new Error(redactSecrets(String((error as Error)?.message ?? error)));
    }
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job<VideoJob>, result: unknown) {
    this.logger.log(
      `Video #${job.data.mediaId}: job ${job.id} completed ${JSON.stringify(result)}`,
    );
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<VideoJob> | undefined, error: Error) {
    if (!job) {
      return;
    }
    const final = job.attemptsMade >= (job.opts.attempts ?? 1);
    this.logger.error(
      `Video #${job.data.mediaId}: attempt ${job.attemptsMade} failed${final ? ' (final, marked FAILED)' : ', will retry'}: ${error.message}`,
    );
    if (final) {
      await this.videoProcessingService
        .markFailed(job.data.mediaId)
        .catch((e) => this.logger.error(`Could not mark video FAILED: ${e}`));
    }
  }
}
