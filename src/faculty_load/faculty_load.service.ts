import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { UserSession } from '../lib/data/interfaces';
import {
  FacultyLoadEntryDto,
  UploadFacultyLoadDto,
} from './dto/upload-faculty.dto';
import { ErrorHandler } from '../lib/utils/handlers';

const INSERT_SQL = `
  INSERT INTO faculty_load_data (
    professor_id, subject_code, description, units, year_section,
    course, days, times, room, college, campus, mode
  )
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
  RETURNING *`;

@Injectable()
export class FacultyLoadService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db() {
    return this.databaseService.getClient();
  }

  async uploadFacultyLoad(user: UserSession, body: UploadFacultyLoadDto) {
    const { rows, deactivatePrevious } = body;

    if (rows.some((row) => row.days.length !== row.times.length)) {
      return ErrorHandler('Each day needs its own time', 400, 'BadRequest');
    }

    // One connection, so deactivate + inserts succeed or fail together.
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');

      if (deactivatePrevious) {
        await client.query(
          `UPDATE faculty_load_data
           SET is_active = FALSE, updated_at = NOW()
           WHERE professor_id = $1 AND is_active = TRUE`,
          [user.id],
        );
      }

      const inserted: unknown[] = [];
      for (const row of rows) {
        const result = await client.query(
          INSERT_SQL,
          this.toValues(user.id, row),
        );
        inserted.push(result.rows[0]);
      }

      await client.query('COMMIT');
      return inserted;
    } catch (error) {
      await client.query('ROLLBACK');
      return this.fail(error);
    } finally {
      client.release();
    }
  }

  /** Adds one course and leaves the existing ones active. */
  async addFacultyLoad(user: UserSession, body: FacultyLoadEntryDto) {
    if (body.days.length !== body.times.length) {
      return ErrorHandler('Each day needs its own time', 400, 'BadRequest');
    }

    try {
      const result = await this.db.query(
        INSERT_SQL,
        this.toValues(user.id, body),
      );
      return result.rows[0];
    } catch (error) {
      return this.fail(error);
    }
  }

  async getActiveFacultyLoad(user: UserSession) {
    try {
      const result = await this.db.query(
        `SELECT * FROM faculty_load_data
         WHERE professor_id = $1 AND is_active = TRUE
         ORDER BY id`,
        [user.id],
      );
      return result.rows;
    } catch (error) {
      return this.fail(error);
    }
  }

  private toValues(professorId: string, row: FacultyLoadEntryDto) {
    return [
      professorId,
      row.subject_code,
      row.description,
      row.units,
      row.year_section,
      row.course,
      row.days,
      row.times,
      row.room || null,
      row.college || null,
      row.campus || null,
      row.mode,
    ];
  }

  private fail(error: unknown) {
    return error instanceof Error
      ? ErrorHandler(error.message, 500, error.name)
      : ErrorHandler('Server Error', 500, 'Unknown Error');
  }
}
