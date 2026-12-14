import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { LoggerService } from '../logger/logger.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';
import { UserSession } from '../lib/data/interfaces';
import { CreateAnnouncementTemplateDto } from './dto/announcements-templates.dto';

interface TemplateRow {
  id: string;
  name: string;
  title: string;
  body: string;
  category: string;
  audience: string;
  is_pinned: boolean;
  created_at: Date | null;
}

const COLUMNS = `id, name, title, body, category, audience, is_pinned, created_at`;

@Injectable()
export class AnnouncementTemplatesService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly loggerService: LoggerService,
  ) {}

  private get db() {
    return this.databaseService.getClient();
  }

  async list() {
    try {
      const result = await this.db.query<TemplateRow>(
        `SELECT ${COLUMNS} FROM announcement_templates ORDER BY created_at DESC`,
      );
      return SuccessHandler(
        'Successfully fetched templates',
        200,
        result.rows.map((r) => this.toResponse(r)),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error ? error.message : 'Failed to fetch templates',
        500,
      );
    }
  }

  async create(user: UserSession, data: CreateAnnouncementTemplateDto) {
    try {
      const result = await this.db.query<TemplateRow>(
        `INSERT INTO announcement_templates
           (name, title, body, category, audience, is_pinned, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${COLUMNS}`,
        [
          data.name.trim(),
          data.title.trim(),
          data.body.trim(),
          data.category,
          data.audience,
          data.isPinned ?? false,
          user.id,
        ],
      );
      void this.loggerService.logSystemEvent({
        actor_label: user?.email || 'Administrator',
        actor_user_id: user?.id,
        kind: 'security',
        event: 'Saved Announcement Template',
        detail: data.name,
      });
      return SuccessHandler(
        'Template saved successfully',
        201,
        this.toResponse(result.rows[0]),
      );
    } catch (error) {
      return ErrorHandler(
        error instanceof Error ? error.message : 'Failed to save template',
        500,
      );
    }
  }

  async remove(id: string, user?: UserSession) {
    try {
      const result = await this.db.query<{ id: string; name: string }>(
        `DELETE FROM announcement_templates WHERE id = $1 RETURNING id, name`,
        [id],
      );
      if (result.rows.length === 0) {
        return ErrorHandler('Template not found', 404);
      }
      void this.loggerService.logSystemEvent({
        actor_label: user?.email || 'Administrator',
        actor_user_id: user?.id,
        kind: 'alert',
        event: 'Deleted Announcement Template',
        detail: result.rows[0].name ?? id,
      });
      return SuccessHandler('Template deleted successfully', 200, { id });
    } catch (error) {
      return ErrorHandler(
        error instanceof Error ? error.message : 'Failed to delete template',
        500,
      );
    }
  }

  private toResponse(row: TemplateRow) {
    return {
      id: row.id,
      name: row.name,
      title: row.title,
      body: row.body,
      category: row.category,
      audience: row.audience,
      isPinned: row.is_pinned,
      createdAt: row.created_at,
    };
  }
}
