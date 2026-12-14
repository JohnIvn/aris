import { Module } from '@nestjs/common';
import { AnnouncementsController } from './announcements.controller';
import { AnnouncementsService } from './announcements.service';
import { AnnouncementTemplatesController } from './announcements-templates.controller';
import { AnnouncementTemplatesService } from './announcements-templates.service';
import { AnnouncementSchedulesController } from './announcement-schedules.controller';
import { AnnouncementSchedulesService } from './announcements-schedules.service';
import { AnnouncementSchedulerService } from './announcement-scheduler.service';

@Module({
  controllers: [
    AnnouncementsController,
    AnnouncementTemplatesController,
    AnnouncementSchedulesController,
  ],
  providers: [
    AnnouncementsService,
    AnnouncementTemplatesService,
    AnnouncementSchedulesService,
    AnnouncementSchedulerService,
  ],
  exports: [AnnouncementsService],
})
export class AnnouncementsModule {}
