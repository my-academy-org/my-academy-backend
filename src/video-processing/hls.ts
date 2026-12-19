import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import ffmpegModule from 'ffmpeg-static';

const SEGMENT_SECONDS = 6;

const PLAYLIST_FILE = 'index.m3u8';
const KEY_FILE = 'enc.key';
const KEY_INFO_FILE = 'key.info';

// Written into the playlist as the key's address. Relative to the playlist's
// own URL (/lessons/:id/video), so it resolves to /lessons/:id/video/key.
const KEY_URI = 'video/key';

// The package is CommonJS: its default import is the path of the binary
// itself, which its type declarations get wrong under ESM.
const ffmpegStatic = ffmpegModule as unknown as string | null;

export function ffmpegPath() {
  return process.env.FFMPEG_PATH ?? ffmpegStatic ?? 'ffmpeg';
}

// Where the encrypted segments of a video are stored.
export function hlsPrefix(videoKey: string) {
  return `${videoKey}.hls/`;
}

// The segment file names a playlist lists, in order.
export function playlistSegments(playlist: string) {
  return playlist
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

// Signed URLs carry credentials: they never go into logs or saved errors.
export function redactSecrets(text: string) {
  return text
    .replace(/https?:\/\/[^\s"']+\?[^\s"']*X-Amz-[^\s"']*/g, '<signed-url>')
    .replace(
      /X-Amz-(Credential|Signature|Security-Token)=[^&\s"']+/g,
      'X-Amz-$1=<redacted>',
    );
}

// Runs ffmpeg; aborting `signal` kills it. `onStdout` gets each line ffmpeg
// prints to stdout (where -progress writes).
export function ffmpeg(
  args: string[],
  cwd?: string,
  signal?: AbortSignal,
  onStdout?: (line: string) => void,
) {
  return new Promise<{ code: number | null; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', ...args], {
        cwd,
        stdio: ['ignore', onStdout ? 'pipe' : 'ignore', 'pipe'],
        signal,
        killSignal: 'SIGKILL',
      });
      let stderr = '';
      let stdout = '';
      child.stdout?.on('data', (chunk) => {
        stdout += chunk;
        const lines = stdout.split('\n');
        stdout = lines.pop() ?? '';
        lines.forEach((line) => onStdout?.(line.trim()));
      });
      child.stderr?.on('data', (chunk) => (stderr += chunk));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stderr }));
    },
  );
}

// Converts `input` (a path or URL) into AES-128 encrypted HLS inside `dir`
// and returns the playlist. Segments are named <segmentPrefix>00000.ts, ...
// `onProgress` gets the share of the video converted so far, from 0 to 1.
export async function convertToHls(
  input: string,
  dir: string,
  key: Buffer,
  {
    segmentPrefix = '',
    signal,
    onProgress,
  }: {
    segmentPrefix?: string;
    signal?: AbortSignal;
    onProgress?: (fraction: number) => void;
  } = {},
) {
  await writeFile(join(dir, KEY_FILE), key);
  await writeFile(join(dir, KEY_INFO_FILE), `${KEY_URI}\n${KEY_FILE}\n`);

  // A long conversion reads the source over HTTP for a long time: survive
  // dropped connections instead of failing the whole video.
  const source = /^https?:\/\//.test(input)
    ? [
        '-reconnect', '1',
        '-reconnect_on_network_error', '1',
        '-reconnect_delay_max', '30',
        '-i', input,
      ]
    : ['-i', input];

  // With no output ffmpeg only prints what the file contains. Streams every
  // browser plays are copied as they are, which costs almost no CPU; anything
  // else is re-encoded.
  const { stderr: info } = await ffmpeg(source, undefined, signal);
  const copyVideo = /Video: h264\b[^\n]*\byuvj?420p\b/.test(info);
  const copyAudio = /Audio: aac\b/.test(info);

  // Progress is how far the output has got through the video's length.
  const length = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(info);
  const totalUs = length
    ? (Number(length[1]) * 3600 + Number(length[2]) * 60 + Number(length[3])) * 1e6
    : 0;
  const onLine = (line: string) => {
    const doneUs = Number(/^out_time_us=(\d+)$/.exec(line)?.[1]);
    if (totalUs > 0 && doneUs > 0) {
      onProgress?.(Math.min(1, doneUs / totalUs));
    }
  };

  const { code, stderr } = await ffmpeg(
    [
      '-loglevel', 'error',
      '-progress', 'pipe:1',
      '-nostats',
      '-y',
      ...source,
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
      '-hls_segment_filename', `${segmentPrefix}%05d.ts`,
      PLAYLIST_FILE,
    ],
    dir,
    signal,
    onLine,
  );
  if (code !== 0) {
    throw new Error(
      `ffmpeg failed (${code}): ${redactSecrets(stderr.split(input).join('<source>').trim().slice(-2000))}`,
    );
  }

  return readFile(join(dir, PLAYLIST_FILE), 'utf8');
}
