import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../lib/decorators/cookie-decorator';
import { Roles } from '../lib/decorators/roles.decorator';
import type { UserSession } from '../lib/data/interfaces';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { CreateAnnouncementTemplateDto } from './dto/announcements-templates.dto';
import { AnnouncementTemplatesService } from './announcements-templates.service';

@Controller('announcement-templates')
@UseGuards(JwtCookieGuard)
export class AnnouncementTemplatesController {
  constructor(
    private readonly templatesService: AnnouncementTemplatesService,
  ) {}

  @Get()
  @Roles('admin')
  list() {
    return this.templatesService.list();
  }

  @Post()
  @Roles('admin')
  create(
    @CurrentUser() user: UserSession,
    @Body() data: CreateAnnouncementTemplateDto,
  ) {
    return this.templatesService.create(user, data);
  }

  @Delete(':id')
  @Roles('admin')
  remove(@CurrentUser() user: UserSession, @Param('id') id: string) {
    return this.templatesService.remove(id, user);
  }
}
