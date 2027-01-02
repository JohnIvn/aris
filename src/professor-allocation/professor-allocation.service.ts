import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import {
  ALLOCATION_CONFIG,
  assessClassTypeRoom,
  assessSchedules,
  detectAcademicTerm,
  findFileRoomConflicts,
  formatManilaTime,
  normalizeClassType,
  normalizeRoom,
  type AllocationIdentity,
  type AllocationClassType,
  type ScheduleInput,
  type ScheduleSlot,
} from './allocation-rules';

type AllocationInput = {
  id?: string;
  rowNumber?: number;
  professor: string;
  program: string;
  course: string;
  course_title?: string;
  course_units?: number;
  year_level: string | number;
  section: string;
  academic_year: string;
  semester: string;
  class_type: string;
  schedules: ScheduleInput[];
  room?: string | null;
};

type NormalizedAllocation = {
  professor_id: string;
  program_id: string;
  course_id: string;
  year_level: number;
  section: string;
  academic_year: string;
  semester: '1st' | '2nd' | 'Summer';
  class_type: AllocationClassType;
  course_units: number;
  schedules: ScheduleSlot[];
  room: string | null;
};

type RowValidation = {
  index: number;
  action?: 'new' | 'edited' | 'error';
  existing_id?: string;
  errors: Record<string, string[]>;
  schedule_conflicts: {
    schedule_index: number;
    kind: 'professor' | 'room';
    message: string;
  }[];
  room_conflicts: {
    schedule_index: number;
    value: string;
    day_of_week: string;
    start_time: string;
    end_time: string;
    conflict_source: 'database' | 'file';
    conflict_row?: number;
    message: string;
  }[];
  warnings: string[];
  normalized?: NormalizedAllocation;
};

type ValidationResult = {
  rows: RowValidation[];
  validCount: number;
  invalidCount: number;
};

function publicValidation(validation: ValidationResult): ValidationResult {
  return {
    ...validation,
    rows: validation.rows.map((row) => {
      const publicRow = { ...row };
      delete publicRow.existing_id;
      return publicRow;
    }),
  };
}

const DAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

function text(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).trim();
}

function normalizeDay(value: unknown): string | null {
  const day = text(value).toLowerCase();
  return DAY_NAMES.find((name) => name.toLowerCase() === day) ?? null;
}

function formatRoomTimeRange(start: string, end: string): string {
  const formattedStart = formatManilaTime(start);
  const formattedEnd = formatManilaTime(end);
  const suffix = formattedEnd.slice(-2);
  const startWithoutSuffix = formattedStart.endsWith(suffix)
    ? formattedStart.slice(0, -3)
    : formattedStart;
  return `${startWithoutSuffix}-${formattedEnd}`;
}

function uniqueKey(value: AllocationIdentity): string {
  return [
    value.program_id,
    value.course_id,
    value.year_level,
    value.section,
    value.academic_year,
    value.semester,
  ].join('|');
}

@Injectable()
export class ProfessorAllocationService implements OnModuleInit {
  constructor(private readonly databaseService: DatabaseService) {}

  private get pool() {
    return this.databaseService.getClient();
  }

  async onModuleInit() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        DO $$
        BEGIN
          CREATE TYPE professor_allocation_class_type AS ENUM ('Online', 'Hybrid', 'F2F');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        ALTER TABLE professor_allocations
          ADD COLUMN IF NOT EXISTS class_type professor_allocation_class_type
          NOT NULL DEFAULT 'F2F';
        UPDATE professor_allocations
           SET class_type = 'F2F'
         WHERE class_type IS NULL;
        ALTER TABLE professor_allocations
          ALTER COLUMN class_type SET DEFAULT 'F2F',
          ALTER COLUMN class_type SET NOT NULL;
        ALTER TABLE professor_allocations
          ALTER COLUMN created_by DROP NOT NULL;
        ALTER TABLE allocation_schedules
          DROP CONSTRAINT IF EXISTS allocation_schedules_hours_check;
        ALTER TABLE allocation_schedules
          ADD CONSTRAINT allocation_schedules_hours_check
          CHECK (hours BETWEEN 1 AND 6);
        UPDATE professor_allocations
           SET room = UPPER(REGEXP_REPLACE(TRIM(room), '\\s+', ' ', 'g'))
         WHERE room IS NOT NULL;

        ALTER TABLE professor_allocations
          ADD COLUMN IF NOT EXISTS course_units INTEGER;
        UPDATE professor_allocations pa
           SET course_units = c.units
          FROM curriculum_courses c
         WHERE c.id = pa.course_id
           AND pa.course_units IS NULL;
        ALTER TABLE professor_allocations
          ALTER COLUMN course_units SET NOT NULL;

        CREATE TABLE IF NOT EXISTS allocation_schedules (
          allocation_id UUID NOT NULL REFERENCES professor_allocations(id) ON DELETE CASCADE,
          day_of_week TEXT NOT NULL CHECK (day_of_week IN (
            'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'
          )),
          start_time TIME NOT NULL CHECK (start_time >= TIME '07:00'),
          end_time TIME NOT NULL CHECK (
            end_time > start_time AND end_time <= TIME '21:00'
          ),
          hours SMALLINT NOT NULL CHECK (hours BETWEEN 1 AND ${ALLOCATION_CONFIG.maxSessionHours}),
          schedule_order SMALLINT NOT NULL CHECK (schedule_order BETWEEN 1 AND ${ALLOCATION_CONFIG.maxDays}),
          PRIMARY KEY (allocation_id, day_of_week),
          UNIQUE (allocation_id, schedule_order)
        );

        INSERT INTO allocation_schedules (
          allocation_id, day_of_week, start_time, end_time, hours, schedule_order
        )
        SELECT pa.id,
               legacy.day_of_week,
               pa.start_time,
               pa.start_time + (duration.hours * INTERVAL '1 hour'),
               duration.hours,
               legacy.ordinality::SMALLINT
          FROM professor_allocations pa
          JOIN curriculum_courses c ON c.id = pa.course_id
          CROSS JOIN LATERAL UNNEST(pa.day_of_week) WITH ORDINALITY
            AS legacy(day_of_week, ordinality)
          CROSS JOIN LATERAL (
            SELECT CASE
                     WHEN c.units <= ${ALLOCATION_CONFIG.maxSessionHours} THEN c.units
                     WHEN legacy.ordinality = 1 THEN ${ALLOCATION_CONFIG.maxSessionHours}
                     ELSE c.units - ${ALLOCATION_CONFIG.maxSessionHours}
                   END AS hours
          ) duration
         WHERE c.units BETWEEN 1 AND ${ALLOCATION_CONFIG.maxDays * ALLOCATION_CONFIG.maxSessionHours}
           AND CARDINALITY(pa.day_of_week) =
               CASE WHEN c.units <= ${ALLOCATION_CONFIG.maxSessionHours} THEN 1 ELSE ${ALLOCATION_CONFIG.maxDays} END
           AND pa.start_time >= TIME '${ALLOCATION_CONFIG.earliestStart}'
           AND pa.start_time + (duration.hours * INTERVAL '1 hour') <= TIME '${ALLOCATION_CONFIG.latestEnd}'
           AND NOT EXISTS (
             SELECT 1 FROM allocation_schedules existing
              WHERE existing.allocation_id = pa.id
           )
        ON CONFLICT (allocation_id, day_of_week) DO NOTHING;

