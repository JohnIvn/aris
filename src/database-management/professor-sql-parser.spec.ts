import { BadRequestException } from '@nestjs/common';
import { parseProfessorSqlInserts } from './professor-sql-parser';

describe('parseProfessorSqlInserts', () => {
  it('parses a single INSERT INTO user_professors statement', () => {
    const sql = `
      -- Sample professor import
      INSERT INTO user_professors (
        employee_id, username, firstname, middlename, lastname, email, password, department, position
      ) VALUES (
        'PROF-2026-001', 'jdelacruz', 'Juan', 'Santos', 'Dela Cruz', 'juan.delacruz@university.edu', 'Prof@2026!', 'Computer Science', 'Associate Professor'
      );
    `;

    const rows = parseProfessorSqlInserts(sql);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      rowNumber: 2,
      employee_id: 'PROF-2026-001',
      username: 'jdelacruz',
      firstname: 'Juan',
      middlename: 'Santos',
      lastname: 'Dela Cruz',
      email: 'juan.delacruz@university.edu',
      password: 'Prof@2026!',
      department: 'Computer Science',
      position: 'Associate Professor',
      phone: '',
      address: '',
    });
  });

  it('parses multi-row VALUES, NULLs, and escaped quotes', () => {
    const sql = `
      INSERT INTO "public"."user_professors" (employee_id, username, firstname, middlename, lastname, email, password)
      VALUES
        ('EMP-1', 'prof.one', 'Ana', NULL, 'O''Connor', 'ana@uni.edu', 'Pass@1234'),
        ('EMP-2', 'prof.two', 'Ben', '', 'Cruz', 'ben@uni.edu', 'Pass@5678');
    `;

    const rows = parseProfessorSqlInserts(sql);
    expect(rows).toHaveLength(2);
    expect(rows[0].middlename).toBe('');
    expect(rows[0].lastname).toBe("O'Connor");
    expect(rows[1].username).toBe('prof.two');
  });

  it('rejects destructive or non-professor SQL statements', () => {
    expect(() =>
      parseProfessorSqlInserts('DROP TABLE user_professors;'),
    ).toThrow(BadRequestException);

    expect(() =>
      parseProfessorSqlInserts(
        "INSERT INTO user_admins (username) VALUES ('hacker');",
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      parseProfessorSqlInserts(
        "INSERT INTO user_professors (employee_id) VALUES ('1'); DELETE FROM user_professors;",
      ),
    ).toThrow(BadRequestException);
  });
});
