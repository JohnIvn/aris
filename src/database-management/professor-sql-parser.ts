import { BadRequestException } from '@nestjs/common';

export type ParsedProfessorSqlRow = {
  rowNumber: number;
  employee_id: string;
  username: string;
  firstname: string;
  middlename: string;
  lastname: string;
  email: string;
  password: string;
  department: string;
  position: string;
  phone: string;
  address: string;
};

const ALLOWED_COLUMNS = new Set([
  'employee_id',
  'username',
  'firstname',
  'middlename',
  'lastname',
  'email',
  'password',
  'password_hash',
  'department',
  'position',
  'phone',
  'address',
]);

const ALLOWED_TABLES = new Set(['user_professors', 'public.user_professors']);

function stripSqlComments(sql: string): string {
  let result = '';
  let i = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (!inSingleQuote && !inDoubleQuote) {
      if (ch === '-' && next === '-') {
        i += 2;
        while (i < sql.length && sql[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) {
          i++;
        }
        if (i >= sql.length) {
          throw new BadRequestException('Unterminated block comment in SQL.');
        }
        i += 2;
        result += ' ';
        continue;
      }
    }

    if (ch === "'" && !inDoubleQuote) {
      if (inSingleQuote && next === "'") {
        result += "''";
        i += 2;
        continue;
      }
      inSingleQuote = !inSingleQuote;
    } else if (ch === '"' && !inSingleQuote) {
      if (inDoubleQuote && next === '"') {
        result += '""';
        i += 2;
        continue;
      }
      inDoubleQuote = !inDoubleQuote;
    }

    result += ch;
    i++;
  }

  return result;
}

