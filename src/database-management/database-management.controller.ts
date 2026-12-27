import {
  StaffPermissionGuard,
  StaffPermission,
} from '../staff/staff-permissions';
import {
  Body,
  Controller,
  Get,
  Header,
  SetMetadata,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../lib/decorators/cookie-decorator';
import type { UserSession } from '../lib/data/interfaces';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { DatabaseManagementService } from './database-management.service';

@Controller('system/database')
@UseGuards(JwtCookieGuard, StaffPermissionGuard)
export class DatabaseManagementController {
  constructor(private readonly service: DatabaseManagementService) {}

  @Get('backups')
  listBackups() {
    return this.service.listBackups();
  }

  @Post('backups/:id/download')
  @Header('Cache-Control', 'no-store')
  downloadBackup(
    @CurrentUser() user: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.downloadBackup(user, id);
  }

  @SetMetadata(
    'staffPermission',
    'view_database_health' satisfies StaffPermission,
  )
  @Get('metrics')
  metrics() {
    return this.service.metrics();
  }

  @Post('backups')
  createBackup(@CurrentUser() user: UserSession) {
    return this.service.createBackup(user);
  }

  @SetMetadata(
    'staffPermission',
    'view_database_health' satisfies StaffPermission,
  )
  @Get('health-checks')
  healthChecks() {
    return this.service.healthChecks();
  }

  @Get('settings')
  settings() {
    return this.service.getSettings();
  }

  @Patch('settings')
  updateSettings(
    @CurrentUser() user: UserSession,
    @Body() data: Record<string, unknown>,
  ) {
    return this.service.updateSettings(user, data);
  }

  @Get('restore-logs')
  restoreLogs() {
    return this.service.restoreLogs();
  }

  @Post('professors-sql/preview')
  previewProfessorSql(@Body() body: { sql?: unknown }) {
    return this.service.previewProfessorSql(
      typeof body?.sql === 'string' ? body.sql : '',
    );
  }

  @Post('professors-sql/import')
  importProfessorSql(
    @Body() body: { sql?: unknown; import_only_valid?: unknown },
  ) {
    return this.service.importProfessorSql(
      typeof body?.sql === 'string' ? body.sql : '',
      body?.import_only_valid === true,
    );
  }
}
