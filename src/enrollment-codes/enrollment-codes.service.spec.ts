import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { EnrollmentCodesService } from './enrollment-codes.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TenantPlan, UserRole } from '../../generated/prisma/enums.js';
import type { AuthUser } from '../landing-page/landing-page.service.js';

describe('EnrollmentCodesService', () => {
  let service: EnrollmentCodesService;

  const tx = {
    tenant: { update: vi.fn() },
    enrollmentCode: { count: vi.fn(), createMany: vi.fn() },
  };
  const prisma = {
    course: { findFirst: vi.fn() },
    tenant: { findUnique: vi.fn() },
    enrollmentCode: { findMany: vi.fn(), count: vi.fn() },
    $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
  };

  const admin = { userId: 1, role: UserRole.ACADEMY_ADMIN, tenantId: 7 } as AuthUser;
  const superAdmin = { userId: 2, role: UserRole.SUPER_ADMIN } as AuthUser;

  beforeEach(async () => {
    vi.clearAllMocks();
    prisma.course.findFirst.mockResolvedValue({ id: 3, tenantId: 7 });
    prisma.enrollmentCode.findMany.mockResolvedValue([]);
    prisma.tenant.findUnique.mockResolvedValue({ plan: TenantPlan.BASIC });
    prisma.enrollmentCode.count.mockResolvedValue(100);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EnrollmentCodesService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<EnrollmentCodesService>(EnrollmentCodesService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('plan limit', () => {
    it('generates codes up to the limit of the plan', async () => {
      tx.tenant.update.mockResolvedValue({ plan: TenantPlan.BASIC });
      tx.enrollmentCode.count.mockResolvedValue(90);

      const result = await service.create({ count: 10, courseId: 3 }, admin);

      expect(result).toMatchObject({ existingCount: 100, remaining: 0, limit: 100 });
      const { data } = tx.enrollmentCode.createMany.mock.calls[0][0] as {
        data: { code: string; tenantId: number; courseId: number }[];
      };
      expect(data).toHaveLength(10);
      expect(data[0]).toMatchObject({ tenantId: 7, courseId: 3 });
    });

    it('refuses a batch that goes over the BASIC limit', async () => {
      tx.tenant.update.mockResolvedValue({ plan: TenantPlan.BASIC });
      tx.enrollmentCode.count.mockResolvedValue(95);

      await expect(
        service.create({ count: 10, courseId: 3 }, admin),
      ).rejects.toThrow(
        new ForbiddenException(
          'لقد وصلت إلى الحد الأقصى لأكواد التسجيل المسموح بها في باقتك BASIC، والبالغ 100 كود.',
        ),
      );
      expect(tx.enrollmentCode.createMany).not.toHaveBeenCalled();
    });

    it('gives a PRO tenant the higher limit', async () => {
      tx.tenant.update.mockResolvedValue({ plan: TenantPlan.PRO });
      tx.enrollmentCode.count.mockResolvedValue(950);

      await service.create({ count: 50, courseId: 3 }, admin);
      expect(tx.enrollmentCode.createMany).toHaveBeenCalledTimes(1);

      tx.enrollmentCode.count.mockResolvedValue(951);
      await expect(
        service.create({ count: 50, courseId: 3 }, admin),
      ).rejects.toThrow(ForbiddenException);
    });

    it('does not hold a super admin to the limit', async () => {
      await service.create({ count: 50, courseId: 3 }, superAdmin);

      expect(tx.enrollmentCode.count).not.toHaveBeenCalled();
      expect(tx.enrollmentCode.createMany).toHaveBeenCalledTimes(1);
    });
  });
});
