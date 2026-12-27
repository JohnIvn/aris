import { permissionsFor, staffPermissions } from './staff-permissions';
import type { UserSession } from '../lib/data/interfaces';
import { BadRequestException, Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';
import { CreateStaffDto, UpdateStaffDto } from './staff.dto';
import { OAuthService } from '../auth/oauth.service';
import { LoggerService } from '../logger/logger.service';
import {
  findDuplicateEmailAcrossRoles,
  findDuplicateUsernameAcrossRoles,
} from '../lib/utils/helpers';

type StaffImportRecord = Record<string, unknown>;

type NormalizedStaffImportRow = {
  employee_id: string;
  username: string;
  firstname: string;
  middlename: string | null;
  lastname: string;
  email: string;
  password: string;
  position: string;
  department: string | null;
};

type StaffImportValidationRow = {
  index: number;
  row_number: number;
  action: 'new' | 'error';
  errors: Record<string, string[]>;
  warnings: string[];
  normalized: NormalizedStaffImportRow;
};

type StaffImportValidation = {
  rows: StaffImportValidationRow[];
  validCount: number;
  invalidCount: number;
};

type ImportableStaffRole = {
  name: string;
  code: string | null;
};

const EXCLUDED_STAFF_ROLE_NAMES = new Set([
  'admin',
  'administrator',
  'prof',
  'professor',
]);

function staffImportText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
}

