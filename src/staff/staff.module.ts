import { Module } from '@nestjs/common';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';
import { AuthModule } from '../auth/auth.module';
import { StaffAdminGuard } from './staff-admin.guard';

@Module({
  imports: [AuthModule],
  controllers: [StaffController],
  providers: [StaffService, StaffAdminGuard],
})
export class StaffModule {}
