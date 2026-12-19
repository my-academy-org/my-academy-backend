import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { spawnSync } from 'node:child_process';
import { ffmpegPath } from './video-processing/hls.js';
import { WorkerModule } from './video-processing/worker.module.js';

// Entry point of the background worker (a separate Render service): runs
// video jobs from Redis, with no HTTP server.
async function bootstrap() {
  const logger = new Logger('Worker');

  // Without ffmpeg every job would fail: refuse to start instead.
  const ffmpeg = spawnSync(ffmpegPath(), ['-hide_banner', '-version']);
  if (ffmpeg.status !== 0) {
    throw new Error(`ffmpeg is not runnable at ${ffmpegPath()}: ${ffmpeg.error ?? ffmpeg.stderr}`);
  }
  logger.log(`Using ${String(ffmpeg.stdout).split('\n')[0]} (${ffmpegPath()})`);

  const app = await NestFactory.createApplicationContext(WorkerModule);
  // SIGTERM (a deploy) hands the running job back before exiting.
  app.enableShutdownHooks();
}
await bootstrap();
