import { VideoQueueService } from './video-queue.service.js';
import { VIDEO_JOB } from './video-queue.js';

function setup(jobs: Record<string, string> = {}) {
  const removed: string[] = [];
  const queue = {
    getJob: vi.fn(async (id: string) =>
      id in jobs
        ? {
            getState: async () => jobs[id],
            remove: async () => void removed.push(id),
          }
        : undefined,
    ),
    add: vi.fn(async () => ({})),
  };
  const prisma = {
    media: { findMany: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
  };
  const service = new VideoQueueService(queue as never, prisma as never);
  return { service, queue, prisma, removed };
}

describe('VideoQueueService', () => {
  it('adds a job keyed by the media id', async () => {
    const { service, queue } = setup();
    await expect(service.enqueue(7)).resolves.toBe(true);
    expect(queue.add).toHaveBeenCalledWith(VIDEO_JOB, { mediaId: 7 }, { jobId: 'media-7' });
  });

  it.each(['waiting', 'active', 'delayed'])('does not duplicate a %s job', async (state) => {
    const { service, queue } = setup({ 'media-7': state });
    await expect(service.enqueue(7)).resolves.toBe(true);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each(['completed', 'failed'])('replaces a %s job so the video can be reprocessed', async (state) => {
    const { service, queue, removed } = setup({ 'media-7': state });
    await service.enqueue(7);
    expect(removed).toEqual(['media-7']);
    expect(queue.add).toHaveBeenCalledOnce();
  });

  it('returns false instead of throwing when Redis is unreachable', async () => {
    const { service, queue } = setup();
    queue.getJob.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(service.enqueue(7)).resolves.toBe(false);
  });

  it('reconcile queues lost jobs and fails rows whose job failed', async () => {
    const { service, queue, prisma } = setup({ 'media-2': 'active', 'media-3': 'failed' });
    prisma.media.findMany.mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]);
    await service.reconcile();
    expect(queue.add).toHaveBeenCalledExactlyOnceWith(VIDEO_JOB, { mediaId: 1 }, { jobId: 'media-1' });
    expect(prisma.media.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 3, status: 'PROCESSING' },
      data: { status: 'FAILED' },
    });
  });
});
