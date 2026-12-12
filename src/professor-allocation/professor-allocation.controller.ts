import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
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
