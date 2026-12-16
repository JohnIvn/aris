import { BadRequestException, Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { StaffPermissionGuard } from '../staff/staff-permissions';
import { AnalyticsService } from './analytics.service';

@Controller('analytics')
@UseGuards(JwtCookieGuard, StaffPermissionGuard)
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get(':report')
  report(@Param('report') report: string, @Query('period') period: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])-(01|16)$/.test(period) || period.startsWith('0000')) {
      throw new BadRequestException('Select a valid reporting cutoff.');
    }
    return this.analyticsService.report(report, period);
  }
}