function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === "'" && !inDoubleQuote) {
      if (inSingleQuote && next === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }

    if (ch === '"' && !inSingleQuote) {
      if (inDoubleQuote && next === '"') {
        current += '""';
        i++;
        continue;
      }
      inDoubleQuote = !inDoubleQuote;
      current += ch;
      continue;
    }

    if (ch === ';' && !inSingleQuote && !inDoubleQuote) {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      continue;
    }

    current += ch;
  }

  if (inSingleQuote || inDoubleQuote) {
    throw new BadRequestException('Unterminated string or identifier in SQL.');
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function normalizeIdentifier(raw: string): string {
  return raw
    .split('.')
    .map((part) => {
      const trimmed = part.trim();
      if (
        trimmed.startsWith('"') &&
        trimmed.endsWith('"') &&
        trimmed.length >= 2
      ) {
        return trimmed.slice(1, -1).replace(/""/g, '"').toLowerCase();
      }
      return trimmed.toLowerCase();
    })
    .join('.');
}

function findMatchingParen(input: string, openIndex: number): number {
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = openIndex; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (ch === "'" && !inDoubleQuote) {
      if (inSingleQuote && next === "'") {
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (ch === '"' && !inSingleQuote) {
      if (inDoubleQuote && next === '"') {
        i++;
        continue;
      }
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (inSingleQuote || inDoubleQuote) continue;
    if (ch === '(') depth++;
    if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }

  throw new BadRequestException(
    'Unbalanced parentheses in SQL INSERT statement.',
  );
}

function splitTopLevelComma(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (ch === "'" && !inDoubleQuote) {
      if (inSingleQuote && next === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }

    if (ch === '"' && !inSingleQuote) {
      if (inDoubleQuote && next === '"') {
        current += '""';
        i++;
        continue;
      }
      inDoubleQuote = !inDoubleQuote;
      current += ch;
      continue;
    }

    if (!inSingleQuote && !inDoubleQuote) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseSqlLiteral(raw: string): string {
  const token = raw.trim();
  if (!token) {
    throw new BadRequestException('Empty SQL value found in VALUES list.');
  }

  if (/^null$/i.test(token)) {
    return '';
  }

  if (token.startsWith("'") && token.endsWith("'") && token.length >= 2) {
    return token.slice(1, -1).replace(/''/g, "'");
  }

  if (/^-?\d+(\.\d+)?$/.test(token)) {
    return token;
  }

  if (/^(true|false)$/i.test(token)) {
    return token.toLowerCase();
  }

  throw new BadRequestException(
    `Unsupported SQL value "${token}". Use single-quoted strings, numbers, or NULL.`,
  );
}

export function parseProfessorSqlInserts(sql: string): ParsedProfessorSqlRow[] {
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new BadRequestException(
      'Provide a SQL script containing INSERT INTO user_professors statements.',
    );
  }

  const cleaned = stripSqlComments(sql);
  const statements = splitStatements(cleaned);
  if (statements.length === 0) {
    throw new BadRequestException('No SQL statements found.');
  }

  const rows: ParsedProfessorSqlRow[] = [];

  for (const statement of statements) {
    const headerMatch = statement.match(
      /^insert\s+into\s+((?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)(?:\.(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*))?)\s*\(/i,
    );
    if (!headerMatch) {
      throw new BadRequestException(
        'Only INSERT INTO user_professors (...) VALUES (...) statements are allowed.',
      );
    }

    const tableName = normalizeIdentifier(headerMatch[1]);
    if (!ALLOWED_TABLES.has(tableName)) {
      throw new BadRequestException(
        `Table "${tableName}" is not allowed. Only INSERT INTO user_professors is supported.`,
      );
    }

    const colOpenIndex = headerMatch[0].length - 1;
    const colCloseIndex = findMatchingParen(statement, colOpenIndex);
    const rawColumns = splitTopLevelComma(
      statement.slice(colOpenIndex + 1, colCloseIndex),
    );
    if (rawColumns.length === 0) {
      throw new BadRequestException(
        'INSERT statement must specify at least one column.',
      );
    }

    const columns = rawColumns.map((col) => normalizeIdentifier(col));
    for (const column of columns) {
      if (!ALLOWED_COLUMNS.has(column)) {
        throw new BadRequestException(
          `Unsupported column "${column}" in user_professors INSERT statement.`,
        );
      }
    }

    const rest = statement.slice(colCloseIndex + 1).trim();
    const valuesMatch = rest.match(/^values\s*/i);
    if (!valuesMatch) {
      throw new BadRequestException(
        'INSERT INTO user_professors must be followed by a VALUES (...) clause.',
      );
    }

    let cursor = valuesMatch[0].length;
    while (cursor < rest.length) {
      while (cursor < rest.length && /\s/.test(rest[cursor])) cursor++;
      if (rest[cursor] !== '(') {
        throw new BadRequestException('Expected "(" for VALUES tuple.');
      }
      const tupleEnd = findMatchingParen(rest, cursor);
      const tupleValues = splitTopLevelComma(rest.slice(cursor + 1, tupleEnd));
      if (tupleValues.length !== columns.length) {
        throw new BadRequestException(
          `Row ${rows.length + 1}: expected ${columns.length} value(s) but found ${tupleValues.length}.`,
        );
      }

      const record: Record<string, string> = {};
      columns.forEach((column, idx) => {
        const value = parseSqlLiteral(tupleValues[idx]);
        if (column === 'password_hash') {
          if (value.startsWith('$argon2')) {
            throw new BadRequestException(
              `Row ${rows.length + 1}: provide a plaintext password instead of a pre-computed hash so it can be validated and hashed securely.`,
            );
          }
          record.password = record.password || value;
        } else {
          record[column] = value;
        }
      });

      rows.push({
        rowNumber: rows.length + 2,
        employee_id: record.employee_id ?? '',
        username: record.username ?? '',
        firstname: record.firstname ?? '',
        middlename: record.middlename ?? '',
        lastname: record.lastname ?? '',
        email: record.email ?? '',
        password: record.password ?? '',
        department: record.department ?? '',
        position: record.position ?? '',
        phone: record.phone ?? '',
        address: record.address ?? '',
      });

      cursor = tupleEnd + 1;
      while (cursor < rest.length && /\s/.test(rest[cursor])) cursor++;
      if (cursor < rest.length) {
        if (rest[cursor] === ',') {
          cursor++;
        } else {
          throw new BadRequestException(
            'Unexpected trailing SQL after VALUES (...). Only plain INSERT ... VALUES statements are supported.',
          );
        }
      }
    }
  }

  if (rows.length === 0 || rows.length > 100) {
    throw new BadRequestException(
      'SQL script must contain between 1 and 100 professor rows.',
    );
  }

  return rows;
}
