import { Pool } from 'pg';
import { UserData } from '../data/auth.interface';
import { UserSession } from '../data/interfaces';
import { USER_ROLES, USER_ROLE_TABLES, type UserRoles } from '../data/types';

export function isSessionCookie(value: unknown): value is UserSession {
  if (typeof value !== 'object' || value === null) return false;

  const v = value as Record<string, unknown>;

  return (
    typeof v.sub === 'string' &&
    typeof v.email === 'string' &&
    typeof v.role === 'string' &&
    (USER_ROLES as readonly string[]).includes(v.role)
  );
}

export function parseCookieHeader(header: string): Record<string, string> {
  return Object.fromEntries(
    header.split(';').map((pair) => {
      const [key, ...rest] = pair.trim().split('=');
      return [key, decodeURIComponent(rest.join('='))];
    }),
  );
}

async function findUser(
  client: Pool,
  column: 'email' | 'username' | 'id',
  value: string,
  role?: UserRoles,
): Promise<UserData | undefined> {
  const key = value?.trim();
  if (!key) return undefined;
  const predicate =
    column === 'id' ? 'id = $1' : `LOWER(${column}) = LOWER($1)`;
  // Role tables have different profile columns. Read the matching row in its native shape.
  for (const memberRole of USER_ROLES) {
    if (role && memberRole !== role) continue;
    const result = await client.query<UserData>(
      `SELECT *, '${memberRole}'::text AS role FROM ${USER_ROLE_TABLES[memberRole]}
        WHERE ${predicate} LIMIT 1`,
      [key],
    );
    if (result.rows.length) return result.rows[0];
  }
  return undefined;
}

export function getUserByEmail(
  client: Pool,
  email: string,
  role?: UserRoles,
): Promise<UserData | undefined> {
  return findUser(client, 'email', email, role);
}

export function getUserById(
  client: Pool,
  id: string,
  role?: UserRoles,
): Promise<UserData | undefined> {
  return findUser(client, 'id', id, role);
}

export function getUserByUsername(
  client: Pool,
  username: string,
  role?: UserRoles,
): Promise<UserData | undefined> {
  return findUser(client, 'username', username, role);
}

export interface DuplicateUserMatch {
  id: string;
  email: string;
  username: string;
  role: string;
  tableName: string;
}

export async function findDuplicateEmailAcrossRoles(
  client: Pool,
  email: string,
  excludeId?: string,
): Promise<DuplicateUserMatch | null> {
  const normalized = (email || '').trim().toLowerCase();
  if (!normalized) return null;

  const queries = USER_ROLES.map((role) => {
    const table = USER_ROLE_TABLES[role];
    return excludeId
      ? `SELECT id, email, username, '${role}'::text AS role, '${table}'::text AS "tableName" FROM ${table} WHERE LOWER(email) = $1 AND id <> $2`
      : `SELECT id, email, username, '${role}'::text AS role, '${table}'::text AS "tableName" FROM ${table} WHERE LOWER(email) = $1`;
  });

  const sql = `${queries.join('\nUNION ALL\n')} LIMIT 1`;
  const params = excludeId ? [normalized, excludeId] : [normalized];

  const result = await client.query<DuplicateUserMatch>(sql, params);
  return result.rows[0] ?? null;
}

export async function findDuplicateUsernameAcrossRoles(
  client: Pool,
  username: string,
  excludeId?: string,
): Promise<DuplicateUserMatch | null> {
  const normalized = (username || '').trim();
  if (!normalized) return null;

  const queries = USER_ROLES.map((role) => {
    const table = USER_ROLE_TABLES[role];
    return excludeId
      ? `SELECT id, email, username, '${role}'::text AS role, '${table}'::text AS "tableName" FROM ${table} WHERE LOWER(username) = LOWER($1) AND id <> $2`
      : `SELECT id, email, username, '${role}'::text AS role, '${table}'::text AS "tableName" FROM ${table} WHERE LOWER(username) = LOWER($1)`;
  });

  const sql = `${queries.join('\nUNION ALL\n')} LIMIT 1`;
  const params = excludeId ? [normalized, excludeId] : [normalized];

  const result = await client.query<DuplicateUserMatch>(sql, params);
  return result.rows[0] ?? null;
}
