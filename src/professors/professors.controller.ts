import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { Roles } from '../lib/decorators/roles.decorator';
import { ProfessorAdminGuard } from './professor-admin.guard';
import { ProfessorsService } from './professors.service';
import {
  CreateProfessorDto,
  UpdateProfessorDto,
  UpdateProfessorStatusDto,
} from './dto/professor.dto';

type ProfessorImportBody = {
  rows: unknown[];
  import_only_valid?: boolean;
};

@Controller('professors')
@UseGuards(JwtCookieGuard)
export class ProfessorsController {
  constructor(private readonly professorsService: ProfessorsService) {}

  @Get()
  fetchProfessors() {
    return this.professorsService.fetchProfessors();
  }

  @Post()
  createProfessor(@Body() data: CreateProfessorDto) {
    return this.professorsService.createProfessor(data);
  }

  @Post('validate-import')
  @Roles('admin')
  @UseGuards(ProfessorAdminGuard)
  validateImport(@Body() body: ProfessorImportBody) {
    if (!Array.isArray(body?.rows)) {
      throw new BadRequestException('Professor rows are required.');
    }
    return this.professorsService.validateImport(body.rows);
  }

  @Post('import')
  @Roles('admin')
  @UseGuards(ProfessorAdminGuard)
  importProfessors(@Body() body: ProfessorImportBody) {
    if (!Array.isArray(body?.rows)) {
      throw new BadRequestException('Professor rows are required.');
    }
    return this.professorsService.importProfessors(
      body.rows,
      body.import_only_valid === true,
    );
  }

  @Patch(':id')
  updateProfessor(@Param('id') id: string, @Body() data: UpdateProfessorDto) {
    return this.professorsService.updateProfessor(id, data);
  }

  @Patch(':id/status')
  updateStatus(
    @Param('id') id: string,
    @Body() data: UpdateProfessorStatusDto,
  ) {
    return this.professorsService.updateStatus(id, data.active);
  }

  @Delete(':id')
  deleteProfessor(@Param('id') id: string) {
    return this.professorsService.deleteProfessor(id);
  }
}
