import { BadRequestException } from '@nestjs/common';
import type { Pool } from 'pg';
import { detectAcademicTerm } from '../professor-allocation/allocation-rules';

type CellRow = Record<string, unknown>;
const fields: Record<string, string[]> = {
  'faculty-load': ['Employee ID', 'Weekly target'],
  'meeting-conflicts': ['Meeting ID', 'Purpose', 'Teaching allocation ID'],
  'activity-mix': ['Employee ID', 'Date', 'Activity', 'Hours'],
  'absence-coverage': [
    'Employee ID',
    'Date',
    'Scheduled hours',
    'Approved leave hours',
    'Other confirmed absence',
  ],
  'section-demand': ['Allocation ID', 'Enrollment', 'Seats', 'Waitlist'],
};
function value(row: CellRow, key: string) {
  const cell = row[key];
  if (
    typeof cell === 'string' ||
    typeof cell === 'number' ||
    typeof cell === 'boolean'
  ) {
    return String(cell).trim();
  }
  return '';
}
function amount(
  row: CellRow,
  key: string,
  min: number,
  max: number,
  integer = false,
) {
  const raw = value(row, key);
  const n = Number(raw);
  if (
    !raw ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  )
    throw Error('Invalid ' + key);
  return n;
}
function uuid(row: CellRow, key: string) {
  const id = value(row, key);
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw Error('Invalid ' + key);
  return id;
}
export async function importPlanningRows(
  pool: Pool,
  view: string,
  period: string,
  rows: unknown,
) {
  if (
    !Object.hasOwn(fields, view) ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 2000
  )
    throw new BadRequestException(
      'Select a supported sheet with 1 to 2,000 data rows.',
    );
  const start = new Date(period + 'T00:00:00Z');
  const end = new Date(start);
  if (start.getUTCDate() === 1) end.setUTCDate(15);
  else end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const finish = end.toISOString().slice(0, 10),
    term = detectAcademicTerm(start);
  const client = await pool.connect();
  let index = 0;
  try {
    await client.query('BEGIN');
    const keys = new Set<string>();
    for (const row of rows) {
      index++;
      if (
        !row ||
        typeof row !== 'object' ||
        fields[view].some((f) => !Object.prototype.hasOwnProperty.call(row, f))
      )
        throw Error('Missing required columns');
      let sql: string, params: unknown[], key: string;
      const emp = value(row, 'Employee ID'),
        day = value(row, 'Date');
      if (
        fields[view].includes('Date') &&
        (!/^\d{4}-\d\d-\d\d$/.test(day) ||
          !Number.isFinite(Date.parse(day)) ||
          new Date(day).toISOString().slice(0, 10) !== day ||
          day < period ||
          day > finish)
      )
        throw Error('Date must be within the selected cutoff');
      switch (view) {
        case 'faculty-load':
          params = [
            emp,
            term.academic_year,
            term.semester,
            amount(row, 'Weekly target', 0.01, 168),
          ];
          key = emp;
          sql = `INSERT INTO faculty_load_targets SELECT id,$2,$3,$4 FROM user_professors WHERE employee_id=$1
            ON CONFLICT(professor_id,academic_year,semester) DO UPDATE SET weekly_hours=excluded.weekly_hours`;
          break;
        case 'section-demand':
          key = uuid(row, 'Allocation ID');
          params = [
            key,
            period,
            amount(row, 'Enrollment', 0, 2147483647, true),
            amount(row, 'Seats', 1, 2147483647, true),
            amount(row, 'Waitlist', 0, 2147483647, true),
            term.academic_year,
            term.semester,
          ];
          sql = `INSERT INTO section_demand_snapshots SELECT id,$2,$3,$4,$5 FROM professor_allocations WHERE id=$1 AND academic_year=$6 AND semester=$7
            ON CONFLICT(allocation_id,cutoff) DO UPDATE SET enrollment=excluded.enrollment,seats=excluded.seats,waitlist=excluded.waitlist`;
          break;
        case 'meeting-conflicts': {
          key = uuid(row, 'Meeting ID');
          const purpose = value(row, 'Purpose');
          if (
            ![
              'Teaching',
              'Committee',
              'Advising',
              'Administration',
              'Other',
              'Unclassified',
            ].includes(purpose)
          )
            throw Error('Invalid meeting purpose');
          const allocation =
            purpose === 'Teaching' ? uuid(row, 'Teaching allocation ID') : null;
          if (!allocation && value(row, 'Teaching allocation ID'))
            throw Error('Only teaching meetings can link to a class');
          params = [
            key,
            purpose,
            allocation,
            period,
            finish,
            term.academic_year,
            term.semester,
          ];
          sql = `UPDATE meeting_records m SET meeting_purpose=$2,teaching_allocation_id=$3 WHERE id=$1 AND meeting_date BETWEEN $4::date-1 AND $5::date
            AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM professor_allocations a WHERE a.id=$3 AND a.professor_id=m.professor_id AND a.academic_year=$6 AND a.semester=$7))`;
          break;
        }
        case 'activity-mix': {
          const category = value(row, 'Activity');
          if (
            ![
              'Research',
              'Advising',
              'Administration',
              'Public service',
              'Other',
            ].includes(category)
          )
            throw Error('Invalid activity category');
          key = JSON.stringify([emp, day, category]);
          params = [
            emp,
            day,
            category,
            amount(row, 'Hours', 0.01, 24),
            period,
            finish,
          ];
          sql = `INSERT INTO faculty_report_activities SELECT ar.id,$2,$3,$4 FROM user_professors p
            JOIN LATERAL (SELECT id FROM accomplishment_reports WHERE user_id=p.id AND period_start=$5 AND period_end=$6
              ORDER BY submitted_at DESC NULLS LAST,created_at DESC,id DESC LIMIT 1) ar ON true WHERE p.employee_id=$1
            ON CONFLICT(report_id,activity_date,category) DO UPDATE SET hours=excluded.hours`;
          break;
        }
        default: {
          const scheduled = amount(row, 'Scheduled hours', 0.01, 24),
            leave = amount(row, 'Approved leave hours', 0, 24),
            other = amount(row, 'Other confirmed absence', 0, 24);
          if (leave + other > scheduled + 1e-9)
            throw Error('Absence exceeds scheduled duty hours');
          key = JSON.stringify([emp, day]);
          params = [emp, day, scheduled, leave, other];
          sql = `INSERT INTO confirmed_duty_days SELECT id,$2,$3,$4,$5 FROM user_professors WHERE employee_id=$1
            ON CONFLICT(professor_id,duty_date) DO UPDATE SET scheduled_hours=excluded.scheduled_hours,leave_hours=excluded.leave_hours,other_absence_hours=excluded.other_absence_hours`;
        }
      }
      if (keys.has(key)) throw Error('Duplicate record in workbook');
      keys.add(key);
      const result = await client.query(sql, params);
      if (!result.rowCount)
        throw Error(
          'No matching faculty, report, meeting, or assignment for this period',
        );
    }
    await client.query('COMMIT');
    return { saved: rows.length };
  } catch (error) {
    await client.query('ROLLBACK');
    const message =
      error instanceof Error && !('code' in error)
        ? error.message
        : 'Unable to save record';
    throw new BadRequestException(`Row ${index + 1}: ${message}`);
  } finally {
    client.release();
  }
}
