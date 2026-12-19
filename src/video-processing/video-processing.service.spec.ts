import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VideoProcessingService } from './video-processing.service.js';
import { convertToHls } from './hls.js';

vi.mock('./hls.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./hls.js')>()),
  convertToHls: vi.fn(),
}));

// Upload retries wait between tries; not in tests.
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));

const KEY = 'tenants/1/courses/1/videos/v.mp4';
const PREFIX = `${KEY}.hls/`;
const WORK_ROOT = join(tmpdir(), 'my-academy-hls');

function playlist(names: string[]) {
  return ['#EXTM3U', ...names.flatMap((n) => ['#EXTINF:6,', n]), '#EXT-X-ENDLIST'].join('\n');
}

// Fake ffmpeg: writes three 3-byte segments named like the real ones.
function fakeConvert() {
  vi.mocked(convertToHls).mockImplementation(async (_input, dir, _key, opts) => {
    const names = [0, 1, 2].map((i) => `${opts?.segmentPrefix ?? ''}0000${i}.ts`);
    for (const name of names) {
      await writeFile(join(dir, name), 'abc');
    }
    return playlist(names);
  });
}

function setup(row: Record<string, unknown>, stored = new Map<string, number>()) {
  const media = { ...row };
  const prisma = {
    media: {
      findUnique: vi.fn(async () => media),
      update: vi.fn(async ({ data }) => Object.assign(media, data)),
      updateMany: vi.fn(async ({ where, data }) => {
        if (where.status && media.status !== where.status) return { count: 0 };
        Object.assign(media, data);
        return { count: 1 };
      }),
    },
  };
  const storage = {
    list: vi.fn(async () => new Map(stored)),
    upload: vi.fn(async (key: string, body: Buffer) => void stored.set(key, body.length)),
    delete: vi.fn(async (key: string) => void stored.delete(key)),
    deletePrefix: vi.fn(),
    getDownloadUrl: vi.fn(async () => 'https://b2.example/v.mp4?X-Amz-Signature=x'),
  };
  const service = new VideoProcessingService(prisma as never, storage as never);
  return { service, media, prisma, storage, stored };
}

describe('VideoProcessingService', () => {
  beforeEach(() => {
    vi.mocked(convertToHls).mockReset();
  });

  it('does nothing for a video that is already READY', async () => {
    const { service, storage } = setup({ publicId: KEY, status: 'READY' });
    await expect(service.process(1)).resolves.toMatchObject({ status: 'skipped' });
    expect(convertToHls).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('converts, uploads, verifies, then marks READY and drops stale segments', async () => {
    fakeConvert();
    const stale = new Map([[`${PREFIX}00000.ts`, 9]]);
    const { service, media, storage, stored } = setup(
      { publicId: KEY, status: 'PROCESSING', hlsKey: null, hlsPlaylist: null },
      stale,
    );
    const result = await service.process(101);

    expect(result).toEqual({ status: 'ready', segments: 3, converted: true });
    expect(storage.upload).toHaveBeenCalledTimes(3);
    expect(media.status).toBe('READY');
    expect(media.hlsKey).toHaveLength(16);
    // The old attempt's segment is gone, the new ones are kept.
    expect([...stored.keys()]).toHaveLength(3);
    expect(stored.has(`${PREFIX}00000.ts`)).toBe(false);
  });

  it('finishes a staged attempt without converting again when all segments are stored', async () => {
    const names = ['ab12-00000.ts', 'ab12-00001.ts'];
    const stored = new Map(names.map((n) => [PREFIX + n, 3]));
    const { service, media, storage } = setup(
      { publicId: KEY, status: 'PROCESSING', hlsKey: Buffer.alloc(16), hlsPlaylist: playlist(names) },
      stored,
    );
    await expect(service.process(102)).resolves.toMatchObject({ status: 'ready', converted: false });
    expect(convertToHls).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
    expect(media.status).toBe('READY');
  });

  it('uploads only the missing segments when the converted files are still on disk', async () => {
    const names = ['cd34-00000.ts', 'cd34-00001.ts', 'cd34-00002.ts'];
    const dir = join(WORK_ROOT, 'media-103-cd34');
    await mkdir(dir, { recursive: true });
    for (const n of names) await writeFile(join(dir, n), 'abc');
    const stored = new Map([[PREFIX + names[0], 3]]);
    const { service, storage, media } = setup(
      { publicId: KEY, status: 'PROCESSING', hlsKey: Buffer.alloc(16), hlsPlaylist: playlist(names) },
      stored,
    );

    await service.process(103);
    expect(convertToHls).not.toHaveBeenCalled();
    expect(storage.upload.mock.calls.map((c) => c[0])).toEqual([PREFIX + names[1], PREFIX + names[2]]);
    expect(media.status).toBe('READY');
  });

  it('stays PROCESSING (for a retry) when an upload keeps failing', async () => {
    try {
      fakeConvert();
      const { service, media, storage } = setup({
        publicId: KEY,
        status: 'PROCESSING',
        hlsKey: null,
        hlsPlaylist: null,
      });
      storage.upload.mockRejectedValue(new Error('B2 503'));
      await expect(service.process(104)).rejects.toThrow('B2 503');
      // Each segment was tried three times before giving up.
      expect(storage.upload.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(media.status).toBe('PROCESSING');
      // The conversion is staged so the next attempt can resume it.
      expect(media.hlsPlaylist).toContain('00000.ts');
    } finally {
      await rm(WORK_ROOT, { recursive: true, force: true });
    }
  });

  it('markFailed only fails a row that is still PROCESSING', async () => {
    const { service, prisma } = setup({ status: 'PROCESSING' });
    await service.markFailed(105);
    expect(prisma.media.updateMany).toHaveBeenCalledWith({
      where: { id: 105, status: 'PROCESSING' },
      data: { status: 'FAILED' },
    });
  });
});
