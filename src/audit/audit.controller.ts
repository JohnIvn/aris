import {
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UserSession } from '../lib/data/interfaces';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { AuditService } from './audit.service';
import { ListAuditDto } from './dto/audit.dto';

@Controller('audit')
@UseGuards(JwtCookieGuard)
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  list(@Query() filters: ListAuditDto) {
    return this.auditService.list(filters);
  }

  @Get('stages')
  getStages() {
    return this.auditService.getStages();
  }

  @Get('stats')
  getStats() {
    return this.auditService.getStats();
  }

  @Get(':id')
  getById(@Param('id') id: string) {
    return this.auditService.getById(id);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @Req() request: { user: UserSession }) {
    if (request.user.role !== 'admin') {
      throw new ForbiddenException('Administrator access is required.');
    }
    return this.auditService.remove(id);
  }
}
