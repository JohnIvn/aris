import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { LoggerService } from '../logger/logger.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';
import { UserSession } from '../lib/data/interfaces';
import {
  ANNOUNCEMENT_STATUSES,
  CreateAnnouncementDto,
  ListAnnouncementsDto,
  UpdateAnnouncementDto,
  type AnnouncementStatus,
} from './dto/announcements.dto';

interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  category: string;
  audience: string;
  is_pinned: boolean;
  status: string;
  published_by?: string | null;
  published_at: Date | null;
  expires_at: Date | null;
  created_at?: Date | null;
  updated_at?: Date | null;
  schedule_id?: string | null;
}

const COLUMNS = `id, title, body, category, audience, is_pinned, status,
                 published_by, published_at, expires_at, created_at, updated_at,
                 schedule_id`;

// Maps a user's role to the audience label they belong to.
// Adjust the keys to match the role values in your UserSession.
const ROLE_AUDIENCE: Record<string, string> = {
  hr: 'HR',
  checker: 'Checker',
  accounting: 'Accounting',
  secretary: 'Secretary',
  professor: 'Professors',
  professors: 'Professors',
  faculty: 'Professors',
};

type Publication =
  { error: string } | { status: AnnouncementStatus; publishedAt: Date | null };

@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly loggerService: LoggerService,
  ) {}

  private get db() {
    return this.databaseService.getClient();
  }

  /**
   * Decides the final status + published_at.
   * - sent + future start  => scheduled
   * - scheduled + past time => sent
   * - sent without a usable date => published now
   */
  private resolvePublication(
    requestedStatus: AnnouncementStatus,
    requestedAt: Date | null,
    currentAt: Date | null,
  ): Publication {
    const now = new Date();

    switch (requestedStatus) {
      case 'draft':
        return { status: 'draft', publishedAt: null };

      case 'scheduled': {
        const at = requestedAt ?? currentAt;
        if (!at) {
          return {
            error:
              'A start date/time is required for a scheduled announcement.',
          };
        }
        if (at.getTime() <= now.getTime()) {
          return { status: 'sent', publishedAt: at };
        }
        return { status: 'scheduled', publishedAt: at };
      }

      case 'sent': {
        if (requestedAt) {
          return requestedAt.getTime() > now.getTime()
            ? { status: 'scheduled', publishedAt: requestedAt }
            : { status: 'sent', publishedAt: requestedAt };
        }
        // No new date: keep the existing one unless it is still in the future
        if (currentAt && currentAt.getTime() <= now.getTime()) {
          return { status: 'sent', publishedAt: currentAt };
        }
        return { status: 'sent', publishedAt: now };
      }

      case 'archived':
      default:
        return {
          status: requestedStatus,
          publishedAt: requestedAt ?? currentAt,
        };
    }
  }

  /** Non-admins only see live, non-expired announcements for their audience. */
  private applyVisibility(
    user: UserSession | undefined,
    conditions: string[],
    values: unknown[],
  ) {
    if (user?.role === 'admin') return;

    conditions.push(`status = 'sent'`);
    conditions.push(`(published_at IS NULL OR published_at <= NOW())`);
    conditions.push(`(expires_at IS NULL OR expires_at > NOW())`);

    const mine = user?.role
      ? ROLE_AUDIENCE[String(user.role).toLowerCase()]
      : undefined;
    if (mine) {
      values.push(mine);
      conditions.push(
        `(audience = 'Everyone' OR audience = $${values.length})`,
      );
    } else {
      conditions.push(`audience = 'Everyone'`);
    }
  }

  async listAnnouncements(filters: ListAnnouncementsDto, user?: UserSession) {
    try {
      const values: unknown[] = [];
      const conditions: string[] = [];

      if (filters.category && filters.category !== 'all') {
        values.push(filters.category);
        conditions.push(`category = $${values.length}`);
      }

      if (filters.audience && filters.audience !== 'all') {
        values.push(filters.audience);
        conditions.push(`audience = $${values.length}`);
      }

      if (user?.role === 'admin') {
        if (
          filters.status &&
          (ANNOUNCEMENT_STATUSES as readonly string[]).includes(filters.status)
        ) {
          values.push(filters.status);
          conditions.push(`status = $${values.length}::announcement_status`);
        }
      }
      this.applyVisibility(user, conditions, values);

      if (filters.search && filters.search.trim()) {
        values.push(`%${filters.search.trim().toLowerCase()}%`);
        conditions.push(
          `(LOWER(title) LIKE $${values.length} OR LOWER(body) LIKE $${values.length})`,
        );
      }

      const whereClause =
        conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const result = await this.db.query<AnnouncementRow>(
        `SELECT ${COLUMNS}
           FROM announcements
          ${whereClause}
          ORDER BY is_pinned DESC, COALESCE(published_at, created_at) DESC`,
        values,
      );

      return SuccessHandler(
        'Successfully fetched announcements',
        200,
        result.rows.map((row) => this.toResponse(row)),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to fetch announcements',
        500,
      );
    }
  }

  async getAnnouncement(id: string, user?: UserSession) {
    try {
      const values: unknown[] = [id];
      const conditions: string[] = ['id = $1'];
      this.applyVisibility(user, conditions, values);

      const result = await this.db.query<AnnouncementRow>(
        `SELECT ${COLUMNS} FROM announcements WHERE ${conditions.join(' AND ')}`,
        values,
      );
      if (result.rows.length === 0) {
        return ErrorHandler('Announcement not found', 404);
      }
      return SuccessHandler(
        'Successfully fetched announcement',
        200,
        this.toResponse(result.rows[0]),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error ? error.message : 'Failed to fetch announcement',
        500,
      );
    }
  }

  async createAnnouncement(user: UserSession, data: CreateAnnouncementDto) {
    try {
      const requestedAt = data.publishedAt ? new Date(data.publishedAt) : null;
      const expiresAt = data.expiresAt ? new Date(data.expiresAt) : null;

      const publication = this.resolvePublication(
        data.status ?? 'sent',
        requestedAt,
        null,
      );
      if ('error' in publication) {
        return ErrorHandler(publication.error, 400);
      }
      if (
        expiresAt &&
        publication.publishedAt &&
        expiresAt.getTime() <= publication.publishedAt.getTime()
      ) {
        return ErrorHandler('Expiration must be after the start date.', 400);
      }

      const result = await this.db.query<AnnouncementRow>(
        `INSERT INTO announcements
           (title, body, category, audience, is_pinned, status,
            published_by, published_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6::announcement_status, $7, $8, $9)
         RETURNING ${COLUMNS}`,
        [
          data.title.trim(),
          data.body.trim(),
          data.category,
          data.audience,
          data.isPinned ?? false,
          publication.status,
          user.id,
          publication.publishedAt,
          expiresAt,
        ],
      );

      void this.loggerService.logSystemEvent({
        actor_label: user?.email || 'Administrator',
        actor_user_id: user?.id,
        kind: 'security',
        event:
          publication.status === 'scheduled'
            ? 'Scheduled Announcement'
            : 'Published Announcement',
        detail: `${data.title} · Audience: ${data.audience}`,
      });

      return SuccessHandler(
        publication.status === 'scheduled'
          ? 'Announcement scheduled successfully'
          : 'Announcement published successfully',
        201,
        this.toResponse(result.rows[0]),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to publish announcement',
        500,
      );
    }
  }

  async updateAnnouncement(
    id: string,
    data: UpdateAnnouncementDto,
    user?: UserSession,
  ) {
    try {
      const existing = await this.db.query<AnnouncementRow>(
        `SELECT ${COLUMNS} FROM announcements WHERE id = $1`,
        [id],
      );
      if (existing.rows.length === 0) {
        return ErrorHandler('Announcement not found', 404);
      }

      const current = existing.rows[0];
      const title =
        data.title !== undefined ? data.title.trim() : current.title;
      const body = data.body !== undefined ? data.body.trim() : current.body;
      const category =
        data.category !== undefined ? data.category : current.category;
      const audience =
        data.audience !== undefined ? data.audience : current.audience;
      const isPinned =
        data.isPinned !== undefined ? data.isPinned : current.is_pinned;
      const expiresAt =
        data.expiresAt !== undefined
          ? data.expiresAt
            ? new Date(data.expiresAt)
            : null
          : current.expires_at;

      const requestedStatus = (data.status ??
        current.status) as AnnouncementStatus;
      const requestedAt = data.publishedAt ? new Date(data.publishedAt) : null;

      const publication = this.resolvePublication(
        requestedStatus,
        requestedAt,
        current.published_at ? new Date(current.published_at) : null,
      );
      if ('error' in publication) {
        return ErrorHandler(publication.error, 400);
      }
      if (
        expiresAt &&
        publication.publishedAt &&
        new Date(expiresAt).getTime() <= publication.publishedAt.getTime()
      ) {
        return ErrorHandler('Expiration must be after the start date.', 400);
      }

      const result = await this.db.query<AnnouncementRow>(
        `UPDATE announcements
            SET title = $1,
                body = $2,
                category = $3,
                audience = $4,
                is_pinned = $5,
                status = $6::announcement_status,
                published_at = $7,
                expires_at = $8,
                updated_at = NOW()
          WHERE id = $9
          RETURNING ${COLUMNS}`,
        [
          title,
          body,
          category,
          audience,
          isPinned,
          publication.status,
          publication.publishedAt,
          expiresAt,
          id,
        ],
      );

      void this.loggerService.logSystemEvent({
        actor_label: user?.email || 'Administrator',
        actor_user_id: user?.id,
        kind: 'security',
        event: 'Modified Announcement',
        detail: `Updated announcement: ${title}`,
      });
      return SuccessHandler(
        'Announcement updated successfully',
        200,
        this.toResponse(result.rows[0]),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to update announcement',
        500,
      );
    }
  }

  async togglePin(id: string, isPinned?: boolean) {
    try {
      const result = await this.db.query<AnnouncementRow>(
        `UPDATE announcements
            SET is_pinned = COALESCE($1::boolean, NOT is_pinned),
                updated_at = NOW()
          WHERE id = $2
          RETURNING ${COLUMNS}`,
        [isPinned !== undefined ? isPinned : null, id],
      );
      if (result.rows.length === 0) {
        return ErrorHandler('Announcement not found', 404);
      }
      return SuccessHandler(
        'Announcement pin status updated',
        200,
        this.toResponse(result.rows[0]),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error ? error.message : 'Failed to toggle pin',
        500,
      );
    }
  }

  async deleteAnnouncement(id: string, user?: UserSession) {
    try {
      const result = await this.db.query(
        `DELETE FROM announcements WHERE id = $1 RETURNING id`,
        [id],
      );
      if (result.rows.length === 0) {
        return ErrorHandler('Announcement not found', 404);
      }
      void this.loggerService.logSystemEvent({
        actor_label: user?.email || 'Administrator',
        actor_user_id: user?.id,
        kind: 'alert',
        event: 'Deleted Announcement',
        detail: `Deleted announcement broadcast (${id})`,
      });
      return SuccessHandler('Announcement deleted successfully', 200, { id });
    } catch (error) {
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to delete announcement',
        500,
      );
    }
  }

  /**
   * Called by the scheduler: flips "scheduled" announcements to "sent"
   * once their start time has arrived.
   */
  async releaseDueScheduled(): Promise<number> {
    const result = await this.db.query<{ id: string; title: string }>(
      `UPDATE announcements
          SET status = 'sent'::announcement_status,
              updated_at = NOW()
        WHERE status = 'scheduled'::announcement_status
          AND published_at IS NOT NULL
          AND published_at <= NOW()
        RETURNING id, title`,
    );
    for (const row of result.rows) {
      void this.loggerService.logSystemEvent({
        actor_label: 'System',
        kind: 'security',
        event: 'Released Scheduled Announcement',
        detail: row.title,
      });
    }
    return result.rows.length;
  }

  private toResponse(announcement: AnnouncementRow) {
    const category = announcement.category;
    let tone = 'green';
    if (category === 'System') tone = 'amber';
    else if (category === 'AI / ML') tone = 'blue';
    else if (category === 'Urgent') tone = 'red';
    else if (category === 'General') tone = 'gray';

    return {
      id: announcement.id,
      title: announcement.title,
      body: announcement.body,
      tag: announcement.category,
      category: announcement.category,
      audience: announcement.audience,
      pinned: announcement.is_pinned,
      isPinned: announcement.is_pinned,
      tone,
      status: announcement.status,
      publishedAt: announcement.published_at,
      expiresAt: announcement.expires_at,
      createdAt: announcement.created_at ?? announcement.published_at,
      updatedAt: announcement.updated_at ?? announcement.published_at,
      scheduleId: announcement.schedule_id ?? null,
      initials: announcement.title.slice(0, 2).toUpperCase(),
      date: announcement.published_at ?? announcement.created_at,
    };
  }
}
