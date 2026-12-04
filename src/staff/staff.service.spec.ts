import { DatabaseService } from '../database/database.service';
import { LoggerService } from '../logger/logger.service';
import { StaffService } from './staff.service';

const validStaff = (overrides: Record<string, unknown> = {}) => ({
  rowNumber: 2,
  employee_id: 'CHK-0001',
  username: 'james.reyes',
  firstname: 'James',
  middlename: '',
  lastname: 'Reyes',
  email: 'james@example.test',
  password: 'Strong1!',
  position: 'Checker',
  department: 'Attendance',
  ...overrides,
});

function createService(
  options: {
    roles?: { name: string; code: string | null }[];
    existingUsers?: { email: string; username: string }[];
    existingEmployeeIds?: { employee_id: string }[];
    existingNames?: { full_name: string }[];
  } = {},
) {
  const inserts: unknown[][] = [];
  const createClient = () => ({
    query: jest.fn((sql: string, values?: unknown[]) => {
      if (sql.includes('FROM staff_roles')) {
        return {
          rows: options.roles ?? [{ name: 'Checker', code: 'CHK' }],
        };
      }
      if (sql.includes('FROM user_admins')) {
        return { rows: options.existingUsers ?? [] };
      }
      if (sql.includes('LOWER(employee_id)')) {
        return { rows: options.existingEmployeeIds ?? [] };
      }
      if (sql.includes('CONCAT_WS')) {
        return { rows: options.existingNames ?? [] };
      }
      if (sql.includes('INSERT INTO user_staffs')) {
        inserts.push(values ?? []);
        return { rows: [{ id: 'staff-id' }], rowCount: 1 };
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
    service: new StaffService(database, {} as never, logger),
    inserts,
  };
}

describe('StaffService Excel import', () => {
  it('blocks duplicate IDs and reports incomplete optional department as a warning', async () => {
    const { service } = createService({
      existingUsers: [
        { email: 'james@example.test', username: 'other.username' },
      ],
      existingEmployeeIds: [{ employee_id: 'chk-0001' }],
    });

    const validation = await service.validateImport([
      validStaff({ department: '' }),
    ]);

    expect(validation.validCount).toBe(0);
    expect(validation.invalidCount).toBe(1);
    expect(validation.rows[0].errors.employee_id).toBeDefined();
    expect(validation.rows[0].errors.email).toBeDefined();
    expect(validation.rows[0].warnings).toContain('Department is blank.');
    expect(JSON.stringify(validation)).not.toContain('Strong1!');
  });

  it('requires an employee ID prefix matching the selected active role', async () => {
    const { service } = createService();

    const validation = await service.validateImport([
      validStaff({ employee_id: 'SEC-0001' }),
    ]);

    expect(validation.invalidCount).toBe(1);
    expect(validation.rows[0].errors.employee_id?.[0]).toContain('CHK- prefix');
  });

  it('hashes row passwords and inserts canonical active staff roles', async () => {
    const { service, inserts } = createService();

    const result = await service.importStaff([validStaff()], false);

    expect(result.inserted).toBe(1);
    expect(result.skipped).toBe(0);
    expect(inserts).toHaveLength(1);
    expect(inserts[0][6]).not.toBe('Strong1!');
    expect(String(inserts[0][6])).toMatch(/^\$argon2/);
    expect(inserts[0][7]).toBe('Checker');
    expect(JSON.stringify(result)).not.toContain('Strong1!');
  });
});
