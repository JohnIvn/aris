import { CurrentUser } from '../lib/decorators/cookie-decorator';
import type { UserSession } from '../lib/data/interfaces';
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

  @Get('permissions/me')
  permissions(@CurrentUser() user: UserSession) {
    return this.staffService.getPermissions(user);
  }

  @Get('roles')
  listRoles() {
    return this.staffService.listRoles();
  }

  @Post('roles')
  @UseGuards(StaffAdminGuard)
  createRole(@Body() body: { name: string; permissions: string[] }) {
    return this.staffService.saveRole(body);
  }

  @Patch('roles/:id')
  @UseGuards(StaffAdminGuard)
  updateRole(@Param('id') id: string, @Body() body: { permissions: string[] }) {
    return this.staffService.saveRole(body, id);
  }

  @Post()
  @UseGuards(StaffAdminGuard)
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
  @UseGuards(StaffAdminGuard)
  updateStaff(@Param('id') id: string, @Body() data: UpdateStaffDto) {
    return this.staffService.updateStaff(id, data);
  }

  @Patch(':id/status')
  @UseGuards(StaffAdminGuard)
  updateStatus(@Param('id') id: string, @Body() data: UpdateStaffStatusDto) {
    return this.staffService.updateStatus(id, data.active);
  }

  @Delete(':id')
  @UseGuards(StaffAdminGuard)
  deleteStaff(@Param('id') id: string) {
    return this.staffService.deleteStaff(id);
  }
}
