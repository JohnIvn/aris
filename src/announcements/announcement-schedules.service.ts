import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { LoggerService } from '../logger/logger.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';
import { UserSession } from '../lib/data/interfaces';
import {
  CreateAnnouncementScheduleDto,
  UpdateAnnouncementScheduleDto,
  type ScheduleFrequency,
} from './dto/announcements-schedules.dto';

interface ScheduleRow {
  id: string;
  title: string;
  body: string;
  category: string;
  audience: string;
  is_pinned: boolean;
  frequency: ScheduleFrequency;
  time_of_day: string; // "HH:mm"
  days_of_week: number[] | null;
  day_of_month: number | null;
  start_date: string; // "YYYY-MM-DD"
  end_date: string | null;
  active: boolean;
  last_run_at: Date | null;
  created_at?: Date | null;
  updated_at?: Date | null;
}

// Dates/times are formatted in SQL so the frontend receives
// "HH:mm" and "YYYY-MM-DD" exactly as its form inputs expect.
const COLUMNS = `
  id, title, body, category, audience, is_pinned, frequency,
  to_char(time_of_day, 'HH24:MI')   AS time_of_day,
  days_of_week, day_of_month,
  to_char(start_date, 'YYYY-MM-DD') AS start_date,
  to_char(end_date,   'YYYY-MM-DD') AS end_date,
  active, last_run_at, created_at, updated_at`;

export const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Manila';

interface ScheduleValues {
  title: string;
  body: string;
  category: string;
  audience: string;
  isPinned: boolean;
  frequency: ScheduleFrequency;
  time: string;
  daysOfWeek: number[];
  dayOfMonth: number | null;
  startDate: string;
  endDate: string | null;
  active: boolean;
}

