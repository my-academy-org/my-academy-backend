import { randomInt } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  EnrollmentCodeStatus,
  TenantPlan,
  UserRole,
} from '../../generated/prisma/enums.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { AuthUser } from '../landing-page/landing-page.service.js';
import { CreateEnrollmentCodeDto } from './dto/create-enrollment-code.dto.js';
import { UpdateEnrollmentCodeDto } from './dto/update-enrollment-code.dto.js';
import { QueryEnrollmentCodesDto } from './dto/query-enrollment-codes.dto.js';

const enrollmentCodeSelect = {
  id: true,
  tenantId: true,
  code: true,
  status: true,
  usedAt: true,
  createdAt: true,
  course: { select: { id: true, title: true } },
  student: { select: { id: true, name: true, email: true } },
} satisfies Prisma.EnrollmentCodeSelect;

// No 0/O or 1/I/L, which are easy to mix up when a code is typed by hand.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10;
const MAX_GENERATE_ATTEMPTS = 3;

// How many codes a tenant may hold in total, used ones included.
const CODE_LIMITS: Record<TenantPlan, number> = {
  [TenantPlan.BASIC]: 100,
  [TenantPlan.PRO]: 1000,
};

@Injectable()
export class EnrollmentCodesService {
  constructor(private readonly prismaService: PrismaService) {}

  // Generates a batch of codes for one course.
  async create(
    createEnrollmentCodeDto: CreateEnrollmentCodeDto,
    user: AuthUser,
  ) {
    const { count, courseId } = createEnrollmentCodeDto;

    // An academy admin may only generate codes for a course of their own tenant.
    const course = await this.prismaService.course.findFirst({
      where:
        user.role === UserRole.SUPER_ADMIN
          ? { id: courseId }
          : { id: courseId, tenantId: this.requireTenantId(user) },
      select: { id: true, tenantId: true },
    });

    if (!course) {
      throw new NotFoundException(`الكورس رقم ${courseId} غير موجود`);
    }

    const codes = await this.insertCodes(
      count,
      course.tenantId,
      course.id,
      user.role !== UserRole.SUPER_ADMIN,
    );

    const enrollmentCodes = await this.prismaService.enrollmentCode.findMany({
      where: { code: { in: codes } },
      select: enrollmentCodeSelect,
      orderBy: { id: 'asc' },
    });

    const tenant = await this.prismaService.tenant.findUnique({
      where: { id: course.tenantId },
      select: { plan: true },
    });

    const existingCount = await this.prismaService.enrollmentCode.count({
      where: { tenantId: course.tenantId },
    });

    const remaining = tenant
      ? Math.max(CODE_LIMITS[tenant.plan] - existingCount, 0)
      : 0;

    if (tenant && tenant.plan === TenantPlan.BASIC) {
      return {
        message: 'تم إنشاء أكواد التسجيل بنجاح',
        enrollmentCodes,
        existingCount,
        remaining,
        limit: CODE_LIMITS[TenantPlan.BASIC],
      };
    } else if (tenant && tenant.plan === TenantPlan.PRO) {
      return {
        message: 'تم إنشاء أكواد التسجيل بنجاح',
        enrollmentCodes,
        existingCount,
        remaining,
        limit: CODE_LIMITS[TenantPlan.PRO],
      };
    }
  }

