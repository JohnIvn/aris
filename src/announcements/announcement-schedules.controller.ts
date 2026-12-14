import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../lib/decorators/cookie-decorator';
import { Roles } from '../lib/decorators/roles.decorator';
import type { UserSession } from '../lib/data/interfaces';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import {
  CreateAnnouncementScheduleDto,
  UpdateAnnouncementScheduleDto,
} from './dto/announcements-schedules.dto';
import { AnnouncementSchedulesService } from './announcements-schedules.service';

@Controller('announcement-schedules')
@UseGuards(JwtCookieGuard)
export class AnnouncementSchedulesController {
  constructor(
    private readonly schedulesService: AnnouncementSchedulesService,
  ) {}

  @Get()
  @Roles('admin')
  list() {
    return this.schedulesService.list();
  }

  @Post()
  @Roles('admin')
  create(
    @CurrentUser() user: UserSession,
    @Body() data: CreateAnnouncementScheduleDto,
  ) {
    return this.schedulesService.create(user, data);
  }

  @Patch(':id')
  @Roles('admin')
  update(
    @CurrentUser() user: UserSession,
    @Param('id') id: string,
    @Body() data: UpdateAnnouncementScheduleDto,
  ) {
    return this.schedulesService.update(id, data, user);
  }

  @Delete(':id')
  @Roles('admin')
  remove(@CurrentUser() user: UserSession, @Param('id') id: string) {
    return this.schedulesService.remove(id, user);
  }
}