@Injectable()
export class AnnouncementSchedulesService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly loggerService: LoggerService,
  ) {}

  private get db() {
    return this.databaseService.getClient();
  }

  async list() {
    try {
      const result = await this.db.query<ScheduleRow>(
        `SELECT ${COLUMNS} FROM announcement_schedules ORDER BY created_at DESC`,
      );
      return SuccessHandler(
        'Successfully fetched automated announcements',
        200,
        result.rows.map((r) => this.toResponse(r)),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to fetch automated announcements',
        500,
      );
    }
  }

  async create(user: UserSession, data: CreateAnnouncementScheduleDto) {
    try {
      const values = this.normalize({
        title: data.title.trim(),
        body: data.body.trim(),
        category: data.category,
        audience: data.audience,
        isPinned: data.isPinned ?? false,
        frequency: data.frequency,
        time: data.time,
        daysOfWeek: data.daysOfWeek ?? [],
        dayOfMonth: data.dayOfMonth ?? null,
        startDate: data.startDate,
        endDate: data.endDate ?? null,
        active: data.active ?? true,
      });

      const problem = this.validate(values);
      if (problem) return ErrorHandler(problem, 400);

      const result = await this.db.query<ScheduleRow>(
        `INSERT INTO announcement_schedules
           (title, body, category, audience, is_pinned, frequency, time_of_day,
            days_of_week, day_of_month, start_date, end_date, active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::integer[], $9, $10::date, $11::date, $12, $13)
         RETURNING ${COLUMNS}`,
        [
          values.title,
          values.body,
          values.category,
          values.audience,
          values.isPinned,
          values.frequency,
          values.time,
          values.daysOfWeek,
          values.dayOfMonth,
          values.startDate,
          values.endDate,
          values.active,
          user.id,
        ],
      );

      void this.loggerService.logSystemEvent({
        actor_label: user?.email || 'Administrator',
        actor_user_id: user?.id,
        kind: 'security',
        event: 'Created Automated Announcement',
        detail: `${values.title} · ${values.frequency}`,
      });
      return SuccessHandler(
        'Automated announcement created successfully',
        201,
        this.toResponse(result.rows[0]),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to create automated announcement',
        500,
      );
    }
  }

  async update(
    id: string,
    data: UpdateAnnouncementScheduleDto,
    user?: UserSession,
  ) {
    try {
      const existing = await this.db.query<ScheduleRow>(
        `SELECT ${COLUMNS} FROM announcement_schedules WHERE id = $1`,
        [id],
      );
      if (existing.rows.length === 0) {
        return ErrorHandler('Automated announcement not found', 404);
      }
      const c = existing.rows[0];

      const values = this.normalize({
        title: data.title !== undefined ? data.title.trim() : c.title,
        body: data.body !== undefined ? data.body.trim() : c.body,
        category: data.category ?? c.category,
        audience: data.audience ?? c.audience,
        isPinned: data.isPinned ?? c.is_pinned,
        frequency: data.frequency ?? c.frequency,
        time: data.time ?? c.time_of_day,
        daysOfWeek: data.daysOfWeek ?? c.days_of_week ?? [],
        dayOfMonth:
          data.dayOfMonth !== undefined ? data.dayOfMonth : c.day_of_month,
        startDate: data.startDate ?? c.start_date,
        endDate: data.endDate !== undefined ? data.endDate : c.end_date,
        active: data.active ?? c.active,
      });

      const problem = this.validate(values);
      if (problem) return ErrorHandler(problem, 400);

      const result = await this.db.query<ScheduleRow>(
        `UPDATE announcement_schedules
            SET title = $1, body = $2, category = $3, audience = $4,
                is_pinned = $5, frequency = $6, time_of_day = $7::time,
                days_of_week = $8::integer[], day_of_month = $9,
                start_date = $10::date, end_date = $11::date,
                active = $12, updated_at = NOW()
          WHERE id = $13
          RETURNING ${COLUMNS}`,
        [
          values.title,
          values.body,
          values.category,
          values.audience,
          values.isPinned,
          values.frequency,
          values.time,
          values.daysOfWeek,
          values.dayOfMonth,
          values.startDate,
          values.endDate,
          values.active,
          id,
        ],
      );

      void this.loggerService.logSystemEvent({
        actor_label: user?.email || 'Administrator',
        actor_user_id: user?.id,
        kind: 'security',
        event: 'Modified Automated Announcement',
        detail: values.title,
      });
      return SuccessHandler(
        'Automated announcement updated successfully',
        200,
        this.toResponse(result.rows[0]),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to update automated announcement',
        500,
      );
    }
  }

  async remove(id: string, user?: UserSession) {
    try {
      const result = await this.db.query<{ id: string; title: string }>(
        `DELETE FROM announcement_schedules WHERE id = $1 RETURNING id, title`,
        [id],
      );
      if (result.rows.length === 0) {
        return ErrorHandler('Automated announcement not found', 404);
      }
      void this.loggerService.logSystemEvent({
        actor_label: user?.email || 'Administrator',
        actor_user_id: user?.id,
        kind: 'alert',
        event: 'Deleted Automated Announcement',
        detail: result.rows[0].title,
      });
      return SuccessHandler(
        'Automated announcement deleted successfully',
        200,
        { id },
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to delete automated announcement',
        500,
      );
    }
  }

  /**
   * Called every ~30s by the scheduler.
   * One atomic statement: pick due schedules (skipping rows locked by another
   * instance), stamp last_run_at, and insert the announcement. Each schedule
   * fires at most once per local day, and runs late (same day) if the server
   * was briefly down at its time.
   */
  async runDueSchedules(): Promise<Array<{ id: string; title: string }>> {
    const result = await this.db.query<{ id: string; title: string }>(
      `WITH clock AS (
         SELECT (NOW() AT TIME ZONE $1::text) AS local_now
       ),
       due AS (
         SELECT s.id
           FROM announcement_schedules s
          CROSS JOIN clock c
          WHERE s.active = TRUE
            AND c.local_now::date >= s.start_date
            AND (s.end_date IS NULL OR c.local_now::date <= s.end_date)
            AND c.local_now::time >= s.time_of_day
            AND (
              s.last_run_at IS NULL
              OR (s.last_run_at AT TIME ZONE $1::text)::date < c.local_now::date
            )
            AND (
              (s.frequency = 'once' AND c.local_now::date = s.start_date)
              OR s.frequency = 'daily'
              OR (s.frequency = 'weekly'
                  AND EXTRACT(DOW FROM c.local_now)::int = ANY(s.days_of_week))
              OR (s.frequency = 'monthly'
                  AND EXTRACT(DAY FROM c.local_now)::int = LEAST(
                        COALESCE(s.day_of_month, 1),
                        EXTRACT(DAY FROM (
                          date_trunc('month', c.local_now)
                          + INTERVAL '1 month' - INTERVAL '1 day'
                        ))::int
                      ))
            )
          FOR UPDATE OF s SKIP LOCKED
       ),
       claimed AS (
         UPDATE announcement_schedules s
            SET last_run_at = NOW(), updated_at = NOW()
           FROM due
          WHERE s.id = due.id
          RETURNING s.*
       )
       INSERT INTO announcements
         (title, body, category, audience, is_pinned, status,
          published_by, published_at, schedule_id)
       SELECT title, body, category, audience, is_pinned,
              'sent'::announcement_status, created_by, NOW(), id
         FROM claimed
       RETURNING id, title`,
      [APP_TIMEZONE],
    );

    for (const row of result.rows) {
      void this.loggerService.logSystemEvent({
        actor_label: 'System',
        kind: 'security',
        event: 'Automated Announcement Posted',
        detail: row.title,
      });
    }
    return result.rows;
  }

  // ---------- helpers ----------

  private normalize(v: ScheduleValues): ScheduleValues {
    return {
      ...v,
      daysOfWeek:
        v.frequency === 'weekly'
          ? [...new Set(v.daysOfWeek)].sort((a, b) => a - b)
          : [],
      dayOfMonth: v.frequency === 'monthly' ? v.dayOfMonth : null,
      endDate: v.frequency === 'once' ? null : v.endDate || null,
    };
  }

  private validate(v: ScheduleValues): string | null {
    if (v.frequency === 'weekly' && v.daysOfWeek.length === 0) {
      return 'Select at least one day of the week.';
    }
    if (
      v.frequency === 'monthly' &&
      (v.dayOfMonth === null || v.dayOfMonth < 1 || v.dayOfMonth > 31)
    ) {
      return 'Day of month must be between 1 and 31.';
    }
    if (v.endDate && v.endDate < v.startDate) {
      return 'End date cannot be before the start date.';
    }
    return null;
  }

  private toResponse(row: ScheduleRow) {
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      category: row.category,
      audience: row.audience,
      isPinned: row.is_pinned,
      frequency: row.frequency,
      time: row.time_of_day,
      daysOfWeek: row.days_of_week ?? [],
      dayOfMonth: row.day_of_month ?? 1,
      startDate: row.start_date,
      endDate: row.end_date,
      active: row.active,
      lastRunAt: row.last_run_at,
      createdAt: row.created_at ?? null,
      updatedAt: row.updated_at ?? null,
    };
  }
}