  async findAll(query: QueryEnrollmentCodesDto, user: AuthUser) {
    const { page, limit } = query;
    const search = query.search?.trim();

    const where: Prisma.EnrollmentCodeWhereInput = {
      ...this.scope(user),
      ...(search ? { code: { contains: search } } : {}),
    };
    if (user.role === UserRole.SUPER_ADMIN && query.tenantId !== undefined) {
      where.tenantId = query.tenantId;
    }
    if (query.courseId !== undefined) {
      where.courseId = query.courseId;
    }
    if (query.status) {
      where.status = query.status;
    }

    const [enrollmentCodes, total] = await this.prismaService.$transaction([
      this.prismaService.enrollmentCode.findMany({
        where,
        select: enrollmentCodeSelect,
        orderBy: { id: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prismaService.enrollmentCode.count({ where }),
    ]);

    return {
      data: enrollmentCodes,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: number, user: AuthUser) {
    const enrollmentCode = await this.prismaService.enrollmentCode.findFirst({
      where: { id, ...this.scope(user) },
      select: enrollmentCodeSelect,
    });

    if (!enrollmentCode) {
      throw new NotFoundException(`كود التسجيل رقم ${id} غير موجود`);
    }

    return enrollmentCode;
  }

  // Disables a  code or makes it available again.
  async update(
    id: number,
    updateEnrollmentCodeDto: UpdateEnrollmentCodeDto,
    user: AuthUser,
  ) {
    await this.findOne(id, user);

    // Skips a used code, also one a student redeems while this runs.
    const { count } = await this.prismaService.enrollmentCode.updateMany({
      where: {
        id,
        ...this.scope(user),
        status: { not: EnrollmentCodeStatus.USED },
      },
      data: { status: updateEnrollmentCodeDto.status },
    });
    if (!count) {
      throw new ConflictException('كود التسجيل مستخدم بالفعل ولا يمكن تعديله');
    }

    return {
      message: 'تم تحديث كود التسجيل بنجاح',
      enrollmentCode: await this.findOne(id, user),
    };
  }

  async remove(id: number, user: AuthUser) {
    await this.findOne(id, user);

    // A used code is the record of how a student got enrolled, so it stays.
    const { count } = await this.prismaService.enrollmentCode.deleteMany({
      where: {
        id,
        ...this.scope(user),
        status: { not: EnrollmentCodeStatus.USED },
      },
    });
    if (!count) {
      throw new ConflictException('كود التسجيل مستخدم بالفعل ولا يمكن حذفه');
    }

    return { message: 'تم حذف كود التسجيل بنجاح', id };
  }

  private async insertCodes(
    count: number,
    tenantId: number,
    courseId: number,
    enforceLimit: boolean,
  ) {
    for (let attempt = 1; ; attempt++) {
      const codes = this.generateCodes(count);

      try {
        await this.prismaService.$transaction(async (tx) => {
          if (enforceLimit) {
            await this.assertWithinPlanLimit(tx, tenantId, count);
          }
          await tx.enrollmentCode.createMany({
            data: codes.map((code) => ({ code, tenantId, courseId })),
          });
        });
        return codes;
      } catch (error) {
        // A generated code already exists; the whole batch is retried.
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002' &&
          attempt < MAX_GENERATE_ATTEMPTS
        ) {
          continue;
        }
        throw error;
      }
    }
  }

  private async assertWithinPlanLimit(
    tx: Prisma.TransactionClient,
    tenantId: number,
    count: number,
  ) {
    // Writing to the tenant row locks it until the transaction ends, so two
    // batches generated at the same time are counted one after the other and
    // cannot both fit under the limit.
    const tenant = await tx.tenant.update({
      where: { id: tenantId },
      data: { updatedAt: new Date() },
      select: { plan: true },
    });

    const limit = CODE_LIMITS[tenant.plan];

    const existing = await tx.enrollmentCode.count({ where: { tenantId } });

    if (existing + count > limit) {
      const remaining = Math.max(limit - existing, 0);
      throw new ForbiddenException(
        `لقد وصلت إلى الحد الأقصى لأكواد التسجيل المسموح بها في باقتك ${tenant.plan}، والبالغ ${limit} كود.`,
      );
    }
  }

  private generateCodes(count: number): string[] {
    const codes = new Set<string>();

    while (codes.size < count) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) {
        code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      }
      codes.add(code);
    }

    return [...codes];
  }

  // Limits a query to what the user may see: a super admin everything, an
  // academy admin their tenant.
  private scope(user: AuthUser): Prisma.EnrollmentCodeWhereInput {
    if (user.role === UserRole.SUPER_ADMIN) {
      return {};
    }
    return { tenantId: this.requireTenantId(user) };
  }

  private requireTenantId(user: AuthUser): number {
    if (!user.tenantId) {
      throw new ForbiddenException('أنت غير مرتبط بأي أكاديمية');
    }
    return user.tenantId;
  }
}
