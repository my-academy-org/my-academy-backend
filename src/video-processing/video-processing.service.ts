import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { MediaStatus } from '../../generated/prisma/enums.js';
import { convertToHls, hlsPrefix, playlistSegments } from './hls.js';

// ffmpeg reads the original file from Backblaze for as long as it converts.
const INPUT_URL_TTL = 6 * 60 * 60;
const UPLOADS_AT_ONCE = 4;
const UPLOAD_TRIES = 3;

// Converted files of an attempt, kept until the video is READY (or finally
// FAILED) so a retry on the same machine only uploads what is missing.
const WORK_ROOT = join(tmpdir(), 'my-academy-hls');

export type ProcessResult =
  | { status: 'ready'; segments: number; converted: boolean }
  | { status: 'skipped'; reason: string };

type Options = {
  signal?: AbortSignal;
  onProgress?: (percent: number) => Promise<unknown> | unknown;
};

// Turns an uploaded video into encrypted HLS on Backblaze. Safe to run again
// for the same video at any point:
// - after converting, the key and playlist are saved on the row while it is
//   still PROCESSING (they are only served once it is READY), so a retry can
//   finish the uploads instead of converting again;
// - segments already on Backblaze are not uploaded again;
// - each attempt's segments have their own names, so a new conversion never
//   mixes with an old one, and old ones are only deleted once READY.
@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  async process(mediaId: number, { signal, onProgress }: Options = {}) {
    const media = await this.prismaService.media.findUnique({
      where: { id: mediaId },
      select: { publicId: true, status: true, hlsKey: true, hlsPlaylist: true },
    });
    if (!media?.publicId) {
      return skipped('media row or source key is gone');
    }
    if (media.status === MediaStatus.READY) {
      return skipped('already READY');
    }
    if (media.status === MediaStatus.FAILED) {
      // Only queued again on purpose (the video was saved again).
      await this.prismaService.media.update({
        where: { id: mediaId },
        data: { status: MediaStatus.PROCESSING },
      });
    }

    const prefix = hlsPrefix(media.publicId);
    const stored = await this.storageService.list(prefix);

    // 1. A previous attempt converted this video: finish it when every
    //    segment is on Backblaze or still on this machine's disk.
    if (media.hlsKey && media.hlsPlaylist) {
      const segments = playlistSegments(media.hlsPlaylist);
      const dir = workDir(mediaId, runOf(segments));
      const missing = segments.filter((name) => !stored.has(prefix + name));
      if (missing.length === 0 || (await hasFiles(dir, missing))) {
        this.logger.log(
          `Video #${mediaId}: reusing converted output, ${missing.length}/${segments.length} segments to upload`,
        );
        await this.upload(dir, prefix, segments, stored, { signal, onProgress });
        await this.verify(prefix, segments, dir);
        return this.finish(mediaId, prefix, segments, false);
      }
    }

    // 2. Convert from scratch.
    const run = randomBytes(4).toString('hex');
    await this.removeWork(mediaId);
    const dir = workDir(mediaId, run);
    await mkdir(dir, { recursive: true });

    this.logger.log(`Video #${mediaId}: converting`);
    const key = randomBytes(16);
    // Converting is the first half of the job, uploading the second.
    let reported = 0;
    const playlist = await convertToHls(
      await this.storageService.getDownloadUrl(media.publicId, INPUT_URL_TTL),
      dir,
      key,
      {
        segmentPrefix: `${run}-`,
        signal,
        onProgress: (fraction) => {
          const percent = Math.floor(fraction * 50);
          if (percent > reported) {
            reported = percent;
            // Reporting must never stop the conversion.
            void Promise.resolve(onProgress?.(percent)).catch(() => undefined);
          }
        },
      },
    );
    const segments = playlistSegments(playlist);
    if (segments.length === 0) {
      throw new Error('ffmpeg produced no segments');
    }
    await onProgress?.(50);

    // Not playable yet: findReadyVideo() only serves READY rows.
    await this.prismaService.media.update({
      where: { id: mediaId },
      data: { hlsKey: key, hlsPlaylist: playlist },
    });

    await this.upload(dir, prefix, segments, stored, { signal, onProgress });
    await this.verify(prefix, segments, dir);
    return this.finish(mediaId, prefix, segments, true);
  }

  // Called once a video's job has run out of attempts.
  async markFailed(mediaId: number) {
    await this.prismaService.media.updateMany({
      where: { id: mediaId, status: MediaStatus.PROCESSING },
      data: { status: MediaStatus.FAILED },
    });
    await this.removeWork(mediaId);
  }

  // Converted files left behind by a crash or a deploy.
  async removeOldWork(olderThanMs: number) {
    const dirs = await readdir(WORK_ROOT).catch(() => []);
    for (const name of dirs) {
      const path = join(WORK_ROOT, name);
      const info = await stat(path).catch(() => null);
      if (info && Date.now() - info.mtimeMs > olderThanMs) {
        await rm(path, { recursive: true, force: true });
      }
    }
  }

  private async removeWork(mediaId: number) {
    const dirs = await readdir(WORK_ROOT).catch(() => []);
    for (const name of dirs) {
      if (name.startsWith(`media-${mediaId}-`)) {
        await rm(join(WORK_ROOT, name), { recursive: true, force: true });
      }
    }
  }

  private async upload(
    dir: string,
    prefix: string,
    segments: string[],
    stored: Map<string, number>,
    { signal, onProgress }: Options,
  ) {
    const missing = segments.filter((name) => !stored.has(prefix + name));
    for (let i = 0; i < missing.length; i += UPLOADS_AT_ONCE) {
      signal?.throwIfAborted();
      await Promise.all(
        missing.slice(i, i + UPLOADS_AT_ONCE).map(async (name) => {
          const body = await readFile(join(dir, name));
          await this.withTries(() =>
            this.storageService.upload(prefix + name, body, 'video/mp2t'),
          );
        }),
      );
      const done = Math.min(i + UPLOADS_AT_ONCE, missing.length);
      await onProgress?.(50 + Math.floor((45 * done) / missing.length));
    }
  }

  // Every segment the playlist lists is on Backblaze, with the size it has
  // on disk (when the files are still here).
  private async verify(prefix: string, segments: string[], dir: string) {
    const stored = await this.storageService.list(prefix);
    for (const name of segments) {
      const size = stored.get(prefix + name);
      const local = await stat(join(dir, name)).catch(() => null);
      if (!size || (local && local.size !== size)) {
        throw new Error(`segment ${name} is missing or incomplete on storage`);
      }
    }
  }

  private async finish(
    mediaId: number,
    prefix: string,
    segments: string[],
    converted: boolean,
  ): Promise<ProcessResult> {
    const { count } = await this.prismaService.media.updateMany({
      where: { id: mediaId, status: MediaStatus.PROCESSING },
      data: { status: MediaStatus.READY },
    });
    await this.removeWork(mediaId);

    if (count === 0) {
      // Its lesson was deleted meanwhile: remove what was uploaded after the
      // lesson deleted the video's files.
      const exists = await this.prismaService.media.findUnique({
        where: { id: mediaId },
        select: { id: true },
      });
      if (!exists) {
        await this.storageService.deletePrefix(prefix);
      }
      return skipped('row changed or was deleted while processing');
    }

    // Segments of earlier attempts, now that this one is READY.
    const keep = new Set(segments.map((name) => prefix + name));
    const stale = [...(await this.storageService.list(prefix)).keys()].filter(
      (key) => !keep.has(key),
    );
    for (const key of stale) {
      await this.storageService
        .delete(key)
        .catch((error) =>
          this.logger.warn(`Could not delete stale segment ${key}: ${error}`),
        );
    }

    return { status: 'ready', segments: segments.length, converted } as const;
  }

  private async withTries(upload: () => Promise<void>) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await upload();
      } catch (error) {
        if (attempt >= UPLOAD_TRIES) {
          throw error;
        }
        await sleep(2000 * attempt);
      }
    }
  }
}

function skipped(reason: string): ProcessResult {
  return { status: 'skipped', reason };
}

function workDir(mediaId: number, run: string) {
  return join(WORK_ROOT, `media-${mediaId}-${run}`);
}

// The attempt a segment belongs to: "<run>-00000.ts" -> "<run>". Segments of
// videos converted before runs existed are just "00000.ts".
function runOf(segments: string[]) {
  return /^([0-9a-f]+)-\d+\.ts$/.exec(segments[0] ?? '')?.[1] ?? 'legacy';
}

async function hasFiles(dir: string, names: string[]) {
  const present = new Set(await readdir(dir).catch(() => []));
  return names.every((name) => present.has(name));
}