function staffImportNameKey(
  row: Pick<NormalizedStaffImportRow, 'firstname' | 'middlename' | 'lastname'>,
): string {
  return [row.firstname, row.middlename, row.lastname]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function staffImportRolePrefix(role: ImportableStaffRole): string {
  const code = (role.code ?? '').trim().toUpperCase();
  if (code) return code;
  return (
    role.name
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
      .slice(0, 3) || 'STF'
  );
}

function isStaffImportPasswordValid(value: string): boolean {
  return (
    value.length >= 8 &&
    value.length <= 15 &&
    /[A-Z]/.test(value) &&
    /\d/.test(value) &&
    /[^A-Za-z0-9]/.test(value)
  );
}

function publicStaffImportValidation(validation: StaffImportValidation) {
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
export class StaffService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly oauthService: OAuthService,
    private readonly loggerService: LoggerService,
  ) {}

  async list() {
    try {
      const result = await this.databaseService.getClient().query(`
        SELECT id, employee_id, username, firstname, middlename, lastname, email,
               avatar_url, birthday, age, gender, position, department, provider,
               is_banned, phone, address, created_at, updated_at
          FROM user_staffs
         ORDER BY lastname ASC, firstname ASC, id ASC
      `);
      return SuccessHandler('Successfully Fetched Staff', 200, result.rows);
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  getPermissions(user: UserSession) {
    return permissionsFor(this.databaseService, user);
  }

  async saveRole(body: { name?: string; permissions: string[] }, id?: string) {
    const allowed: readonly string[] = staffPermissions;
    if (
      !Array.isArray(body?.permissions) ||
      body.permissions.some((p) => !allowed.includes(p))
    ) {
      throw new BadRequestException('Select valid role permissions.');
    }
    const permissions = [...new Set(body.permissions)];
    const db = this.databaseService.getClient();
    if (id) {
      const result = await db.query(
        'UPDATE staff_roles SET permissions = $2, updated_at = NOW() WHERE id = $1 RETURNING id',
        [id, permissions],
      );
      if (!result.rowCount) return ErrorHandler('Role not found.', 404);
    } else {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (
        !name ||
        ['admin', 'administrator', 'prof', 'professor'].includes(
          name.toLowerCase(),
        )
      ) {
        throw new BadRequestException('Enter a valid staff role name.');
      }
      const result = await db.query(
        `INSERT INTO staff_roles (name, permissions)
         SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM staff_roles WHERE lower(name) = lower($1))
         ON CONFLICT DO NOTHING RETURNING id`,
        [name, permissions],
      );
      if (!result.rowCount)
        return ErrorHandler('This role already exists.', 409);
    }
    return SuccessHandler('Role saved.', 200, {});
  }

  async listRoles() {
    try {
      const result = await this.databaseService.getClient().query(`
        SELECT id, name, code, description, permissions, is_active, created_at, updated_at
          FROM staff_roles
         WHERE is_active = TRUE
         ORDER BY id ASC
      `);
      return SuccessHandler(
        'Successfully Fetched Staff Roles',
        200,
        result.rows,
      );
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async create(data: CreateStaffDto) {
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
        `INSERT INTO user_staffs
          (employee_id, username, firstname, middlename, lastname, email, password_hash,
           avatar_url, position, department, provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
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
        ],
      );
      void this.loggerService.logSystemEvent({
        actor_label: 'Administrator',
        kind: 'security',
        event: 'Added Staff Member',
        detail: `Created staff member ${firstname} ${lastname} (${email})${data.position ? ` · ${data.position}` : ''}`,
      });
      return SuccessHandler('Successfully Created Staff', 201, result.rows[0]);
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 400, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async validateImport(inputs: unknown[]) {
    this.assertStaffImportRows(inputs);
    const client = await this.databaseService.getClient().connect();
    try {
      return publicStaffImportValidation(
        await this.validateStaffImportRows(client, inputs),
      );
    } finally {
      client.release();
    }
  }

  async importStaff(inputs: unknown[], importOnlyValid: boolean) {
    this.assertStaffImportRows(inputs);
    const pool = this.databaseService.getClient();
    const preflightClient = await pool.connect();
    let preflight: StaffImportValidation;
    try {
      preflight = await this.validateStaffImportRows(preflightClient, inputs);
    } finally {
      preflightClient.release();
    }

    if (preflight.invalidCount > 0 && !importOnlyValid) {
      throw new BadRequestException({
        message: 'No staff members were added. Review the validation errors.',
        validation: publicStaffImportValidation(preflight),
      });
    }
    if (preflight.validCount === 0) {
      throw new BadRequestException({
        message: 'There are no valid staff rows to import.',
        validation: publicStaffImportValidation(preflight),
      });
    }

    const passwordHashes = new Map<number, string>();
    for (const row of preflight.rows) {
      if (
        row.action !== 'error' &&
        isStaffImportPasswordValid(row.normalized.password)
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
      validation = await this.validateStaffImportRows(client, inputs);
      if (validation.invalidCount > 0 && !importOnlyValid) {
        throw new BadRequestException({
          message: 'No staff members were added. Review the validation errors.',
          validation: publicStaffImportValidation(validation),
        });
      }
      if (validation.validCount === 0) {
        throw new BadRequestException({
          message: 'There are no valid staff rows to import.',
          validation: publicStaffImportValidation(validation),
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
        const staff = row.normalized;
        await client.query(
          `INSERT INTO user_staffs
            (employee_id, username, firstname, middlename, lastname, email,
             password_hash, position, department, provider, is_banned)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'local', FALSE)`,
          [
            staff.employee_id,
            staff.username,
            staff.firstname,
            staff.middlename,
            staff.lastname,
            staff.email,
            passwordHash,
            staff.position,
            staff.department,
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
          'A staff ID, username, or email was added by another request. Validate the file again.',
        );
      }
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '23503'
      ) {
        throw new BadRequestException(
          'A staff role changed during import. Validate the file again.',
        );
      }
      throw error;
    } finally {
      client.release();
    }

    void this.loggerService.logSystemEvent({
      actor_label: 'Administrator',
      kind: 'security',
      event: 'Imported Staff',
      detail: `Added ${inserted} staff account(s) from an Excel import.`,
    });

    return {
      inserted,
      skipped: validation.invalidCount,
      validation: publicStaffImportValidation(validation),
    };
  }

  private assertStaffImportRows(inputs: unknown[]): void {
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > 100) {
      throw new BadRequestException('Submit between 1 and 100 staff rows.');
    }
  }

  private async validateStaffImportRows(
    client: PoolClient,
    inputs: unknown[],
  ): Promise<StaffImportValidation> {
    const results: StaffImportValidationRow[] = inputs.map((input, index) => {
      const source =
        typeof input === 'object' && input !== null
          ? (input as StaffImportRecord)
          : {};
      const read = (field: string) => staffImportText(source[field]);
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
      const position = read('position');
      const department = read('department') || null;
      const rowNumberValue = Number(source.rowNumber);
      const rowNumber =
        Number.isInteger(rowNumberValue) && rowNumberValue >= 2
          ? rowNumberValue
          : index + 2;
      const normalized: NormalizedStaffImportRow = {
        employee_id: employeeId,
        username,
        firstname,
        middlename: middlename || null,
        lastname,
        email,
        password,
        position,
        department,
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
      if (!isStaffImportPasswordValid(password))
        addError(
          'password',
          'Password must be 8-15 characters with a capital letter, a number, and a symbol.',
        );
      if (department && department.length > 150)
        addError('department', 'Department cannot exceed 150 characters.');
      if (!department) warnings.push('Department is blank.');

      return {
        index: index + 1,
        row_number: rowNumber,
        action: 'new',
        errors,
        warnings,
        normalized,
      };
    });

    const [activeRoleRows, existingUsers, existingEmployeeIds, existingNames] =
      await Promise.all([
        client.query<{ name: string; code: string | null }>(
          `SELECT name, code
             FROM staff_roles
            WHERE is_active = TRUE
            ORDER BY id ASC`,
        ),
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
          [
            results.map((row) => row.normalized.email).filter(Boolean),
            results
              .map((row) => row.normalized.username.toLowerCase())
              .filter(Boolean),
          ],
        ),
        client.query<{ employee_id: string }>(
          `SELECT LOWER(employee_id) AS employee_id
             FROM user_staffs
            WHERE LOWER(employee_id) = ANY($1::text[])`,
          [
            results
              .map((row) => row.normalized.employee_id.toLowerCase())
              .filter(Boolean),
          ],
        ),
        client.query<{ full_name: string }>(
          `SELECT LOWER(CONCAT_WS(
                    ' ',
                    BTRIM(firstname),
                    NULLIF(BTRIM(middlename), ''),
                    BTRIM(lastname)
                  )) AS full_name
             FROM user_staffs
            WHERE LOWER(CONCAT_WS(
                    ' ',
                    BTRIM(firstname),
                    NULLIF(BTRIM(middlename), ''),
                    BTRIM(lastname)
                  )) = ANY($1::text[])`,
          [
            results
              .map((row) => staffImportNameKey(row.normalized))
              .filter(Boolean),
          ],
        ),
      ]);

    const activeRoles: ImportableStaffRole[] = activeRoleRows.rows.filter(
      (role) =>
        !EXCLUDED_STAFF_ROLE_NAMES.has(role.name.trim().toLowerCase()) &&
        !EXCLUDED_STAFF_ROLE_NAMES.has((role.code ?? '').trim().toLowerCase()),
    );
    const roleLookup = new Map(
      activeRoles.map((role) => [role.name.trim().toLowerCase(), role]),
    );
    for (const row of results) {
      const selectedRole = roleLookup.get(
        row.normalized.position.toLowerCase(),
      );
      if (!row.normalized.position) {
        row.errors.position = ['Staff role is required.'];
        continue;
      }
      if (!selectedRole) {
        row.errors.position = ['Select an active staff role.'];
        continue;
      }
      row.normalized.position = selectedRole.name;
      const expectedPrefix = `${staffImportRolePrefix(selectedRole)}-`;
      const employeeSuffix = row.normalized.employee_id.slice(
        expectedPrefix.length,
      );
      if (
        !row.normalized.employee_id
          .toLowerCase()
          .startsWith(expectedPrefix.toLowerCase()) ||
        !/^\d+$/.test(employeeSuffix)
      ) {
        row.errors.employee_id = [
          ...(row.errors.employee_id ?? []),
          `Use the ${expectedPrefix} prefix followed by digits for this role.`,
        ];
      }
    }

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
      valueFor: (row: StaffImportValidationRow) => string,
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
      const key = staffImportNameKey(row.normalized);
      if (key) nameGroups.set(key, [...(nameGroups.get(key) ?? []), row.index]);
    }
    for (const row of results) {
      const key = staffImportNameKey(row.normalized);
      if (!key) continue;
      const duplicateRows = nameGroups.get(key) ?? [];
      if (takenNames.has(key) || duplicateRows.length > 1) {
        row.warnings.push(
          'A staff member with the same name already exists or appears elsewhere in this file.',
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

  async updateStaff(id: string, data: UpdateStaffDto) {
    try {
      const existing = await this.databaseService
        .getClient()
        .query(`SELECT * FROM user_staffs WHERE id = $1`, [id]);
      if (existing.rowCount === 0)
        return ErrorHandler('Staff member not found', 404);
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
        `UPDATE user_staffs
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
        event: 'Modified Staff Member',
        detail: `Updated details${data.password ? ' and password' : ''} for ${firstname} ${lastname} (${email})`,
      });
      return SuccessHandler(
        'Successfully Updated Staff Member',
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
        `UPDATE user_staffs
            SET is_banned = $1, updated_at = NOW()
          WHERE id = $2
          RETURNING id, email, is_banned, updated_at`,
        [!active, id],
      );
      if (!result.rowCount) return ErrorHandler('Staff member not found', 404);
      void this.loggerService.logSystemEvent({
        actor_label: 'Administrator',
        kind: active ? 'security' : 'alert',
        event: active ? 'Activated Staff' : 'Deactivated Staff',
        detail: `${active ? 'Restored access for' : 'Deactivated/banned access for'} staff ID ${id}`,
      });
      return SuccessHandler(
        'Successfully Updated Staff Status',
        200,
        result.rows[0],
      );
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async deleteStaff(id: string) {
    try {
      const result = await this.databaseService
        .getClient()
        .query(`DELETE FROM user_staffs WHERE id = $1 RETURNING id`, [id]);
      if (!result.rowCount) return ErrorHandler('Staff member not found', 404);
      void this.loggerService.logSystemEvent({
        actor_label: 'Administrator',
        kind: 'alert',
        event: 'Deleted Staff Member',
        detail: `Permanently deleted staff record (${id})`,
      });
      return SuccessHandler(
        'Successfully Deleted Staff Member',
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
