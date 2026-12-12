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
import { Roles } from '../lib/decorators/roles.decorator';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { StaffAdminGuard } from './staff-admin.guard';
import {
  CreateStaffDto,
  UpdateStaffDto,
  UpdateStaffStatusDto,
} from './staff.dto';
import { StaffService } from './staff.service';

type StaffImportBody = {
  rows: unknown[];
  import_only_valid?: boolean;
};

@Controller('staff')
@UseGuards(JwtCookieGuard)
export class StaffController {
  constructor(private readonly staffService: StaffService) {}

  @Get()
  list() {
    return this.staffService.list();
  }

  @Get('roles')
  listRoles() {
    return this.staffService.listRoles();
  }

  @Post()
  create(@Body() data: CreateStaffDto) {
    return this.staffService.create(data);
  }

  @Post('validate-import')
  @Roles('admin')
  @UseGuards(StaffAdminGuard)
  validateImport(@Body() body: StaffImportBody) {
    if (!Array.isArray(body?.rows)) {
      throw new BadRequestException('Staff rows are required.');
    }
    return this.staffService.validateImport(body.rows);
  }

  @Post('import')
  @Roles('admin')
  @UseGuards(StaffAdminGuard)
  importStaff(@Body() body: StaffImportBody) {
    if (!Array.isArray(body?.rows)) {
      throw new BadRequestException('Staff rows are required.');
    }
    return this.staffService.importStaff(
      body.rows,
      body.import_only_valid === true,
    );
  }

  @Patch(':id')
  updateStaff(@Param('id') id: string, @Body() data: UpdateStaffDto) {
    return this.staffService.updateStaff(id, data);
  }

  @Patch(':id/status')
  updateStatus(@Param('id') id: string, @Body() data: UpdateStaffStatusDto) {
    return this.staffService.updateStatus(id, data.active);
  }

  @Delete(':id')
  deleteStaff(@Param('id') id: string) {
    return this.staffService.deleteStaff(id);
  }
}
