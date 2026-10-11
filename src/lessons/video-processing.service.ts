import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegModule from 'ffmpeg-static';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import {
  MediaProvider,
  MediaStatus,
  MediaType,
} from '../../generated/prisma/enums.js';

// ffmpeg reads the original file from Backblaze for as long as it converts.
const INPUT_URL_TTL = 6 * 60 * 60;
const SEGMENT_SECONDS = 6;
const UPLOADS_AT_ONCE = 4;

const PLAYLIST_FILE = 'index.m3u8';
const KEY_FILE = 'enc.key';
const KEY_INFO_FILE = 'key.info';

// Written into the playlist as the key's address. Relative to the playlist's
// own URL (/lessons/:id/video), so it resolves to /lessons/:id/video/key.
const KEY_URI = 'video/key';

// The package is CommonJS: its default import is the path of the binary
// itself, which its type declarations get wrong under ESM.
const ffmpegStatic = ffmpegModule as unknown as string | null;

// Where the encrypted segments of a video are stored.
export function hlsPrefix(videoKey: string) {
  return `${videoKey}.hls/`;
}

function ffmpeg(args: string[], cwd?: string) {
  return new Promise<{ code: number | null; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.env.FFMPEG_PATH ?? ffmpegStatic ?? 'ffmpeg',
        ['-hide_banner', '-nostdin', ...args],
        { cwd, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let stderr = '';
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stderr }));
    },
  );
}

// Converts `input` (a path or URL) into AES-128 encrypted HLS inside `dir`
// and returns the playlist. Segments are named 00000.ts, 00001.ts, ...
export async function convertToHls(input: string, dir: string, key: Buffer) {
  await writeFile(join(dir, KEY_FILE), key);
  await writeFile(join(dir, KEY_INFO_FILE), `${KEY_URI}\n${KEY_FILE}\n`);

  // With no output ffmpeg only prints what the file contains. Streams every
  // browser plays are copied as they are, which costs almost no CPU; anything
  // else is re-encoded.
  const { stderr: info } = await ffmpeg(['-i', input]);
  const copyVideo = /Video: h264\b[^\n]*\byuvj?420p\b/.test(info);
  const copyAudio = /Audio: aac\b/.test(info);

  const { code, stderr } = await ffmpeg(
    [
      '-loglevel', 'error',
      '-y',
      '-i', input,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      ...(copyVideo
        ? ['-c:v', 'copy']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p']),
      '-c:a', copyAudio ? 'copy' : 'aac',
      '-f', 'hls',
      '-hls_time', String(SEGMENT_SECONDS),
      '-hls_playlist_type', 'vod',
      '-hls_key_info_file', KEY_INFO_FILE,
      '-hls_segment_filename', '%05d.ts',
      PLAYLIST_FILE,
    ],
    dir,
  );
  if (code !== 0) {
    throw new Error(`ffmpeg failed (${code}): ${stderr.trim().slice(-2000)}`);
  }

  return readFile(join(dir, PLAYLIST_FILE), 'utf8');
}

// Turns uploaded videos into encrypted HLS, one at a time, inside this
// process. Run a single API instance, or two would convert the same video.
@Injectable()
export class VideoProcessingService implements OnApplicationBootstrap {
  private readonly logger = new Logger(VideoProcessingService.name);
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  // Picks up the videos a restart interrupted.
  async onApplicationBootstrap() {
    const pending = await this.prismaService.media.findMany({
      where: {
        status: MediaStatus.PROCESSING,
        provider: MediaProvider.BACKBLAZE,
        type: MediaType.VIDEO,
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    for (const media of pending) {
      this.enqueue(media.id);
    }
  }

  enqueue(mediaId: number) {
    this.queue = this.queue.then(() => this.process(mediaId));
  }

  private async process(mediaId: number) {
    const dir = await mkdtemp(join(tmpdir(), 'hls-'));
    try {
      const media = await this.prismaService.media.findUnique({
        where: { id: mediaId },
        select: { publicId: true, status: true },
      });
      if (!media?.publicId || media.status !== MediaStatus.PROCESSING) {
        return;
      }

      const key = randomBytes(16);
      const playlist = await convertToHls(
        await this.storageService.getDownloadUrl(media.publicId, INPUT_URL_TTL),
        dir,
        key,
      );

      const segments = (await readdir(dir)).filter((f) => f.endsWith('.ts'));
      const prefix = hlsPrefix(media.publicId);
      for (let i = 0; i < segments.length; i += UPLOADS_AT_ONCE) {
        await Promise.all(
          segments
            .slice(i, i + UPLOADS_AT_ONCE)
            .map(async (name) =>
              this.storageService.upload(
                prefix + name,
                await readFile(join(dir, name)),
                'video/mp2t',
              ),
            ),
        );
      }

      await this.prismaService.media.update({
        where: { id: mediaId },
        data: { status: MediaStatus.READY, hlsKey: key, hlsPlaylist: playlist },
      });
      this.logger.log(`Video #${mediaId} is ready (${segments.length} segments)`);
    } catch (error) {
      this.logger.error(`Could not convert video #${mediaId}: ${error}`);
      // The row may be gone if its lesson was deleted meanwhile.
      await this.prismaService.media
        .updateMany({
          where: { id: mediaId },
          data: { status: MediaStatus.FAILED },
        })
        .catch(() => {});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
