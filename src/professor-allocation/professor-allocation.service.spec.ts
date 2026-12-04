import { DatabaseService } from '../database/database.service';
import { ProfessorAllocationService } from './professor-allocation.service';

const professorId = '00000000-0000-4000-8000-000000000001';
const programId = '00000000-0000-4000-8000-000000000002';
const courseId = '00000000-0000-4000-8000-000000000003';
const allocationId = '00000000-0000-4000-8000-000000000004';
const otherCourseId = '00000000-0000-4000-8000-000000000005';

function createService(
  roomConflicts: Record<string, unknown>[] = [],
  existingSectionAllocations: Record<string, unknown>[] = [],
  existingMatches: Record<string, unknown>[] = [],
) {
  const queries: { sql: string; values?: unknown[] }[] = [];
  const client = {
    query: jest.fn((sql: string, values?: unknown[]) => {
      queries.push({ sql, values });
      if (sql.includes('FROM user_professors')) {
        return {
          rows: [
            {
              id: professorId,
              email: 'professor@example.test',
              firstname: 'Ada',
              lastname: 'Cruz',
            },
          ],
        };
      }
      if (sql.includes('FROM programs')) {
        return {
          rows: [
            {
              id: programId,
              code: 'BSIT',
              department_id: 'department-1',
              department_name: 'Information Technology',
            },
          ],
        };
      }
      if (sql.includes('FROM curriculum_courses')) {
        return {
          rows: [
            {
              id: courseId,
              code: 'IT301',
              department_id: 'department-1',
              department_name: 'Information Technology',
              units: 3,
            },
            {
              id: otherCourseId,
              code: 'IT302',
              department_id: 'department-1',
              department_name: 'Information Technology',
              units: 3,
            },
          ],
        };
      }
      if (sql.includes('SELECT candidates.row_index, pa.id')) {
        return { rows: existingMatches };
      }
      if (sql.includes('candidate_room')) return { rows: roomConflicts };
      if (sql.includes('UPDATE professor_allocations')) {
        return { rows: [{ id: allocationId }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO professor_allocations')) {
        return { rows: [{ id: allocationId }], rowCount: 1 };
      }
      if (
        sql.includes('FROM candidates') &&
        sql.includes('JOIN professor_allocations pa') &&
        sql.includes('JOIN user_professors up')
      ) {
        return { rows: existingSectionAllocations };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = {
    connect: jest.fn().mockResolvedValue(client),
  };
  const database = {
    getClient: () => pool,
  } as unknown as DatabaseService;
  return {
    service: new ProfessorAllocationService(database),
    queries,
  };
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    professor: professorId,
    program: 'BSIT',
    course: 'IT301',
    year_level: '3',
    section: 'A',
    academic_year: '2026-2027',
    semester: '1st',
    class_type: 'F2F',
    room: 'room 101',
    schedules: [{ day_of_week: 'Wednesday', start_time: '12:00' }],
    ...overrides,
  };
}

describe('ProfessorAllocationService room conflicts', () => {
  it('reports an overlapping database room booking as a low-severity warning', async () => {
    const { service } = createService([
      {
        row_index: 1,
        schedule_index: 1,
        professor_conflict: false,
        room_conflict: true,
        firstname: 'Grace',
        lastname: 'Cruz',
        course_code: 'IT201',
        program_code: 'BSIT',
        year_level: 2,
        section: 'B',
        candidate_room: 'ROOM 101',
        day_of_week: 'Wednesday',
        overlap_start: '12:00',
        overlap_end: '13:00',
      },
    ]);

    const result = await service.validate([validInput()]);

    expect(result.validCount).toBe(1);
    expect(result.invalidCount).toBe(0);
    expect(result.rows[0].errors.room).toBeUndefined();
    expect(result.rows[0].warnings).toContain(
      'Room ROOM 101 is already used on Wednesday 12:00-1:00 PM by Prof. Cruz (BSIT 2-B, IT201).',
    );
    expect(result.rows[0].normalized).toBeDefined();
    expect(result.rows[0].room_conflicts[0].conflict_source).toBe('database');
  });

  it('passes the edited allocation id to the conflict query and scopes checks to its term', async () => {
    const { service, queries } = createService();

    const result = await service.validate([
      validInput({ id: allocationId, semester: '2nd' }),
    ]);

    expect(result.validCount).toBe(1);
    const conflictQuery = queries.find(({ sql }) =>
      sql.includes('candidate_room'),
    );
    expect(conflictQuery?.sql).toContain(
      'pa.academic_year = candidates.academic_year',
    );
    expect(conflictQuery?.sql).toContain('pa.semester = candidates.semester');
    const candidates = JSON.parse(String(conflictQuery?.values?.[0]));
    expect(candidates[0]).toMatchObject({
      allocation_id: allocationId,
      academic_year: '2026-2027',
      semester: '2nd',
    });
  });

  describe('ProfessorAllocationService import updates', () => {
    it('classifies unmatched imports as new and matched imports as edited', async () => {
      const newService = createService().service;
      const newResult = await newService.validate([validInput()], true);
      expect(newResult.rows[0].action).toBe('new');

      const { service, queries } = createService(
        [],
        [],
        [{ row_index: 1, id: allocationId }],
      );
      const editedResult = await service.validate(
        [validInput({ room: 'ROOM 202' })],
        true,
      );

      expect(editedResult.rows[0].action).toBe('edited');
      expect(editedResult.rows[0]).not.toHaveProperty('existing_id');
      const sectionQuery = queries.find(({ sql }) =>
        sql.includes('pa.id IS DISTINCT FROM candidates.ignore_id'),
      );
      const candidates = JSON.parse(String(sectionQuery?.values?.[0]));
      expect(candidates[0].ignore_id).toBe(allocationId);
    });

    it('updates a matched allocation instead of inserting another row', async () => {
      const { service, queries } = createService(
        [],
        [],
        [{ row_index: 1, id: allocationId }],
      );

      const result = await service.import(
        [validInput({ room: 'ROOM 202' })],
        professorId,
        false,
      );

      expect(result).toMatchObject({
        inserted: 0,
        updated: 1,
        skipped: 0,
      });
      expect(
        queries.some(({ sql }) => sql.includes('UPDATE professor_allocations')),
      ).toBe(true);
      expect(
        queries.some(({ sql }) =>
          sql.includes('INSERT INTO professor_allocations'),
        ),
      ).toBe(false);
    });

    it('marks duplicate spreadsheet rows for the same allocation as errors', async () => {
      const { service } = createService();
      const result = await service.validate(
        [
          validInput(),
          validInput({
            room: 'ROOM 202',
            schedules: [{ day_of_week: 'Thursday', start_time: '13:00' }],
          }),
        ],
        true,
      );

      expect(result.rows.map((row) => row.action)).toEqual(['error', 'error']);
      expect(result.rows[0].errors.course[0]).toContain(
        'Multiple spreadsheet rows target the same allocation',
      );
    });
  });

  describe('ProfessorAllocationService section course uniqueness', () => {
    it('rejects a different course for an already allocated program/year/section in the same term', async () => {
      const { service, queries } = createService(
        [],
        [
          {
            index: 1,
            year_level: 3,
            section: 'A',
            firstname: 'Ada',
            lastname: 'Cruz',
            course_code: 'IT301',
          },
        ],
      );

      const result = await service.validate([validInput({ course: 'IT302' })]);

      expect(result.invalidCount).toBe(1);
      expect(result.rows[0].errors.course).toContain(
        'Section 3-A already has course IT301 assigned in this term; only one course is allowed per program/year/section.',
      );
      const sectionQuery = queries.find(
        ({ sql }) =>
          sql.includes('FROM candidates') &&
          sql.includes('JOIN professor_allocations pa') &&
          sql.includes('JOIN user_professors up'),
      );
      expect(sectionQuery?.sql).not.toContain(
        'pa.course_id = candidates.course_id',
      );
      expect(sectionQuery?.sql).toContain(
        'pa.academic_year = candidates.academic_year',
      );
      expect(sectionQuery?.sql).toContain('pa.semester = candidates.semester');
    });

    it('rejects different courses for the same program/year/section within one submitted batch', async () => {
      const { service } = createService();
      const result = await service.validate([
        validInput({
          class_type: 'Online',
          room: '',
          schedules: [{ day_of_week: 'Monday', start_time: '09:00' }],
        }),
        validInput({
          course: 'IT302',
          class_type: 'Online',
          room: '',
          schedules: [{ day_of_week: 'Tuesday', start_time: '09:00' }],
        }),
      ]);

      expect(result.invalidCount).toBe(2);
      expect(result.rows[0].errors.course).toContain(
        'Only one course may be allocated to this program/year/section in an academic term.',
      );
      expect(result.rows[1].errors.course).toContain(
        'Only one course may be allocated to this program/year/section in an academic term.',
      );
    });
  });
});
