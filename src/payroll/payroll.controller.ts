import { RequirePermission } from '../staff/staff-permissions';
import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  ParseIntPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PayrollService } from './payroll.service';
import {
  PayrollDeleteDto,
  PayrollFetchDto,
  PayrollFetchUserDto,
  PayrollRecordDto,
  PayrollUpdateDto,
} from './dto/payroll.dto';
import { CurrentUser } from '../lib/decorators/cookie-decorator';
import { type UserSession } from '../lib/data/interfaces';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { Roles } from '../lib/decorators/roles.decorator';
import { PayrollConfig } from './payroll-config.interface';

@UseGuards(JwtCookieGuard)
@Controller('payroll')
export class PayrollController {
  constructor(private readonly payrollService: PayrollService) {}

  @RequirePermission('configure_payroll_rates')
  @Get('config')
  async getPayrollConfig() {
    return this.payrollService.getPayrollConfig();
  }

  @RequirePermission('configure_payroll_rates')
  @Put('config')
  async updatePayrollConfig(
    @CurrentUser() user: UserSession,
    @Body() data: Partial<PayrollConfig>,
  ) {
    return this.payrollService.updatePayrollConfig(user, data);
  }

  @Roles('admin', 'staff')
  @Get()
  async fetchPayrolls(
    @CurrentUser() user: UserSession,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(100), ParseIntPipe) limit: number,
  ) {
    return this.payrollService.fetchPayrolls(offset, limit, user);
  }

  @Roles('admin')
  async fetchPayrollByUser(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Body() data: PayrollFetchUserDto,
  ) {
    return this.payrollService.fetchPayrollByUser(offset, limit, data);
  }

  @Roles('admin')
  async fetchPayrollById(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Body() data: PayrollFetchDto,
  ) {
    return this.payrollService.fetchPayrollById(offset, limit, data);
  }

  @Roles('admin')
  async recordPayroll(
    @CurrentUser() user: UserSession,
    @Body() data: PayrollRecordDto,
  ) {
    return this.payrollService.recordPayroll(user, data);
  }

  @Roles('admin')
  async updatePayroll(
    @CurrentUser() user: UserSession,
    @Body() data: PayrollUpdateDto,
  ) {
    return this.payrollService.updatePayroll(user, data);
  }

  @Roles('admin')
  async deletePayroll(
    @CurrentUser() user: UserSession,
    @Body() data: PayrollDeleteDto,
  ) {
    return this.payrollService.deletePayroll(user, data);
  }
}
