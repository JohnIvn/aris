import { BadRequestException, Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';
import { CreateProfessorDto, UpdateProfessorDto } from './dto/professor.dto';
import { OAuthService } from '../auth/oauth.service';
import { LoggerService } from '../logger/logger.service';
import {
  findDuplicateEmailAcrossRoles,
  findDuplicateUsernameAcrossRoles,
} from '../lib/utils/helpers';

type ProfessorImportRecord = Record<string, unknown>;

type NormalizedProfessorImportRow = {
  employee_id: string;
  username: string;
  firstname: string;
  middlename: string | null;
  lastname: string;
  email: string;
  password: string;
  position: string | null;
  department: string | null;
  phone: string | null;
  address: string | null;
};

type ProfessorImportValidationRow = {
  index: number;
  row_number: number;
  action: 'new' | 'error';
  errors: Record<string, string[]>;
  warnings: string[];
  normalized: NormalizedProfessorImportRow;
};

type ProfessorImportValidation = {
  rows: ProfessorImportValidationRow[];
  validCount: number;
  invalidCount: number;
};

function professorImportText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
}

function professorImportNameKey(
  row: Pick<
    NormalizedProfessorImportRow,
    'firstname' | 'middlename' | 'lastname'
  >,
): string {
  return [row.firstname, row.middlename, row.lastname]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isProfessorImportPasswordValid(value: string): boolean {
  return (
    value.length >= 8 &&
    value.length <= 15 &&
    /[A-Z]/.test(value) &&
    /\d/.test(value) &&
    /[^A-Za-z0-9]/.test(value)
  );
}

function publicProfessorImportValidation(
  validation: ProfessorImportValidation,
) {
  return {
    ...validation,
    rows: validation.rows.map((row) => ({
      index: row.index,
      row_number: row.row_number,
      action: row.action,
      errors: row.errors,
      warnings: row.warnings,
    })),
  };
}

@Injectable()
export class ProfessorsService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly oauthService: OAuthService,
    private readonly loggerService: LoggerService,
  ) {}

  async fetchProfessors() {
    try {
      const result = await this.databaseService.getClient().query(`
        SELECT up.id, up.employee_id, up.username, up.firstname, up.middlename, up.lastname, up.email,
               up.avatar_url, up.birthday, up.age, up.gender, up.position, up.department, up.provider,
               up.is_banned, up.phone, up.address, up.created_at, up.updated_at,
               COALESCE(pa_counts.courses, 0)::int AS courses
          FROM user_professors up
          LEFT JOIN (
            SELECT professor_id, COUNT(DISTINCT course_id)::int AS courses
              FROM professor_allocations
             GROUP BY professor_id
          ) pa_counts ON pa_counts.professor_id = up.id
         ORDER BY up.lastname ASC, up.firstname ASC, up.id ASC
      `);
      return SuccessHandler(
        'Successfully Fetched Professors',
        200,
        result.rows,
      );
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async createProfessor(data: CreateProfessorDto) {
    try {
      let email = data.email.trim().toLowerCase();
      let firstname = data.firstname.trim();
      let lastname = data.lastname.trim();
      let avatarUrl: string | null = null;
      let passwordHash: string | null = null;
      if (data.provider === 'google') {
        if (!data.oauth_id_token)
          throw new Error('A verified Google account is required.');
        const profile = await this.oauthService.verifyGoogleToken(
          data.oauth_id_token,
        );
        if (!profile)
          throw new Error('The Google account could not be verified.');
        email = profile.email.trim().toLowerCase();
        firstname = profile.firstname;
        lastname = profile.lastname;
        avatarUrl = profile.avatar_url;
      } else {
        if (!data.password)
          throw new Error('Password is required for a local account.');
        passwordHash = await argon2.hash(data.password);
      }

      const username = data.username.trim();

      const existingEmail = await findDuplicateEmailAcrossRoles(
        this.databaseService.getClient(),
        email,
      );
      if (existingEmail) {
        return ErrorHandler('Email already in use', 409);
      }

      const existingUsername = await findDuplicateUsernameAcrossRoles(
        this.databaseService.getClient(),
        username,
      );
      if (existingUsername) {
        return ErrorHandler('Username already in use', 409);
      }

      const result = await this.databaseService.getClient().query(
        `INSERT INTO user_professors
          (employee_id, username, firstname, middlename, lastname, email, password_hash,
           avatar_url, position, department, provider, is_banned)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, employee_id, username, firstname, middlename, lastname, email,
                   avatar_url, birthday, age, gender, position, department, provider,
                   is_banned, created_at, updated_at`,
        [
          data.employee_id.trim(),
          username,
          firstname,
          data.middlename?.trim() || null,
          lastname,
          email,
          passwordHash,
          avatarUrl,
          data.position?.trim() || null,
          data.department?.trim() || null,
          data.provider ?? 'local',
          data.active === false,
        ],
      );
      void this.loggerService.logSystemEvent({
        actor_label: 'Administrator',
        kind: 'security',
        event: 'Added Professor',
        detail: `Created professor ${firstname} ${lastname} (${email})${data.department ? ` · ${data.department}` : ''}`,
      });
      return SuccessHandler(
        'Successfully Created Professor',
        201,
        result.rows[0],
      );
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 400, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async validateImport(inputs: unknown[]) {
    this.assertProfessorImportRows(inputs);
    const client = await this.databaseService.getClient().connect();
    try {
      return publicProfessorImportValidation(
        await this.validateProfessorImportRows(client, inputs),
      );
    } finally {
      client.release();
    }
  }

  async importProfessors(inputs: unknown[], importOnlyValid: boolean) {
    this.assertProfessorImportRows(inputs);
    const pool = this.databaseService.getClient();
    const preflightClient = await pool.connect();
    let preflight: ProfessorImportValidation;
    try {
      preflight = await this.validateProfessorImportRows(
        preflightClient,
        inputs,
      );
    } finally {
      preflightClient.release();
    }

    if (preflight.invalidCount > 0 && !importOnlyValid) {
      throw new BadRequestException({
        message: 'No professors were added. Review the validation errors.',
        validation: publicProfessorImportValidation(preflight),
      });
    }
    if (preflight.validCount === 0) {
      throw new BadRequestException({
        message: 'There are no valid professor rows to import.',
        validation: publicProfessorImportValidation(preflight),
      });
    }

    const passwordHashes = new Map<number, string>();
    for (const row of preflight.rows) {
      if (
        row.action !== 'error' &&
        isProfessorImportPasswordValid(row.normalized.password)
      ) {
        passwordHashes.set(
          row.index,
          await argon2.hash(row.normalized.password),
        );
      }
    }

    const client = await pool.connect();
    let inserted = 0;
    let validation = preflight;
    try {
      await client.query('BEGIN');
      validation = await this.validateProfessorImportRows(client, inputs);
      if (validation.invalidCount > 0 && !importOnlyValid) {
        throw new BadRequestException({
          message: 'No professors were added. Review the validation errors.',
          validation: publicProfessorImportValidation(validation),
        });
      }
      if (validation.validCount === 0) {
        throw new BadRequestException({
          message: 'There are no valid professor rows to import.',
          validation: publicProfessorImportValidation(validation),
        });
      }

      for (const row of validation.rows) {
        if (row.action === 'error') continue;
        const passwordHash = passwordHashes.get(row.index);
        if (!passwordHash) {
          throw new BadRequestException(
            `Spreadsheet row ${row.row_number} has no valid password.`,
          );
        }
        const professor = row.normalized;
        await client.query(
          `INSERT INTO user_professors
            (employee_id, username, firstname, middlename, lastname, email,
             password_hash, position, department, provider, is_banned, phone, address)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'local', FALSE, $10, $11)`,
          [
            professor.employee_id,
            professor.username,
            professor.firstname,
            professor.middlename,
            professor.lastname,
            professor.email,
            passwordHash,
            professor.position,
            professor.department,
            professor.phone,
            professor.address,
          ],
        );
        inserted += 1;
      }
      await client.query('COMMIT');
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
          'A professor ID, username, or email was added by another request. Validate the file again.',
        );
      }
      throw error;
    } finally {
      client.release();
    }

    void this.loggerService.logSystemEvent({
      actor_label: 'Administrator',
      kind: 'security',
      event: 'Imported Professors',
      detail: `Added ${inserted} professor account(s) from an Excel import.`,
    });

    return {
      inserted,
      skipped: validation.invalidCount,
      validation: publicProfessorImportValidation(validation),
    };
  }

  private assertProfessorImportRows(inputs: unknown[]): void {
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > 100) {
      throw new BadRequestException('Submit between 1 and 100 professor rows.');
    }
  }

  private async validateProfessorImportRows(
    client: PoolClient,
    inputs: unknown[],
  ): Promise<ProfessorImportValidation> {
    const results: ProfessorImportValidationRow[] = inputs.map(
      (input, index) => {
        const source =
          typeof input === 'object' && input !== null
            ? (input as ProfessorImportRecord)
            : {};
        const read = (field: string) => professorImportText(source[field]);
        const password =
          typeof source.password === 'string' ? source.password : '';
        const errors: Record<string, string[]> = {};
        const warnings: string[] = [];
        const addError = (field: string, message: string) => {
          errors[field] = [...(errors[field] ?? []), message];
        };
        const employeeId = read('employee_id');
        const username = read('username');
        const firstname = read('firstname');
        const middlename = read('middlename');
        const lastname = read('lastname');
        const email = read('email').toLowerCase();
        const department = read('department') || null;
        const position = read('position') || null;
        const rawPhone = read('phone');
        const phone = rawPhone ? rawPhone.replace(/\D/g, '') : null;
        const address = read('address') || null;
        const rowNumberValue = Number(source.rowNumber);
        const rowNumber =
          Number.isInteger(rowNumberValue) && rowNumberValue >= 2
            ? rowNumberValue
            : index + 2;
        const normalized: NormalizedProfessorImportRow = {
          employee_id: employeeId,
          username,
          firstname,
          middlename: middlename || null,
          lastname,
          email,
          password,
          position,
          department,
          phone,
          address,
        };

        if (!employeeId) addError('employee_id', 'Employee ID is required.');
        if (employeeId.length > 50)
          addError('employee_id', 'Employee ID cannot exceed 50 characters.');
        if (!username) addError('username', 'Username is required.');
        else if (username.length < 3 || username.length > 50)
          addError('username', 'Username must be 3-50 characters.');
        if (!firstname) addError('firstname', 'First name is required.');
        if (!lastname) addError('lastname', 'Last name is required.');
        for (const [field, value] of [
          ['firstname', firstname],
          ['middlename', middlename],
          ['lastname', lastname],
        ]) {
          if (value.length > 60)
            addError(field, 'Names cannot exceed 60 characters.');
          else if (value && !/^[\p{L}\s.'-]+$/u.test(value))
            addError(
              field,
              'Use letters, spaces, apostrophes, hyphens, or periods only.',
            );
        }
        if (!email || !/^\S+@\S+\.\S+$/.test(email))
          addError('email', 'Enter a valid email address.');
        if (!isProfessorImportPasswordValid(password))
          addError(
            'password',
            'Password must be 8-15 characters with a capital letter, a number, and a symbol.',
          );
        if (department && department.length > 150)
          addError('department', 'Department cannot exceed 150 characters.');
        if (position && position.length > 100)
          addError('position', 'Position cannot exceed 100 characters.');
        if (rawPhone && (!phone || phone.length < 10 || phone.length > 11))
          addError('phone', 'Phone number must contain 10-11 digits.');
        if (!department) warnings.push('Department is blank.');
        if (!position) warnings.push('Position is blank.');

        return {
          index: index + 1,
          row_number: rowNumber,
          action: 'new',
          errors,
          warnings,
          normalized,
        };
      },
    );

    const employeeIds = results
      .map((row) => row.normalized.employee_id.toLowerCase())
      .filter(Boolean);
    const emails = results.map((row) => row.normalized.email).filter(Boolean);
    const usernames = results
      .map((row) => row.normalized.username.toLowerCase())
      .filter(Boolean);
    const names = results
      .map((row) => professorImportNameKey(row.normalized))
      .filter(Boolean);
    const [existingUsers, existingEmployeeIds, existingNames] =
      await Promise.all([
        client.query<{ email: string; username: string }>(
          `SELECT email, username
             FROM (
               SELECT LOWER(email) AS email, LOWER(username) AS username FROM user_admins
               UNION ALL
               SELECT LOWER(email) AS email, LOWER(username) AS username FROM user_professors
               UNION ALL
               SELECT LOWER(email) AS email, LOWER(username) AS username FROM user_staffs
             ) existing_users
            WHERE email = ANY($1::text[]) OR username = ANY($2::text[])`,
          [emails, usernames],
        ),
        client.query<{ employee_id: string }>(
          `SELECT LOWER(employee_id) AS employee_id
             FROM user_professors
            WHERE LOWER(employee_id) = ANY($1::text[])`,
          [employeeIds],
        ),
        client.query<{ full_name: string }>(
          `SELECT LOWER(CONCAT_WS(
                    ' ',
                    BTRIM(firstname),
                    NULLIF(BTRIM(middlename), ''),
                    BTRIM(lastname)
                  )) AS full_name
             FROM user_professors
            WHERE LOWER(CONCAT_WS(
                    ' ',
                    BTRIM(firstname),
                    NULLIF(BTRIM(middlename), ''),
                    BTRIM(lastname)
                  )) = ANY($1::text[])`,
          [names],
        ),
      ]);
    const takenEmails = new Set(existingUsers.rows.map((row) => row.email));
    const takenUsernames = new Set(
      existingUsers.rows.map((row) => row.username),
    );
    const takenEmployeeIds = new Set(
      existingEmployeeIds.rows.map((row) => row.employee_id),
    );
    const takenNames = new Set(existingNames.rows.map((row) => row.full_name));

    const addDuplicates = (
      field: 'employee_id' | 'email' | 'username',
      valueFor: (row: ProfessorImportValidationRow) => string,
    ) => {
      const groups = new Map<string, number[]>();
      for (const row of results) {
        const value = valueFor(row).toLowerCase();
        if (value) groups.set(value, [...(groups.get(value) ?? []), row.index]);
      }
      for (const [value, rowIndexes] of groups) {
        const alreadyTaken =
          field === 'employee_id'
            ? takenEmployeeIds.has(value)
            : field === 'email'
              ? takenEmails.has(value)
              : takenUsernames.has(value);
        if (alreadyTaken) {
          for (const rowIndex of rowIndexes) {
            const row = results[rowIndex - 1];
            row.errors[field] = [
              ...(row.errors[field] ?? []),
              `${field === 'employee_id' ? 'Employee ID' : field === 'email' ? 'Email' : 'Username'} is already in use.`,
            ];
          }
        }
        if (rowIndexes.length > 1) {
          for (const rowIndex of rowIndexes) {
            const row = results[rowIndex - 1];
            row.errors[field] = [
              ...(row.errors[field] ?? []),
              `Duplicate value in spreadsheet rows ${rowIndexes
                .map((index) => results[index - 1].row_number)
                .join(', ')}.`,
            ];
          }
        }
      }
    };
    addDuplicates('employee_id', (row) => row.normalized.employee_id);
    addDuplicates('email', (row) => row.normalized.email);
    addDuplicates('username', (row) => row.normalized.username);

    const nameGroups = new Map<string, number[]>();
    for (const row of results) {
      const key = professorImportNameKey(row.normalized);
      if (key) nameGroups.set(key, [...(nameGroups.get(key) ?? []), row.index]);
    }
    for (const row of results) {
      const key = professorImportNameKey(row.normalized);
      if (!key) continue;
      const duplicateRows = nameGroups.get(key) ?? [];
      if (takenNames.has(key) || duplicateRows.length > 1) {
        row.warnings.push(
          'A professor with the same name already exists or appears elsewhere in this file.',
        );
      }
    }

    for (const row of results) {
      row.action = Object.keys(row.errors).length ? 'error' : 'new';
    }
    const invalidCount = results.filter(
      (row) => Object.keys(row.errors).length > 0,
    ).length;
    return {
      rows: results,
      validCount: results.length - invalidCount,
      invalidCount,
    };
  }

  async updateProfessor(id: string, data: UpdateProfessorDto) {
    try {
      const existing = await this.databaseService
        .getClient()
        .query(`SELECT * FROM user_professors WHERE id = $1`, [id]);
      if (existing.rowCount === 0)
        return ErrorHandler('Professor not found', 404);
      const current = existing.rows[0];

      const employeeId =
        data.employee_id !== undefined
          ? data.employee_id.trim()
          : current.employee_id;
      const firstname =
        data.firstname !== undefined
          ? data.firstname.trim()
          : current.firstname;
      const middlename =
        data.middlename !== undefined
          ? data.middlename?.trim() || null
          : current.middlename;
      const lastname =
        data.lastname !== undefined ? data.lastname.trim() : current.lastname;
      const email =
        data.email !== undefined
          ? data.email.trim().toLowerCase()
          : current.email;
      const username =
        data.username !== undefined ? data.username.trim() : current.username;
      const position =
        data.position !== undefined
          ? data.position?.trim() || null
          : current.position;
      const department =
        data.department !== undefined
          ? data.department?.trim() || null
          : current.department;
      const isBanned =
        data.active !== undefined ? !data.active : current.is_banned;
      const phone =
        data.phone !== undefined
          ? data.phone?.trim() || null
          : current.phone || null;
      const address =
        data.address !== undefined
          ? data.address?.trim() || null
          : current.address || null;

      if (data.email !== undefined) {
        const existingEmail = await findDuplicateEmailAcrossRoles(
          this.databaseService.getClient(),
          email,
          id,
        );
        if (existingEmail) {
          return ErrorHandler('Email already in use', 409);
        }
      }

      if (data.username !== undefined) {
        const existingUsername = await findDuplicateUsernameAcrossRoles(
          this.databaseService.getClient(),
          username,
          id,
        );
        if (existingUsername) {
          return ErrorHandler('Username already in use', 409);
        }
      }

      let passwordHash = current.password_hash;
      if (data.password && data.password.trim()) {
        passwordHash = await argon2.hash(data.password.trim());
      }

      const result = await this.databaseService.getClient().query(
        `UPDATE user_professors
            SET employee_id = $1,
                firstname = $2,
                middlename = $3,
                lastname = $4,
                email = $5,
                position = $6,
                department = $7,
                is_banned = $8,
                phone = $9,
                address = $10,
                password_hash = $11,
                username = $12,
                updated_at = NOW()
          WHERE id = $13
          RETURNING id, employee_id, username, firstname, middlename, lastname, email,
                    avatar_url, birthday, age, gender, position, department, provider,
                    is_banned, phone, address, created_at, updated_at`,
        [
          employeeId,
          firstname,
          middlename,
          lastname,
          email,
          position,
          department,
          isBanned,
          phone,
          address,
          passwordHash,
          username,
          id,
        ],
      );

      void this.loggerService.logSystemEvent({
        actor_label: 'Administrator',
        kind: 'security',
        event: 'Modified Professor',
        detail: `Updated details${data.password ? ' and password' : ''} for ${firstname} ${lastname} (${email})`,
      });
      return SuccessHandler(
        'Successfully Updated Professor',
        200,
        result.rows[0],
      );
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 400, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async updateStatus(id: string, active: boolean) {
    try {
      const result = await this.databaseService.getClient().query(
        `UPDATE user_professors
            SET is_banned = $1, updated_at = NOW()
          WHERE id = $2
          RETURNING id, email, is_banned, updated_at`,
        [!active, id],
      );
      if (!result.rowCount) return ErrorHandler('Professor not found', 404);
      void this.loggerService.logSystemEvent({
        actor_label: 'Administrator',
        kind: active ? 'security' : 'alert',
        event: active ? 'Activated Professor' : 'Deactivated Professor',
        detail: `${active ? 'Restored access for' : 'Deactivated/banned access for'} professor ID ${id}`,
      });
      return SuccessHandler(
        'Successfully Updated Professor Status',
        200,
        result.rows[0],
      );
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async deleteProfessor(id: string) {
    try {
      const result = await this.databaseService
        .getClient()
        .query(`DELETE FROM user_professors WHERE id = $1 RETURNING id`, [id]);
      if (!result.rowCount) return ErrorHandler('Professor not found', 404);
      void this.loggerService.logSystemEvent({
        actor_label: 'Administrator',
        kind: 'alert',
        event: 'Deleted Professor',
        detail: `Permanently deleted professor record (${id})`,
      });
      return SuccessHandler(
        'Successfully Deleted Professor',
        200,
        result.rows[0],
      );
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }
}