        ALTER TABLE professor_allocations
          ALTER COLUMN day_of_week DROP NOT NULL,
          ALTER COLUMN start_time DROP NOT NULL,
          ALTER COLUMN end_time DROP NOT NULL;
        ALTER TABLE professor_allocations
          DROP CONSTRAINT IF EXISTS uq_professor_allocation_section;
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
             WHERE conname = 'uq_professor_allocation_section'
               AND conrelid = 'professor_allocations'::regclass
          ) THEN
            ALTER TABLE professor_allocations
              ADD CONSTRAINT uq_professor_allocation_section
              UNIQUE (program_id, course_id, year_level, section, academic_year, semester);
          END IF;
        END $$;
        CREATE INDEX IF NOT EXISTS idx_professor_allocations_professor_id
          ON professor_allocations(professor_id);
        CREATE INDEX IF NOT EXISTS idx_professor_allocations_academic_term
          ON professor_allocations(academic_year, semester);
        CREATE INDEX IF NOT EXISTS idx_professor_allocations_import_batch
          ON professor_allocations(import_batch_id);
        CREATE INDEX IF NOT EXISTS idx_professor_allocations_room_term
          ON professor_allocations(academic_year, semester, room)
          WHERE class_type <> 'Online' AND room IS NOT NULL;
      `);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getOptions() {
    const [programs, courses, professors, rooms] = await Promise.all([
      this.pool.query(
        `SELECT id, code, name, department_id, department_name
           FROM programs
          WHERE is_active = TRUE
          ORDER BY code ASC`,
      ),
      this.pool.query(
        `SELECT id, code, title, department_id, department_name, units
           FROM curriculum_courses
          WHERE is_active = TRUE
          ORDER BY code ASC`,
      ),
      this.pool.query(
        `SELECT id, email, firstname, middlename, lastname
           FROM user_professors
          WHERE is_banned = FALSE
          ORDER BY lastname ASC, firstname ASC`,
      ),
      this.pool.query(
        `SELECT DISTINCT UPPER(REGEXP_REPLACE(TRIM(room), '\\s+', ' ', 'g')) AS room
           FROM professor_allocations
          WHERE room IS NOT NULL AND class_type <> 'Online'
          ORDER BY room`,
      ),
    ]);

    return {
      programs: programs.rows,
      courses: courses.rows,
      professors: professors.rows,
      rooms: rooms.rows.map((row) => row.room),
      allocation_config: ALLOCATION_CONFIG,
    };
  }

  async getRoomAvailability(input: {
    academic_year: string;
    semester: string;
    schedules: Pick<ScheduleSlot, 'day_of_week' | 'start_time' | 'end_time'>[];
    exclude_id?: string;
  }) {
    if (
      !input?.academic_year ||
      !input.semester ||
      !Array.isArray(input.schedules) ||
      !input.schedules.length ||
      input.schedules.some(
        (schedule) =>
          !normalizeDay(schedule.day_of_week) ||
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.start_time) ||
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.end_time) ||
          schedule.end_time <= schedule.start_time,
      )
    ) {
      throw new BadRequestException(
        'Academic term and at least one complete schedule are required.',
      );
    }
    const parameters = [
      input.academic_year,
      input.semester,
      JSON.stringify(
        input.schedules.map((schedule) => ({
          day_of_week: normalizeDay(schedule.day_of_week)!,
          start_time: schedule.start_time,
          end_time: schedule.end_time,
        })),
      ),
      input.exclude_id || null,
    ];
    const [rooms, occupied] = await Promise.all([
      this.pool.query(
        `SELECT DISTINCT UPPER(REGEXP_REPLACE(TRIM(room), '\\s+', ' ', 'g')) AS room
           FROM professor_allocations
          WHERE room IS NOT NULL AND class_type <> 'Online'
          ORDER BY room`,
      ),
      this.pool.query(
        `WITH candidates AS (
           SELECT * FROM jsonb_to_recordset($3::jsonb) AS candidate(
             day_of_week TEXT, start_time TIME, end_time TIME
           )
         )
         SELECT DISTINCT UPPER(REGEXP_REPLACE(TRIM(pa.room), '\\s+', ' ', 'g')) AS room
           FROM candidates
           JOIN allocation_schedules schedule
             ON schedule.day_of_week = candidates.day_of_week
            AND schedule.start_time < candidates.end_time
            AND schedule.end_time > candidates.start_time
           JOIN professor_allocations pa ON pa.id = schedule.allocation_id
          WHERE pa.academic_year = $1
            AND pa.semester = $2
            AND pa.id IS DISTINCT FROM $4::UUID
            AND pa.class_type <> 'Online'
            AND pa.room IS NOT NULL`,
        parameters,
      ),
    ]);
    const occupiedRooms = new Set(occupied.rows.map((row) => row.room));
    return {
      rooms: rooms.rows.map((row) => ({
        room: row.room,
        occupied: occupiedRooms.has(row.room),
      })),
    };
  }

  async getRoomSchedule(
    roomInput: string,
    academicYear: string,
    semester: string,
  ) {
    const room = normalizeRoom(roomInput);
    if (!room || !academicYear || !semester) {
      throw new BadRequestException(
        'Select a room, academic year, and semester.',
      );
    }
    const result = await this.pool.query(
      `SELECT pa.*, COALESCE(
                schedule_data.schedules,
                legacy_schedule_data.schedules,
                '[]'::json
              ) AS schedules,
              up.email AS professor_email,
              up.firstname, up.middlename, up.lastname,
              p.code AS program_code, p.name AS program_name,
              c.code AS course_code, c.title AS course_title
         FROM professor_allocations pa
         JOIN user_professors up ON up.id = pa.professor_id
         JOIN programs p ON p.id = pa.program_id
         JOIN curriculum_courses c ON c.id = pa.course_id
         LEFT JOIN LATERAL (
           SELECT JSON_AGG(
             JSON_BUILD_OBJECT(
               'day_of_week', schedule.day_of_week,
               'start_time', TO_CHAR(schedule.start_time, 'HH24:MI'),
               'end_time', TO_CHAR(schedule.end_time, 'HH24:MI'),
               'hours', schedule.hours,
               'sequence_number', schedule.schedule_order
             ) ORDER BY schedule.schedule_order
           ) AS schedules
             FROM allocation_schedules schedule
            WHERE schedule.allocation_id = pa.id
         ) schedule_data ON TRUE
           LEFT JOIN LATERAL (
             SELECT JSON_AGG(
               JSON_BUILD_OBJECT(
                 'day_of_week', legacy.day_of_week,
                 'start_time', TO_CHAR(pa.start_time, 'HH24:MI'),
                 'end_time', TO_CHAR(
                   pa.start_time + (duration.hours * INTERVAL '1 hour'),
                   'HH24:MI'
                 ),
                 'hours', duration.hours,
                 'sequence_number', legacy.ordinality
               ) ORDER BY legacy.ordinality
             ) AS schedules
               FROM UNNEST(pa.day_of_week) WITH ORDINALITY
                 AS legacy(day_of_week, ordinality)
               CROSS JOIN LATERAL (
                 SELECT CASE
                          WHEN c.units <= ${ALLOCATION_CONFIG.maxSessionHours}
                            THEN c.units
                          WHEN legacy.ordinality = 1
                            THEN ${ALLOCATION_CONFIG.maxSessionHours}
                          ELSE c.units - ${ALLOCATION_CONFIG.maxSessionHours}
                        END AS hours
               ) duration
              WHERE pa.start_time IS NOT NULL
                AND legacy.ordinality <= ${ALLOCATION_CONFIG.maxDays}
                AND c.units BETWEEN 1 AND
                    ${ALLOCATION_CONFIG.maxDays * ALLOCATION_CONFIG.maxSessionHours}
           ) legacy_schedule_data ON TRUE
        WHERE pa.academic_year = $2
          AND pa.semester = $3
          AND pa.class_type <> 'Online'
          AND UPPER(REGEXP_REPLACE(TRIM(pa.room), '\\s+', ' ', 'g')) = $1
        ORDER BY p.code, pa.year_level, pa.section, c.code`,
      [room, academicYear, semester],
    );
    return { items: result.rows };
  }

  async list(filters: {
    academic_year?: string;
    semester?: string;
    program_id?: string;
    year_level?: string;
    section?: string;
    professor_id?: string;
    class_type?: string;
    search?: string;
    page?: string;
    page_size?: string;
  }) {
    const page = Math.max(1, Number(filters.page) || 1);
    const pageSize = Math.min(
      100,
      Math.max(1, Number(filters.page_size) || 10),
    );
    const values: unknown[] = [];
    const conditions: string[] = [];
    const addFilter = (column: string, value: string | undefined) => {
      if (!value) return;
      values.push(value);
      conditions.push(`${column} = $${values.length}`);
    };

    addFilter('pa.academic_year', filters.academic_year);
    addFilter('pa.semester', filters.semester);
    addFilter('pa.program_id', filters.program_id);
    addFilter('pa.year_level', filters.year_level);
    addFilter('pa.section', filters.section?.toUpperCase());
    addFilter('pa.professor_id', filters.professor_id);
    addFilter('pa.class_type', filters.class_type);
    if (filters.search?.trim()) {
      values.push(`%${filters.search.trim()}%`);
      const parameter = `$${values.length}`;
      conditions.push(
        `(p.code ILIKE ${parameter} OR p.name ILIKE ${parameter} OR c.code ILIKE ${parameter} OR c.title ILIKE ${parameter} OR up.email ILIKE ${parameter} OR (up.firstname || ' ' || up.lastname) ILIKE ${parameter} OR pa.section ILIKE ${parameter})`,
      );
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const from = `FROM professor_allocations pa
      JOIN user_professors up ON up.id = pa.professor_id
      JOIN programs p ON p.id = pa.program_id
      JOIN curriculum_courses c ON c.id = pa.course_id
      LEFT JOIN LATERAL (
        SELECT JSON_AGG(
          JSON_BUILD_OBJECT(
            'day_of_week', schedule.day_of_week,
            'start_time', TO_CHAR(schedule.start_time, 'HH24:MI'),
            'end_time', TO_CHAR(schedule.end_time, 'HH24:MI'),
            'hours', schedule.hours,
            'sequence_number', schedule.schedule_order
          ) ORDER BY schedule.schedule_order
        ) AS schedules
          FROM allocation_schedules schedule
         WHERE schedule.allocation_id = pa.id
      ) schedule_data ON TRUE
      LEFT JOIN LATERAL (
        SELECT JSON_AGG(
          JSON_BUILD_OBJECT(
            'day_of_week', legacy.day_of_week,
            'start_time', TO_CHAR(pa.start_time, 'HH24:MI'),
            'end_time', TO_CHAR(
              pa.start_time + (duration.hours * INTERVAL '1 hour'),
              'HH24:MI'
            ),
            'hours', duration.hours,
            'sequence_number', legacy.ordinality
          ) ORDER BY legacy.ordinality
        ) AS schedules
          FROM UNNEST(pa.day_of_week) WITH ORDINALITY
            AS legacy(day_of_week, ordinality)
          CROSS JOIN LATERAL (
            SELECT CASE
                     WHEN c.units <= ${ALLOCATION_CONFIG.maxSessionHours}
                       THEN c.units
                     WHEN legacy.ordinality = 1
                       THEN ${ALLOCATION_CONFIG.maxSessionHours}
                     ELSE c.units - ${ALLOCATION_CONFIG.maxSessionHours}
                   END AS hours
          ) duration
         WHERE pa.start_time IS NOT NULL
           AND legacy.ordinality <= ${ALLOCATION_CONFIG.maxDays}
           AND c.units BETWEEN 1 AND
               ${ALLOCATION_CONFIG.maxDays * ALLOCATION_CONFIG.maxSessionHours}
      ) legacy_schedule_data ON TRUE`;
    const [items, count] = await Promise.all([
      this.pool.query(
        `SELECT pa.*, COALESCE(
                  schedule_data.schedules,
                  legacy_schedule_data.schedules,
                  '[]'::json
                ) AS schedules,
                up.email AS professor_email,
                up.firstname, up.middlename, up.lastname,
                p.code AS program_code, p.name AS program_name,
                c.code AS course_code, c.title AS course_title
           ${from} ${where}
          ORDER BY pa.academic_year DESC, pa.semester, p.code, c.code, pa.year_level, pa.section
          LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
      this.pool.query(`SELECT COUNT(*)::int AS total ${from} ${where}`, values),
    ]);
    const total = count.rows[0]?.total ?? 0;
    return {
      items: items.rows,
      total,
      page,
      page_size: pageSize,
      pages: Math.ceil(total / pageSize),
    };
  }

  async validate(
    inputs: AllocationInput[],
    importMode = false,
  ): Promise<ValidationResult> {
    if (!Array.isArray(inputs) || inputs.length > 5000) {
      throw new BadRequestException(
        'Submit between 1 and 5,000 allocation rows.',
      );
    }
    const client = await this.pool.connect();
    try {
      return publicValidation(
        await this.validateRows(client, inputs, importMode),
      );
    } finally {
      client.release();
    }
  }

  async create(input: AllocationInput, adminId: string | null) {
    return this.persist([input], adminId, 'all-or-nothing', false);
  }

  async update(id: string, input: AllocationInput) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT id, academic_year, semester, class_type, room
           FROM professor_allocations
          WHERE id = $1
          FOR UPDATE`,
        [id],
      );
      if (!existing.rowCount)
        throw new NotFoundException('Allocation not found.');

      await this.lockRoomTerms(client, [input, existing.rows[0]]);
      const validation = await this.validateRows(client, [{ ...input, id }]);
      if (validation.invalidCount) {
        throw new BadRequestException({
          message: 'Correct the highlighted allocation fields.',
          errors: validation.rows,
        });
      }

      const value = validation.rows[0].normalized!;
      const updated = await client.query(
        `UPDATE professor_allocations
            SET professor_id = $1, program_id = $2, course_id = $3,
                course_units = $4, year_level = $5, section = $6,
                academic_year = $7, semester = $8, class_type = $9, room = $10,
                updated_at = NOW()
          WHERE id = $11
          RETURNING id`,
        [
          value.professor_id,
          value.program_id,
          value.course_id,
          value.course_units,
          value.year_level,
          value.section,
          value.academic_year,
          value.semester,
          value.class_type,
          value.room,
          id,
        ],
      );
      await client.query(
        'DELETE FROM allocation_schedules WHERE allocation_id = $1',
        [id],
      );
      await this.insertSchedules(client, id, value.schedules);
      await client.query('COMMIT');
      return { id: updated.rows[0].id };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async remove(id: string) {
    const result = await this.pool.query(
      'DELETE FROM professor_allocations WHERE id = $1 RETURNING id',
      [id],
    );
    if (!result.rowCount) throw new NotFoundException('Allocation not found.');
    return { id };
  }

  async removeForProfessor(id: string, professorId: string) {
    const result = await this.pool.query(
      'DELETE FROM professor_allocations WHERE id = $1 AND professor_id = $2 RETURNING id',
      [id, professorId],
    );
    if (!result.rowCount) throw new NotFoundException('Allocation not found.');
    return { id };
  }

  async getMyAllocations(
    professorId: string,
    academicYear?: string,
    semester?: string,
    allTerms = false,
  ) {
    const term = detectAcademicTerm(new Date());
    const resolvedYear = allTerms
      ? undefined
      : academicYear?.trim() || term.academic_year;
    const resolvedSemester = allTerms
      ? undefined
      : semester?.trim() || term.semester;

    const allTermRows = await this.listAcademicTerms();
    const termMap = new Map(
      allTermRows.map((t) => [`${t.academic_year}::${t.semester}`, t]),
    );

    const items: Array<
      Record<string, unknown> & {
        term_start_date: string | null;
        term_end_date: string | null;
      }
    > = [];

    for (let page = 1; ; page++) {
      const result = await this.list({
        professor_id: professorId,
        ...(resolvedYear ? { academic_year: resolvedYear } : {}),
        ...(resolvedSemester ? { semester: resolvedSemester } : {}),
        page: String(page),
        page_size: '100',
      });
      for (const item of result.items) {
        const match = termMap.get(`${item.academic_year}::${item.semester}`);
        items.push({
          ...item,
          term_start_date: match?.start_date ?? null,
          term_end_date: match?.end_date ?? null,
        });
      }
      if (page >= result.pages || !result.items.length) {
        const singleTerm =
          resolvedYear && resolvedSemester
            ? (termMap.get(`${resolvedYear}::${resolvedSemester}`) ?? null)
            : null;
        return {
          academic_year: resolvedYear ?? term.academic_year,
          semester: resolvedSemester ?? term.semester,
          term_start_date: singleTerm?.start_date ?? null,
          term_end_date: singleTerm?.end_date ?? null,
          items,
        };
      }
    }
  }

  async listAcademicTerms() {
    const res = await this.pool.query<{
      id: string;
      academic_year: string;
      semester: string;
      start_date: string;
      end_date: string;
      updated_at: string;
    }>(
      `SELECT id,
              academic_year,
              semester,
              to_char(start_date, 'YYYY-MM-DD') AS start_date,
              to_char(end_date, 'YYYY-MM-DD') AS end_date,
              updated_at
         FROM academic_terms
        ORDER BY academic_year DESC,
                 CASE semester WHEN '1st' THEN 1 WHEN '2nd' THEN 2 ELSE 3 END ASC`,
    );
    return res.rows;
  }

  async getAcademicTerm(academicYear: string, semester: string) {
    const res = await this.pool.query<{
      id: string;
      academic_year: string;
      semester: string;
      start_date: string;
      end_date: string;
    }>(
      `SELECT id,
              academic_year,
              semester,
              to_char(start_date, 'YYYY-MM-DD') AS start_date,
              to_char(end_date, 'YYYY-MM-DD') AS end_date
         FROM academic_terms
        WHERE academic_year = $1 AND semester = $2
        LIMIT 1`,
      [academicYear, semester],
    );
    return res.rows[0] ?? null;
  }

  async upsertAcademicTerm(input: {
    academic_year: string;
    semester: string;
    start_date: string;
    end_date: string;
    admin_id?: string | null;
  }) {
    const academicYear = (input.academic_year ?? '').trim();
    const semester = (input.semester ?? '').trim();
    const startDate = (input.start_date ?? '').trim();
    const endDate = (input.end_date ?? '').trim();

    if (!/^\d{4}-\d{4}$/.test(academicYear)) {
      throw new BadRequestException(
        'Academic year must be in YYYY-YYYY format (e.g. 2026-2027).',
      );
    }
    if (!['1st', '2nd', 'Summer'].includes(semester)) {
      throw new BadRequestException('Semester must be 1st, 2nd, or Summer.');
    }
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(endDate)
    ) {
      throw new BadRequestException(
        'Start date and end date must be in YYYY-MM-DD format.',
      );
    }
    if (endDate < startDate) {
      throw new BadRequestException(
        'End date must be on or after the start date.',
      );
    }

    const overlap = await this.pool.query<{
      academic_year: string;
      semester: string;
      start_date: string;
      end_date: string;
    }>(
      `SELECT academic_year,
              semester,
              to_char(start_date, 'YYYY-MM-DD') AS start_date,
              to_char(end_date, 'YYYY-MM-DD') AS end_date
         FROM academic_terms
        WHERE NOT (academic_year = $1 AND semester = $2)
          AND start_date <= $4::date
          AND end_date >= $3::date
        LIMIT 1`,
      [academicYear, semester, startDate, endDate],
    );
    if (overlap.rows.length > 0) {
      const o = overlap.rows[0];
      throw new BadRequestException(
        `Dates overlap with ${o.semester} (${o.academic_year}: ${o.start_date} to ${o.end_date}).`,
      );
    }

    const res = await this.pool.query<{
      id: string;
      academic_year: string;
      semester: string;
      start_date: string;
      end_date: string;
      updated_at: string;
    }>(
      `INSERT INTO academic_terms (academic_year, semester, start_date, end_date, updated_by)
       VALUES ($1, $2, $3::date, $4::date, $5)
       ON CONFLICT (academic_year, semester) DO UPDATE
         SET start_date = EXCLUDED.start_date,
             end_date = EXCLUDED.end_date,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()
       RETURNING id,
                 academic_year,
                 semester,
                 to_char(start_date, 'YYYY-MM-DD') AS start_date,
                 to_char(end_date, 'YYYY-MM-DD') AS end_date,
                 updated_at`,
      [academicYear, semester, startDate, endDate, input.admin_id ?? null],
    );
    return res.rows[0];
  }

  async deleteAcademicTerm(academicYear: string, semester: string) {
    const year = academicYear.trim();
    const sem = semester.trim();
    const res = await this.pool.query(
      `DELETE FROM academic_terms
        WHERE academic_year = $1 AND semester = $2`,
      [year, sem],
    );
    return { deleted: (res.rowCount ?? 0) > 0 };
  }

  async import(
    inputs: AllocationInput[],
    adminId: string | null,
    importOnlyValid: boolean,
  ) {
    return this.persist(inputs, adminId, 'import', importOnlyValid);
  }

  async ensureCoursesForProfessorImport(
    inputs: AllocationInput[],
  ): Promise<AllocationInput[]> {
    const normalizeCode = (value: string) =>
      value.replace(/[\s-]+/g, '').toLowerCase();

    const [programsRes, coursesRes] = await Promise.all([
      this.pool.query<{
        id: string;
        code: string;
        department_id: string | null;
        department_name: string | null;
      }>(
        `SELECT id, code, department_id, department_name
           FROM programs
          WHERE is_active = TRUE`,
      ),
      this.pool.query<{ id: string; code: string; is_active: boolean }>(
        `SELECT id, code, is_active FROM curriculum_courses`,
      ),
    ]);

    const programByExact = new Map<string, (typeof programsRes.rows)[number]>();
    const programByNorm = new Map<string, (typeof programsRes.rows)[number]>();
    for (const p of programsRes.rows) {
      programByExact.set(p.code.toLowerCase(), p);
      programByNorm.set(normalizeCode(p.code), p);
    }

    const courseByExact = new Map<string, (typeof coursesRes.rows)[number]>();
    const courseByNorm = new Map<string, (typeof coursesRes.rows)[number]>();
    for (const c of coursesRes.rows) {
      courseByExact.set(c.code.toLowerCase(), c);
      courseByNorm.set(normalizeCode(c.code), c);
    }

    const resolved: AllocationInput[] = [];
    for (const input of inputs) {
      const rawProgram = text(input.program);
      const program =
        programByExact.get(rawProgram.toLowerCase()) ??
        programByNorm.get(normalizeCode(rawProgram));

      const rawCourse = text(input.course);
      const existingCourse =
        courseByExact.get(rawCourse.toLowerCase()) ??
        courseByNorm.get(normalizeCode(rawCourse));

      let courseCode = existingCourse ? existingCourse.code : rawCourse;

      if (!existingCourse && rawCourse && text(input.course_title)) {
        const canonicalCode = rawCourse.toUpperCase();
        const units =
          Number.isInteger(Number(input.course_units)) &&
          Number(input.course_units) > 0
            ? Number(input.course_units)
            : 3;
        await this.pool.query(
          `INSERT INTO curriculum_courses (
             code, title, department_id, department_name, units, is_active
           ) VALUES ($1, $2, $3, $4, $5, TRUE)
           ON CONFLICT (code) DO NOTHING`,
          [
            canonicalCode,
            text(input.course_title),
            program?.department_id ?? null,
            program?.department_name ?? null,
            units,
          ],
        );
        const created = {
          id: canonicalCode,
          code: canonicalCode,
          is_active: true,
        };
        courseByExact.set(canonicalCode.toLowerCase(), created);
        courseByNorm.set(normalizeCode(canonicalCode), created);
        courseCode = canonicalCode;
      }

      resolved.push({
        ...input,
        program: program ? program.code : rawProgram,
        course: courseCode,
      });
    }

    return resolved;
  }

  private async persist(
    inputs: AllocationInput[],
    adminId: string | null,
    operation: 'all-or-nothing' | 'import',
    importOnlyValid: boolean,
  ) {
    if (!inputs.length || inputs.length > 5000) {
      throw new BadRequestException(
        'Submit between 1 and 5,000 allocation rows.',
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.lockRoomTerms(client, inputs);
      const validation = await this.validateRows(
        client,
        inputs,
        operation === 'import',
      );
      if (validation.invalidCount && !importOnlyValid) {
        throw new BadRequestException({
          message: 'No allocations were saved. Review the validation errors.',
          errors: publicValidation(validation).rows,
        });
      }

      const validRows = validation.rows.filter(
        (row) => row.normalized && !Object.keys(row.errors).length,
      );
      const batchId = operation === 'import' ? randomUUID() : null;
      let insertedCount = 0;
      let updatedCount = 0;
      for (const row of validRows) {
        const value = row.normalized!;
        if (operation === 'import' && row.existing_id) {
          const allocationId = row.existing_id;
          await client.query(
            `UPDATE professor_allocations
                SET professor_id = $1, program_id = $2, course_id = $3,
                    course_units = $4, year_level = $5, section = $6,
                    academic_year = $7, semester = $8, class_type = $9,
                    room = $10, updated_at = NOW()
              WHERE id = $11`,
            [
              value.professor_id,
              value.program_id,
              value.course_id,
              value.course_units,
              value.year_level,
              value.section,
              value.academic_year,
              value.semester,
              value.class_type,
              value.room,
              allocationId,
            ],
          );
          await client.query(
            'DELETE FROM allocation_schedules WHERE allocation_id = $1',
            [allocationId],
          );
          await this.insertSchedules(client, allocationId, value.schedules);
          updatedCount += 1;
          continue;
        }
        const inserted = await client.query(
          `INSERT INTO professor_allocations (
             professor_id, course_id, program_id, course_units, year_level,
             section, academic_year, semester, class_type, room, created_by,
             import_batch_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id`,
          [
            value.professor_id,
            value.course_id,
            value.program_id,
            value.course_units,
            value.year_level,
            value.section,
            value.academic_year,
            value.semester,
            value.class_type,
            value.room,
            adminId,
            batchId,
          ],
        );
        await this.insertSchedules(
          client,
          inserted.rows[0].id,
          value.schedules,
        );
        insertedCount += 1;
      }
      await client.query('COMMIT');
      return {
        import_batch_id: batchId,
        inserted: insertedCount,
        updated: updatedCount,
        skipped: validation.invalidCount,
        validation: publicValidation(validation),
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the original transaction error.
      }
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '23505'
      ) {
        throw new BadRequestException(
          'An allocation with the same course, year, section, academic year, and semester already exists.',
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  private async lockRoomTerms(
    client: PoolClient,
    inputs: Pick<
      AllocationInput,
      'academic_year' | 'semester' | 'class_type' | 'room'
    >[],
  ) {
    const terms = new Set(
      inputs.flatMap((input) => {
        const classType = normalizeClassType(input.class_type);
        const room = normalizeRoom(input.room);
        return classType && classType !== 'Online' && room
          ? [`${text(input.academic_year)}|${text(input.semester)}`]
          : [];
      }),
    );
    for (const term of [...terms].sort()) {
      const [academicYear, semester] = term.split('|');
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
        [academicYear, semester],
      );
    }
  }

  private async insertSchedules(
    client: PoolClient,
    allocationId: string,
    schedules: ScheduleSlot[],
  ) {
    if (!schedules.length) return;
    await client.query(
      `INSERT INTO allocation_schedules (
         allocation_id, day_of_week, start_time, end_time, hours, schedule_order
       )
       SELECT $1, schedule.day, schedule.start_time::TIME,
              schedule.end_time::TIME, schedule.hours::SMALLINT,
              schedule.sequence_number::SMALLINT
         FROM UNNEST(
           $2::TEXT[], $3::TEXT[], $4::TEXT[], $5::INTEGER[], $6::INTEGER[]
         ) AS schedule(day, start_time, end_time, hours, sequence_number)`,
      [
        allocationId,
        schedules.map((schedule) => schedule.day_of_week),
        schedules.map((schedule) => schedule.start_time),
        schedules.map((schedule) => schedule.end_time),
        schedules.map((schedule) => schedule.hours),
        schedules.map((schedule) => schedule.sequence_number),
      ],
    );
  }

  private async validateRows(
    client: PoolClient,
    inputs: AllocationInput[],
    importMode = false,
  ): Promise<ValidationResult> {
    const [professors, programs, courses] = await Promise.all([
      client.query(
        `SELECT id, email, firstname, lastname
           FROM user_professors
          WHERE is_banned = FALSE`,
      ),
      client.query(
        `SELECT id, code, department_id, department_name FROM programs WHERE is_active = TRUE`,
      ),
      client.query(
        `SELECT id, code, department_id, department_name, units
           FROM curriculum_courses
          WHERE is_active = TRUE`,
      ),
    ]);
    const byKey = <T extends { id: string; code?: string; email?: string }>(
      rows: T[],
      keys: (row: T) => string[],
    ) => {
      const lookup = new Map<string, T>();
      for (const row of rows) {
        for (const key of keys(row)) lookup.set(key.toLowerCase(), row);
      }
      return lookup;
    };
    const professorLookup = byKey(professors.rows, (row) => [
      row.id,
      row.email,
    ]);
    const programLookup = byKey(programs.rows, (row) => [row.id, row.code]);
    const courseLookup = byKey(courses.rows, (row) => [row.id, row.code]);

    const results: RowValidation[] = inputs.map((input, index) => {
      const errors: Record<string, string[]> = {};
      const scheduleConflicts: RowValidation['schedule_conflicts'] = [];
      const roomConflicts: RowValidation['room_conflicts'] = [];
      const warnings: string[] = [];
      const addError = (field: string, message: string) => {
        errors[field] = [...(errors[field] ?? []), message];
      };
      const professor = professorLookup.get(
        text(input.professor).toLowerCase(),
      );
      const program = programLookup.get(text(input.program).toLowerCase());
      const course = courseLookup.get(text(input.course).toLowerCase());
      if (!professor) addError('professor', 'Select an active professor.');
      if (!program) addError('program', 'Select an active program.');
      if (!course) addError('course', 'Select an active course.');

      const yearText = text(input.year_level);
      const yearLevel = /^[1-4]$/.test(yearText) ? Number(yearText) : NaN;
      if (!Number.isInteger(yearLevel))
        addError('year_level', 'Year level must be from 1 to 4.');

      const section = text(input.section).toUpperCase();
      if (!['A', 'B', 'C', 'D'].includes(section)) {
        addError('section', 'Section must be A, B, C, or D.');
      }

      const academicYear = text(input.academic_year);
      const yearMatch = /^(\d{4})-(\d{4})$/.exec(academicYear);
      if (!yearMatch || Number(yearMatch[2]) !== Number(yearMatch[1]) + 1) {
        addError(
          'academic_year',
          'Use consecutive years in YYYY-YYYY format (for example, 2026-2027).',
        );
      }

      const rawSemester = text(input.semester).toLowerCase();
      const semester =
        rawSemester === '1st'
          ? '1st'
          : rawSemester === '2nd'
            ? '2nd'
            : rawSemester === 'summer'
              ? 'Summer'
              : null;
      if (!semester)
        addError('semester', 'Semester must be 1st, 2nd, or Summer.');

      const classTypeRoom = assessClassTypeRoom(input.class_type, input.room);
      if (!classTypeRoom.classType) {
        classTypeRoom.errors
          .filter((message) => message.startsWith('Invalid Class Type'))
          .forEach((message) => addError('class_type', message));
      }
      classTypeRoom.errors
        .filter((message) => !message.startsWith('Invalid Class Type'))
        .forEach((message) => addError('room', message));
      warnings.push(...classTypeRoom.warnings);

      if (program && course) {
        const sameDepartment =
          program.department_id && course.department_id
            ? program.department_id === course.department_id
            : text(program.department_name).toLowerCase() !== '' &&
              text(program.department_name).toLowerCase() ===
                text(course.department_name).toLowerCase();
        if (!sameDepartment) {
          addError(
            'course',
            'Course does not belong to the selected program department.',
          );
        }
      }

      const rawSchedules = Array.isArray(input.schedules)
        ? input.schedules
        : [];
      if (!Array.isArray(input.schedules)) {
        addError(
          'schedules',
          'Provide one or two schedule days and start times.',
        );
      }
      const schedules = rawSchedules.map((schedule) => ({
        day_of_week:
          normalizeDay(schedule?.day_of_week) ?? text(schedule?.day_of_week),
        start_time: text(schedule?.start_time),
      }));
      if (schedules.some((schedule) => !normalizeDay(schedule.day_of_week))) {
        addError('schedules', 'Choose a valid weekday for each scheduled day.');
      }
      const assessment = course
        ? assessSchedules(Number(course.units), schedules)
        : { schedules: [], errors: [] };
      assessment.errors.forEach((message) => addError('schedules', message));

      const normalized: NormalizedAllocation | undefined =
        professor &&
        program &&
        course &&
        !Object.keys(errors).length &&
        semester &&
        classTypeRoom.classType &&
        Number.isInteger(Number(course.units))
          ? {
              professor_id: professor.id,
              program_id: program.id,
              course_id: course.id,
              course_units: Number(course.units),
              year_level: yearLevel,
              section,
              academic_year: academicYear,
              semester,
              class_type: classTypeRoom.classType,
              schedules: assessment.schedules,
              room: classTypeRoom.room,
            }
          : undefined;
      return {
        index: index + 1,
        errors,
        schedule_conflicts: scheduleConflicts,
        room_conflicts: roomConflicts,
        warnings,
        normalized,
      };
    });

    if (importMode) {
      const duplicateGroups = new Map<string, number[]>();
      inputs.forEach((input, index) => {
        const program = programLookup.get(text(input.program).toLowerCase());
        const course = courseLookup.get(text(input.course).toLowerCase());
        const yearLevel = text(input.year_level);
        const section = text(input.section).toUpperCase();
        const academicYear = text(input.academic_year);
        const semester = text(input.semester).toLowerCase();
        if (
          !program ||
          !course ||
          !/^[1-4]$/.test(yearLevel) ||
          !['A', 'B', 'C', 'D'].includes(section) ||
          !/^(\d{4})-(\d{4})$/.test(academicYear) ||
          !['1st', '2nd', 'summer'].includes(semester)
        ) {
          return;
        }
        const key = [
          program.id,
          course.id,
          yearLevel,
          section,
          academicYear,
          semester,
        ].join('|');
        duplicateGroups.set(key, [
          ...(duplicateGroups.get(key) ?? []),
          index + 1,
        ]);
      });
      for (const indexes of duplicateGroups.values()) {
        if (indexes.length < 2) continue;
        for (const index of indexes) {
          const row = results[index - 1];
          row.errors.course = [
            ...(row.errors.course ?? []),
            'Multiple spreadsheet rows target the same allocation. Keep only one row for this program, course, year, section, and term.',
          ];
          row.normalized = undefined;
        }
      }
    }

    if (importMode) {
      const matchCandidates = results.flatMap((result) =>
        result.normalized
          ? [{ ...result.normalized, row_index: result.index }]
          : [],
      );
      if (matchCandidates.length) {
        const existingMatches = await client.query(
          `WITH candidates AS (
             SELECT * FROM jsonb_to_recordset($1::jsonb) AS candidate(
               program_id UUID, course_id UUID, year_level INTEGER,
               section TEXT, academic_year TEXT, semester TEXT,
               row_index INTEGER
             )
           )
           SELECT candidates.row_index, pa.id
             FROM candidates
             JOIN professor_allocations pa
               ON pa.program_id = candidates.program_id
              AND pa.course_id = candidates.course_id
              AND pa.year_level = candidates.year_level
              AND pa.section = candidates.section
              AND pa.academic_year = candidates.academic_year
              AND pa.semester = candidates.semester
           FOR UPDATE OF pa`,
          [JSON.stringify(matchCandidates)],
        );
        const matchesByIndex = new Map<number, string[]>();
        for (const match of existingMatches.rows) {
          const index = Number(match.row_index);
          matchesByIndex.set(index, [
            ...(matchesByIndex.get(index) ?? []),
            String(match.id),
          ]);
        }
        for (const [index, matches] of matchesByIndex) {
          const row = results[index - 1];
          if (matches.length > 1) {
            row.errors.course = [
              ...(row.errors.course ?? []),
              'Multiple existing allocations match this class and term. Resolve the duplicate records before importing.',
            ];
            row.normalized = undefined;
          } else {
            row.existing_id = matches[0];
          }
        }
      }
    }

    const candidates = results.flatMap((result) =>
      result.normalized
        ? [
            {
              ...result.normalized,
              index: result.index,
              ignore_id: importMode
                ? (result.existing_id ?? null)
                : (inputs[result.index - 1]?.id ?? null),
            },
          ]
        : [],
    );
    const inputKeys = new Map<string, number[]>();
    const courseByIndex = new Map(
      candidates.map((candidate) => [candidate.index, candidate.course_id]),
    );
    for (const candidate of candidates) {
      const key = uniqueKey(candidate);
      inputKeys.set(key, [...(inputKeys.get(key) ?? []), candidate.index]);
    }
    for (const indexes of inputKeys.values()) {
      if (indexes.length > 1) {
        const duplicateCourses = new Set(
          indexes.map((index) => courseByIndex.get(index)),
        );
        const message =
          duplicateCourses.size === 1
            ? 'Multiple spreadsheet rows target the same allocation. Keep only one row for this program, course, year, section, and term.'
            : 'Only one course may be allocated to this program/year/section in an academic term.';
        for (const index of indexes) {
          results[index - 1].errors.course = [
            ...(results[index - 1].errors.course ?? []),
            message,
          ];
          results[index - 1].normalized = undefined;
        }
      }
    }

    if (candidates.length) {
      const existing = await client.query(
        `WITH candidates AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS candidate(
             program_id UUID, course_id UUID, year_level INTEGER,
             section TEXT, academic_year TEXT, semester TEXT,
             ignore_id UUID, index INTEGER
           )
         )
         SELECT candidates.index, candidates.year_level, up.firstname, up.lastname,
                c.code AS course_code, pa.section
           FROM candidates
           JOIN professor_allocations pa
             ON pa.program_id = candidates.program_id
            AND pa.course_id = candidates.course_id
            AND pa.year_level = candidates.year_level
            AND pa.section = candidates.section
            AND pa.academic_year = candidates.academic_year
            AND pa.semester = candidates.semester
            AND pa.id IS DISTINCT FROM candidates.ignore_id
           JOIN user_professors up ON up.id = pa.professor_id
           JOIN curriculum_courses c ON c.id = pa.course_id`,
        [JSON.stringify(candidates)],
      );
      for (const conflict of existing.rows) {
        const result = results[Number(conflict.index) - 1];
        result.errors.course = [
          ...(result.errors.course ?? []),
          `Section ${conflict.year_level}-${conflict.section} already has course ${conflict.course_code} assigned in this term.`,
        ];
        result.normalized = undefined;
      }
    }

    const scheduleCandidates = candidates.flatMap((candidate) =>
      candidate.schedules.map((schedule) => ({
        row_index: candidate.index,
        schedule_index: schedule.sequence_number,
        allocation_id: candidate.ignore_id,
        professor_id: candidate.professor_id,
        course_id: candidate.course_id,
        year_level: candidate.year_level,
        section: candidate.section,
        program_id: candidate.program_id,
        program_code:
          programLookup.get(candidate.program_id.toLowerCase())?.code ?? '',
        course_code:
          courseLookup.get(candidate.course_id.toLowerCase())?.code ?? '',
        academic_year: candidate.academic_year,
        semester: candidate.semester,
        class_type: candidate.class_type,
        room: candidate.room ?? '',
        day_of_week: schedule.day_of_week,
        start_time: schedule.start_time,
        end_time: schedule.end_time,
      })),
    );
    const classDescription = (candidate: (typeof candidates)[number]) => {
      const programCode =
        programLookup.get(candidate.program_id.toLowerCase())?.code ??
        'Program';
      const courseCode =
        courseLookup.get(candidate.course_id.toLowerCase())?.code ?? 'Course';
      const professor = professorLookup.get(
        candidate.professor_id.toLowerCase(),
      );
      const professorName =
        `${text(professor?.firstname)} ${text(professor?.lastname)}`.trim() ||
        'Unknown professor';
      return `Prof. ${professorName} (${programCode} ${candidate.year_level}-${candidate.section}, ${courseCode})`;
    };
    const addRoomConflict = (
      rowIndex: number,
      detail: RowValidation['room_conflicts'][number],
    ) => {
      const row = results[rowIndex - 1];
      row.room_conflicts.push(detail);
      row.warnings.push(detail.message);
    };
    const fileRoomConflicts = findFileRoomConflicts(
      candidates.map((candidate) => ({
        row_index: candidate.index,
        class_type: candidate.class_type,
        room: candidate.room,
        academic_year: candidate.academic_year,
        semester: candidate.semester,
        schedules: candidate.schedules,
      })),
    );
    for (const conflict of fileRoomConflicts) {
      const first = candidates.find(
        (candidate) => candidate.index === conflict.first_row_index,
      )!;
      const second = candidates.find(
        (candidate) => candidate.index === conflict.second_row_index,
      )!;
      const overlapTime = formatRoomTimeRange(
        conflict.start_time,
        conflict.end_time,
      );
      const firstFileRow = inputs[first.index - 1].rowNumber ?? first.index + 1;
      const secondFileRow =
        inputs[second.index - 1].rowNumber ?? second.index + 1;
      addRoomConflict(first.index, {
        schedule_index: conflict.first_schedule_index,
        value: conflict.room,
        day_of_week: conflict.day_of_week,
        start_time: conflict.start_time,
        end_time: conflict.end_time,
        conflict_source: 'file',
        conflict_row: second.index,
        message: `Room ${conflict.room} is already used on ${conflict.day_of_week} ${overlapTime} by ${classDescription(second)} (Row ${secondFileRow} of this file).`,
      });
      addRoomConflict(second.index, {
        schedule_index: conflict.second_schedule_index,
        value: conflict.room,
        day_of_week: conflict.day_of_week,
        start_time: conflict.start_time,
        end_time: conflict.end_time,
        conflict_source: 'file',
        conflict_row: first.index,
        message: `Room ${conflict.room} is already used on ${conflict.day_of_week} ${overlapTime} by ${classDescription(first)} (Row ${firstFileRow} of this file).`,
      });
    }
    const reportBatchConflict = (
      candidate: (typeof scheduleCandidates)[number],
      message: string,
    ) => {
      const row = results[candidate.row_index - 1];
      row.schedule_conflicts.push({
        schedule_index: candidate.schedule_index,
        kind: 'professor',
        message,
      });
      row.errors.schedules = [...(row.errors.schedules ?? []), message];
      row.normalized = undefined;
    };
    for (
      let firstIndex = 0;
      firstIndex < scheduleCandidates.length;
      firstIndex += 1
    ) {
      const first = scheduleCandidates[firstIndex];
      for (
        let secondIndex = firstIndex + 1;
        secondIndex < scheduleCandidates.length;
        secondIndex += 1
      ) {
        const second = scheduleCandidates[secondIndex];
        if (
          first.row_index === second.row_index ||
          first.academic_year !== second.academic_year ||
          first.semester !== second.semester ||
          first.day_of_week !== second.day_of_week ||
          first.start_time >= second.end_time ||
          first.end_time <= second.start_time
        )
          continue;

        const firstClass = `${courseLookup.get(first.course_id.toLowerCase())?.code ?? 'Course'} Section ${first.section}`;
        const secondClass = `${courseLookup.get(second.course_id.toLowerCase())?.code ?? 'Course'} Section ${second.section}`;
        const professor = professorLookup.get(first.professor_id.toLowerCase());
        const professorName =
          `${text(professor?.firstname)} ${text(professor?.lastname)}`.trim() ||
          'The selected professor';
        if (first.professor_id === second.professor_id) {
          reportBatchConflict(
            first,
            `Professor ${professorName} has an overlapping class ${secondClass} on ${first.day_of_week} in submitted row ${second.row_index}.`,
          );
          reportBatchConflict(
            second,
            `Professor ${professorName} has an overlapping class ${firstClass} on ${second.day_of_week} in submitted row ${first.row_index}.`,
          );
        }
      }
    }

    if (scheduleCandidates.length) {
      const conflicts = await client.query(
        `WITH candidates AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS candidate(
             row_index INTEGER, schedule_index INTEGER, allocation_id UUID,
             professor_id UUID, room TEXT, day_of_week TEXT,
               start_time TIME, end_time TIME, course_id UUID,
               year_level INTEGER, section TEXT, program_id UUID,
               program_code TEXT, course_code TEXT,
               academic_year TEXT, semester TEXT, class_type TEXT
           )
         )
         SELECT candidates.row_index, candidates.schedule_index,
                candidates.professor_id = pa.professor_id AS professor_conflict,
                  candidates.class_type <> 'Online'
                    AND pa.class_type <> 'Online'
                    AND candidates.room <> '' AND pa.room IS NOT NULL
                    AND UPPER(REGEXP_REPLACE(TRIM(candidates.room), '\\s+', ' ', 'g')) =
                        UPPER(REGEXP_REPLACE(TRIM(pa.room), '\\s+', ' ', 'g')) AS room_conflict,
                  up.firstname, up.lastname, course.code AS course_code,
                  p.code AS program_code, pa.year_level, pa.section,
                  candidates.room AS candidate_room,
                schedule.day_of_week,
                  TO_CHAR(GREATEST(schedule.start_time, candidates.start_time), 'HH24:MI') AS overlap_start,
                  TO_CHAR(LEAST(schedule.end_time, candidates.end_time), 'HH24:MI') AS overlap_end
           FROM candidates
           JOIN allocation_schedules schedule
             ON schedule.day_of_week = candidates.day_of_week
            AND schedule.start_time < candidates.end_time
            AND schedule.end_time > candidates.start_time
           JOIN professor_allocations pa ON pa.id = schedule.allocation_id
           JOIN user_professors up ON up.id = pa.professor_id
           JOIN curriculum_courses course ON course.id = pa.course_id
           JOIN programs p ON p.id = pa.program_id
          WHERE pa.id IS DISTINCT FROM candidates.allocation_id
            AND pa.academic_year = candidates.academic_year
            AND pa.semester = candidates.semester
            AND (
              pa.professor_id = candidates.professor_id
              OR (
                candidates.class_type <> 'Online'
                AND pa.class_type <> 'Online'
                AND candidates.room <> '' AND pa.room IS NOT NULL
                AND UPPER(REGEXP_REPLACE(TRIM(candidates.room), '\\s+', ' ', 'g')) =
                    UPPER(REGEXP_REPLACE(TRIM(pa.room), '\\s+', ' ', 'g'))
              )
            )`,
        [JSON.stringify(scheduleCandidates)],
      );
      for (const conflict of conflicts.rows) {
        const row = results[Number(conflict.row_index) - 1];
        const day = conflict.day_of_week;
        if (conflict.professor_conflict) {
          row.schedule_conflicts.push({
            schedule_index: Number(conflict.schedule_index),
            kind: 'professor',
            message: `Professor ${conflict.firstname} ${conflict.lastname} already teaches ${conflict.course_code} Section ${conflict.section} on ${day} ${formatRoomTimeRange(conflict.overlap_start, conflict.overlap_end)}.`,
          });
          row.errors.schedules = [
            ...(row.errors.schedules ?? []),
            row.schedule_conflicts[row.schedule_conflicts.length - 1].message,
          ];
          row.normalized = undefined;
        }
        if (conflict.room_conflict) {
          addRoomConflict(Number(conflict.row_index), {
            schedule_index: Number(conflict.schedule_index),
            value: conflict.candidate_room,
            day_of_week: day,
            start_time: conflict.overlap_start,
            end_time: conflict.overlap_end,
            conflict_source: 'database',
            message: `Room ${conflict.candidate_room} is already used on ${day} ${formatRoomTimeRange(conflict.overlap_start, conflict.overlap_end)} by Prof. ${conflict.lastname} (${conflict.program_code} ${conflict.year_level}-${conflict.section}, ${conflict.course_code}).`,
          });
        }
      }
    }

    const validCount = results.filter(
      (row) => row.normalized && !Object.keys(row.errors).length,
    ).length;
    if (importMode) {
      for (const row of results) {
        row.action = Object.keys(row.errors).length
          ? 'error'
          : row.existing_id
            ? 'edited'
            : 'new';
      }
    }
    return {
      rows: results,
      validCount,
      invalidCount: results.length - validCount,
    };
  }
}
