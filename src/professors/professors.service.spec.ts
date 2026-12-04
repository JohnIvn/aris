import { LoggerService } from '../logger/logger.service';
import { DatabaseService } from '../database/database.service';
import { ProfessorsService } from './professors.service';

const validProfessor = (overrides: Record<string, unknown> = {}) => ({
  rowNumber: 2,
  employee_id: 'PROF-001',
  username: 'ada.lovelace',
  firstname: 'Ada',
  middlename: '',
  lastname: 'Lovelace',
  email: 'ada@example.test',
  password: 'Strong1!',
  department: 'Mathematics',
  position: 'Professor',
  phone: '',
  address: '',
  ...overrides,
});

function createService(
  options: {
    existingUsers?: { email: string; username: string }[];
    existingEmployeeIds?: { employee_id: string }[];
    existingNames?: { full_name: string }[];
  } = {},
) {
  const inserts: unknown[][] = [];
  const createClient = () => ({
    query: jest.fn((sql: string, values?: unknown[]) => {
      if (sql.includes('FROM user_admins')) {
        return { rows: options.existingUsers ?? [] };
      }
      if (sql.includes('LOWER(employee_id)')) {
        return { rows: options.existingEmployeeIds ?? [] };
      }
      if (sql.includes('CONCAT_WS')) {
        return { rows: options.existingNames ?? [] };
      }
      if (sql.includes('INSERT INTO user_professors')) {
        inserts.push(values ?? []);
        return { rows: [{ id: 'professor-id' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }),
    release: jest.fn(),
  });
  const pool = {
    connect: jest.fn(() => Promise.resolve(createClient())),
  };
  const database = {
    getClient: () => pool,
  } as unknown as DatabaseService;
  const logger = {
    logSystemEvent: jest.fn(),
  } as unknown as LoggerService;
  return {
    service: new ProfessorsService(database, {} as never, logger),
    inserts,
  };
}

describe('ProfessorsService Excel import', () => {
  it('marks existing identifiers as high-severity errors and optional fields as warnings', async () => {
    const { service } = createService({
      existingUsers: [
        { email: 'ada@example.test', username: 'other.username' },
      ],
      existingEmployeeIds: [{ employee_id: 'prof-001' }],
    });

    const validation = await service.validateImport([
      validProfessor({ department: '', position: '' }),
    ]);

    expect(validation.validCount).toBe(0);
    expect(validation.invalidCount).toBe(1);
    expect(validation.rows[0].errors.employee_id).toBeDefined();
    expect(validation.rows[0].errors.email).toBeDefined();
    expect(validation.rows[0].warnings).toContain('Department is blank.');
    expect(validation.rows[0].warnings).toContain('Position is blank.');
    expect(JSON.stringify(validation)).not.toContain('Strong1!');
  });

  it('blocks repeated employee IDs, usernames, and emails within the file', async () => {
    const { service } = createService();
    const first = validProfessor();
    const second = validProfessor({ rowNumber: 3 });

    const validation = await service.validateImport([first, second]);

    expect(validation.invalidCount).toBe(2);
    expect(validation.rows[0].errors.employee_id?.[0]).toContain(
      'Duplicate value',
    );
    expect(validation.rows[1].errors.email?.[0]).toContain('Duplicate value');
    expect(validation.rows[0].warnings).toContain(
      'A professor with the same name already exists or appears elsewhere in this file.',
    );
  });

  it('hashes per-row passwords and returns only safe validation details', async () => {
    const { service, inserts } = createService();

    const result = await service.importProfessors([validProfessor()], false);

    expect(result.inserted).toBe(1);
    expect(result.skipped).toBe(0);
    expect(inserts).toHaveLength(1);
    expect(inserts[0][6]).not.toBe('Strong1!');
    expect(String(inserts[0][6])).toMatch(/^\$argon2/);
    expect(JSON.stringify(result)).not.toContain('Strong1!');
  });
});
