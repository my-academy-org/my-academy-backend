import type { DefaultJobOptions } from 'bullmq';
import 'dotenv/config';

// Shared by the API (which adds jobs) and the worker (which runs them): both
// must use the same Redis and the same queue name.
export const VIDEO_QUEUE = 'video-processing';
export const VIDEO_JOB = 'convert';

export type VideoJob = { mediaId: number };

// One job per media row at a time: adding it again while it waits or runs
// does nothing.
export function videoJobId(mediaId: number) {
  return `media-${mediaId}`;
}

export const VIDEO_JOB_OPTIONS: DefaultJobOptions = {
  // One, two then four minutes apart; FAILED after the fourth.
  attempts: 4,
  backoff: { type: 'exponential', delay: 60_000 },
  // Kept so a video's jobs can be inspected (and failed ones retried).
  removeOnComplete: { age: 7 * 24 * 60 * 60, count: 1000 },
  removeOnFail: { age: 30 * 24 * 60 * 60 },
};

// REDIS_URL as the rest of the app reads it. A rediss:// URL turns on TLS.
// The worker waits on Redis forever; the API fails fast so a request is
// never stuck behind a Redis outage.
export function redisConnection(role: 'api' | 'worker') {
  return {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
    ...(role === 'worker'
      ? { maxRetriesPerRequest: null }
      : { maxRetriesPerRequest: 2, enableOfflineQueue: false }),
  };
}
