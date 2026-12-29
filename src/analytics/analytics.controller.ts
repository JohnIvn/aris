import {
  BadRequestException,
  Body,
  Controller,
  Get,
  ParseUUIDPipe,
  Put,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { StaffPermissionGuard } from '../staff/staff-permissions';
import { AnalyticsService } from './analytics.service';

@Controller('analytics')
@UseGuards(JwtCookieGuard, StaffPermissionGuard)
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get(':report')
  report(@Param('report') report: string, @Query('period') period: string) {
    this.checkPeriod(period);
    return this.analyticsService.report(report, period);
  }

  @Get('attendance-monitoring/week')
  attendanceWeek(@Query('start') start: string) {
    if (
      typeof start !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(start) ||
      !Number.isFinite(Date.parse(start)) ||
      new Date(`${start}T00:00:00Z`).toISOString().slice(0, 10) !== start
    ) {
      throw new BadRequestException('Select a valid week date.');
    }
    return this.analyticsService.attendanceWeek(start);
  }

  @Get('attendance-monitoring/policies')
  attendancePolicies() {
    return this.analyticsService.attendancePolicies();
  }

  @Put('attendance-monitoring/policies/:professorId')
  saveAttendancePolicy(
    @Param('professorId', ParseUUIDPipe) professorId: string,
    @Body() body: unknown,
  ) {
    return this.analyticsService.saveAttendancePolicy(professorId, body);
  }

  private checkPeriod(period: string) {
    if (
      typeof period !== 'string' ||
      !/^\d{4}-(0[1-9]|1[0-2])-(01|16)$/.test(period) ||
      period.startsWith('0000')
    ) {
      throw new BadRequestException('Select a valid reporting cutoff.');
    }
  }

  @Put(':report/:period/data')
  importPlanning(
    @Param('report') report: string,
    @Param('period') period: string,
    @Body() body: { rows: unknown },
  ) {
    this.checkPeriod(period);
    return this.analyticsService.importPlanning(report, period, body?.rows);
  }

  @Get('cutoff/:period/settings')
  settings(@Param('period') period: string) {
    this.checkPeriod(period);
    return this.analyticsService.settings(period);
  }

  @Put('cutoff/:period/settings')
  configure(
    @Param('period') period: string,
    @Body() body: { deadline: string; faculty_ids: string[] },
  ) {
    this.checkPeriod(period);
    return this.analyticsService.configure(
      period,
      body?.deadline,
      body?.faculty_ids,
    );
  }

  @Put('payroll-handoff/:id/receipt')
  receive(@Param('id', ParseUUIDPipe) id: string) {
    return this.analyticsService.receive(id);
  }
}
