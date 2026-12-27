import {
  RequirePermission,
  StaffPermissionGuard,
} from '../staff/staff-permissions';
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AdminService } from './admin.service';
import { Roles } from '../lib/decorators/roles.decorator';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';

@UseGuards(JwtCookieGuard)
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @RequirePermission('link_biometric_ids')
  @Get('biometrics-candidates')
  biometricCandidates() {
    return this.adminService.fetchUsers('biometrics');
  }

  @Roles('admin')
  @UseGuards(StaffPermissionGuard)
  @Get()
  fetchUsers(@Query('for') target?: string) {
    return this.adminService.fetchUsers(
      target === 'biometrics' ? 'biometrics' : 'authenticator',
    );
  }
}
