import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Req,
  UseGuards,
  ParseIntPipe,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { EnrollmentCodesService } from './enrollment-codes.service.js';
import { CreateEnrollmentCodeDto } from './dto/create-enrollment-code.dto.js';
import { UpdateEnrollmentCodeDto } from './dto/update-enrollment-code.dto.js';
import { QueryEnrollmentCodesDto } from './dto/query-enrollment-codes.dto.js';
import { RolesGuard } from '../auth/Guard/role.guard.js';
import { Roles } from '../helpers/role.decoretor.js';
import type { AuthUser } from '../landing-page/landing-page.service.js';

@Controller('enrollment-codes')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles('SUPER_ADMIN', 'ACADEMY_ADMIN')
export class EnrollmentCodesController {
  constructor(
    private readonly enrollmentCodesService: EnrollmentCodesService,
  ) {}

  @Post()
  create(
    @Body() createEnrollmentCodeDto: CreateEnrollmentCodeDto,
    @Req() req: { user: AuthUser },
  ) {
    return this.enrollmentCodesService.create(
      createEnrollmentCodeDto,
      req.user,
    );
  }

  @Get()
  findAll(
    @Query() query: QueryEnrollmentCodesDto,
    @Req() req: { user: AuthUser },
  ) {
    return this.enrollmentCodesService.findAll(query, req.user);
  }

  @Get(':id')
  findOne(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: AuthUser },
  ) {
    return this.enrollmentCodesService.findOne(id, req.user);
  }

  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateEnrollmentCodeDto: UpdateEnrollmentCodeDto,
    @Req() req: { user: AuthUser },
  ) {
    return this.enrollmentCodesService.update(
      id,
      updateEnrollmentCodeDto,
      req.user,
    );
  }

  @Delete(':id')
  remove(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: AuthUser },
  ) {
    return this.enrollmentCodesService.remove(id, req.user);
  }
}
