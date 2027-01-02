import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  ForbiddenException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import { Roles } from '../lib/decorators/roles.decorator';
import { UserSession } from '../lib/data/interfaces';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { ProfessorAllocationAdminGuard } from './professor-allocation-admin.guard';
import { ProfessorAllocationService } from './professor-allocation.service';

import { detectAcademicTerm } from './allocation-rules';

type AllocationRequest = FastifyRequest & { user: UserSession };
type ImportBody = {
  rows: Parameters<ProfessorAllocationService['validate']>[0];
  import_only_valid?: boolean;
  import_mode?: boolean;
};
type RoomAvailabilityBody = {
  academic_year: string;
  semester: string;
  schedules: {
    day_of_week: string;
    start_time: string;
    end_time: string;
  }[];
  exclude_id?: string;
};

@Controller('professor-allocations')
@Roles('admin')
@UseGuards(JwtCookieGuard, ProfessorAllocationAdminGuard)
export class ProfessorAllocationController {
  constructor(private readonly service: ProfessorAllocationService) {}

  @Get('options')
  getOptions() {
    return this.service.getOptions();
  }

  @Get('room-schedule')
  roomSchedule(
    @Query('room') room?: string,
    @Query('academic_year') academic_year?: string,
    @Query('semester') semester?: string,
  ) {
    return this.service.getRoomSchedule(
      room ?? '',
      academic_year ?? '',
      semester ?? '',
    );
  }

  @Get()
  list(
    @Query('academic_year') academic_year?: string,
    @Query('semester') semester?: string,
    @Query('program_id') program_id?: string,
    @Query('year_level') year_level?: string,
    @Query('section') section?: string,
    @Query('professor_id') professor_id?: string,
    @Query('class_type') class_type?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('page_size') page_size?: string,
  ) {
    return this.service.list({
      academic_year,
      semester,
      program_id,
      year_level,
      section,
      professor_id,
      class_type,
      search,
      page,
      page_size,
    });
  }

  @Post('room-availability')
  roomAvailability(@Body() body: RoomAvailabilityBody) {
    return this.service.getRoomAvailability(body);
  }

  @Post('validate')
  validate(@Body() body: ImportBody) {
    if (!Array.isArray(body?.rows)) {
      throw new BadRequestException('Allocation rows are required.');
    }
    return this.service.validate(body.rows, body.import_mode === true);
  }

  @Post('import')
  importRows(@Body() body: ImportBody, @Req() request: AllocationRequest) {
    if (!Array.isArray(body?.rows)) {
      throw new BadRequestException('Allocation rows are required.');
    }
    return this.service.import(
      body.rows,
      request.user.id,
      body.import_only_valid === true,
    );
  }

  @Post()
  create(@Body() body: ImportBody, @Req() request: AllocationRequest) {
    const row = body?.rows?.[0];
    if (!row) throw new BadRequestException('An allocation row is required.');
    return this.service.create(row, request.user.id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: ImportBody) {
    const row = body?.rows?.[0];
    if (!row) throw new BadRequestException('An allocation row is required.');
    return this.service.update(id, row);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }
}

@Controller('professor-allocations/me')
@UseGuards(JwtCookieGuard)
export class MyAllocationScheduleController {
  constructor(private readonly service: ProfessorAllocationService) {}

  private assertProfessor(request: AllocationRequest) {
    if (!request.user.id || request.user.role !== 'professor') {
      throw new ForbiddenException('A professor account is required.');
    }
    return request.user.id;
  }

  @Get()
  listMine(
    @Req() request: AllocationRequest,
    @Query('academic_year') academic_year?: string,
    @Query('semester') semester?: string,
    @Query('all') all?: string,
  ) {
    const professorId = this.assertProfessor(request);
    return this.service.getMyAllocations(
      professorId,
      academic_year,
      semester,
      all === 'true' || all === '1',
    );
  }

  @Get('options')
  async myOptions(@Req() request: AllocationRequest) {
    this.assertProfessor(request);
    const options = await this.service.getOptions();
    return {
      programs: options.programs,
      courses: options.courses,
      rooms: options.rooms,
      allocation_config: options.allocation_config,
      current_term: detectAcademicTerm(new Date()),
    };
  }

  @Post('import')
  async importMine(
    @Body() body: ImportBody,
    @Req() request: AllocationRequest,
  ) {
    const professorId = this.assertProfessor(request);
    if (!Array.isArray(body?.rows) || !body.rows.length) {
      throw new BadRequestException('Allocation rows are required.');
    }
    const currentTerm = detectAcademicTerm(new Date());
    const rows = await this.service.ensureCoursesForProfessorImport(
      body.rows.map((row) => ({
        ...row,
        professor: professorId,
        academic_year: row.academic_year?.trim() || currentTerm.academic_year,
        semester: row.semester?.trim() || currentTerm.semester,
      })),
    );
    return this.service.import(rows, null, body.import_only_valid === true);
  }

  @Delete(':id')
  removeMine(@Param('id') id: string, @Req() request: AllocationRequest) {
    const professorId = this.assertProfessor(request);
    return this.service.removeForProfessor(id, professorId);
  }

  @Get('schedule')
  async schedule(
    @Req() request: AllocationRequest,
    @Query('date') date: string,
  ) {
    const professorId = this.assertProfessor(request);
    const start = new Date(date + 'T00:00:00Z');
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(start.getTime()) ||
      start.toISOString().slice(0, 10) !== date
    ) {
      throw new BadRequestException('A valid reporting date is required.');
    }
    const filters = {
      ...detectAcademicTerm(start),
      professor_id: professorId,
      page_size: '100',
    };
    const slots: {
      day_of_week: string;
      start_time: string;
      end_time: string;
    }[] = [];
    for (let page = 1; ; page++) {
      const result = await this.service.list({
        ...filters,
        page: String(page),
      });
      for (const allocation of result.items)
        slots.push(...allocation.schedules);
      if (page >= result.pages) return slots;
    }
  }
}

@Controller('academic-terms')
@UseGuards(JwtCookieGuard)
export class AcademicTermsController {
  constructor(private readonly service: ProfessorAllocationService) {}

  @Get()
  listTerms() {
    return this.service.listAcademicTerms();
  }

  @Put()
  @Roles('admin')
  @UseGuards(ProfessorAllocationAdminGuard)
  upsertTerm(
    @Body()
    body: {
      academic_year: string;
      semester: string;
      start_date: string;
      end_date: string;
    },
    @Req() request: AllocationRequest,
  ) {
    return this.service.upsertAcademicTerm({
      academic_year: body?.academic_year ?? '',
      semester: body?.semester ?? '',
      start_date: body?.start_date ?? '',
      end_date: body?.end_date ?? '',
      admin_id: request.user?.id ?? null,
    });
  }

  @Delete()
  @Roles('admin')
  @UseGuards(ProfessorAllocationAdminGuard)
  deleteTerm(
    @Query('academic_year') academic_year?: string,
    @Query('semester') semester?: string,
  ) {
    if (!academic_year || !semester) {
      throw new BadRequestException(
        'academic_year and semester query parameters are required.',
      );
    }
    return this.service.deleteAcademicTerm(academic_year, semester);
  }
}
