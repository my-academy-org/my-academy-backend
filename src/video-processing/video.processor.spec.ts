import { DelayedError } from 'bullmq';
import { VideoProcessor } from './video.processor.js';
import { redactSecrets } from './hls.js';

function job(attemptsMade = 0) {
  return {
    id: 'media-9',
    data: { mediaId: 9 },
    attemptsMade,
    opts: { attempts: 4 },
    updateProgress: vi.fn(),
    moveToDelayed: vi.fn(),
  };
}

function setup() {
  const processing = { process: vi.fn(), markFailed: vi.fn(async () => {}) };
  const processor = new VideoProcessor(processing as never, {} as never);
  return { processor, processing };
}

describe('VideoProcessor', () => {
  it('runs the processing service with the job media id', async () => {
    const { processor, processing } = setup();
    processing.process.mockResolvedValue({ status: 'ready', segments: 3, converted: true });
    await expect(processor.process(job() as never)).resolves.toMatchObject({ status: 'ready' });
    expect(processing.process).toHaveBeenCalledWith(9, expect.any(Object));
  });

  it('does not leak signed URLs in the saved failure reason', async () => {
    const { processor, processing } = setup();
    processing.process.mockRejectedValue(
      new Error('read https://s3.b2.com/b/v.mp4?X-Amz-Credential=AKIA&X-Amz-Signature=deadbeef failed'),
    );
    const error = await processor.process(job() as never).catch((e: Error) => e);
    expect((error as Error).message).not.toMatch(/AKIA|deadbeef/);
  });

  it('marks the video FAILED only after the last attempt', async () => {
    const { processor, processing } = setup();
    await processor.onFailed(job(2) as never, new Error('x'));
    expect(processing.markFailed).not.toHaveBeenCalled();
    await processor.onFailed(job(4) as never, new Error('x'));
    expect(processing.markFailed).toHaveBeenCalledWith(9);
  });

  it('hands the job back without spending an attempt when the worker shuts down', async () => {
    const { processor, processing } = setup();
    const controller = new AbortController();
    Object.defineProperty(processor, 'worker', { value: { cancelAllJobs: () => controller.abort() } });
    processing.process.mockImplementation(
      (_id, { signal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    const j = job();
    const run = processor.process(j as never, 'token', controller.signal);
    processor.onModuleDestroy();
    await expect(run).rejects.toBeInstanceOf(DelayedError);
    expect(j.moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'token');
  });
});

describe('redactSecrets', () => {
  it('removes signed query strings', () => {
    expect(redactSecrets('GET https://x/y.mp4?X-Amz-Signature=abc&a=1 503')).toBe('GET <signed-url> 503');
  });
});
