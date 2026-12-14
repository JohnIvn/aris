import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { AnnouncementsService } from './announcements.service';
import { AnnouncementSchedulesService } from './announcements-schedules.service';

const TICK_MS = 30_000;

@Injectable()
export class AnnouncementSchedulerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AnnouncementSchedulerService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly announcementsService: AnnouncementsService,
    private readonly schedulesService: AnnouncementSchedulesService,
  ) {}

  onModuleInit() {
    void this.tick(); // catch up right after boot
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const released = await this.announcementsService.releaseDueScheduled();
      if (released > 0) {
        this.logger.log(`Released ${released} scheduled announcement(s)`);
      }

      const posted = await this.schedulesService.runDueSchedules();
      if (posted.length > 0) {
        this.logger.log(
          `Posted ${posted.length} automated announcement(s): ${posted
            .map((p) => p.title)
            .join(', ')}`,
        );
      }
    } catch (error) {
      this.logger.error(
        error instanceof Error ? error.message : 'Scheduler tick failed',
      );
    } finally {
      this.running = false;
    }
  }
}
