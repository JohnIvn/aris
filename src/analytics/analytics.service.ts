import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

const faculty = "concat_ws(', ', p.lastname, p.firstname)";
const latestAr = `SELECT DISTINCT ON (user_id) * FROM accomplishment_reports
  WHERE period_start = $1 AND period_end = $2 ORDER BY user_id, submitted_at DESC NULLS LAST, created_at DESC, id DESC`;
const dtrDays = `WITH recorded AS (SELECT professor_id, shift_date, time_in, time_out FROM dtr WHERE shift_date BETWEEN $1 AND $2
  UNION
  SELECT professor_id, shift_date, time_in, time_out FROM dtr_submission_days
  WHERE from_punches AND shift_date BETWEEN $1 AND $2),
  punches AS (
    SELECT b.professor_id, t.punch_time::date AS shift_date, t.punch_time::time AS clock_time,
      lower(replace(t.punch_state_display, ' ', '')) AS state
    FROM attendance_transactions t JOIN user_id_biometrics b ON b.biometrics_emp_id = t.emp
    WHERE b.professor_id IS NOT NULL AND t.punch_time >= $1::date AND t.punch_time < $2::date + 1
  )
  SELECT * FROM recorded UNION ALL
  SELECT p.professor_id, p.shift_date,
    min(clock_time) FILTER (WHERE state IN ('checkin','timein','in','breakin','overtimein')),
    max(clock_time) FILTER (WHERE state IN ('checkout','timeout','out','breakout','overtimeout'))
  FROM punches p WHERE NOT EXISTS (SELECT 1 FROM recorded r
    WHERE r.professor_id = p.professor_id AND r.shift_date = p.shift_date)
  GROUP BY p.professor_id, p.shift_date`;
const meetingDate = 'coalesce(m.meeting_date, m.started_at::date)';

const queries = new Map<string, string>([
  ['cutoff-completion', `WITH ar AS (${latestAr})
    SELECT ${faculty} AS "Faculty", p.employee_id AS "Employee ID",
      CASE WHEN ar.id IS NOT NULL AND d.id IS NOT NULL THEN 'Both submitted'
        WHEN ar.id IS NOT NULL THEN 'AR only' WHEN d.id IS NOT NULL THEN 'DTR only' ELSE 'Neither submitted' END AS "Completion",
      ar.submission_status AS "AR status", ar.current_stage AS "AR stage",
      d.status AS "DTR status", coalesce(d.current_stage, d.approval_stage) AS "DTR stage", p.department AS "Department"
    FROM user_professors p LEFT JOIN ar ON ar.user_id = p.id
    LEFT JOIN dtr_submissions d ON d.professor_id = p.id AND d.period_start = $1 AND d.period_end = $2
    WHERE p.created_at::date <= $2 OR ar.id IS NOT NULL OR d.id IS NOT NULL ORDER BY 1, 2`],
  ['teaching-coverage', `WITH ar AS (${latestAr})
    SELECT ${faculty} AS "Faculty", e.class_date::text AS "Class date", e.course AS "Course",
      concat_ws(' ', e.program, e.year, e.section) AS "Class", e.topics AS "Topics", e.shift_hours AS "Reported hours", p.employee_id AS "Employee ID", p.department AS "Department"
    FROM ar JOIN user_professors p ON p.id = ar.user_id JOIN report_entries e ON e.report_id = ar.id ORDER BY 1, 2, 3`],
  ['attendance-exceptions', `WITH days AS (${dtrDays}), checked AS (
    SELECT *, max(time_out) OVER (PARTITION BY professor_id, shift_date ORDER BY time_in, time_out
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_end FROM days)
    SELECT shift_date::text AS "Date", ${faculty} AS "Faculty", time_in::text AS "Time in", time_out::text AS "Time out",
      concat_ws(', ', CASE WHEN time_in IS NULL THEN 'Missing time in' END,
        CASE WHEN time_out IS NULL THEN 'Missing time out' END,
        CASE WHEN time_in < previous_end THEN 'Overlapping entry' END) AS "Exception", p.employee_id AS "Employee ID", p.department AS "Department"
    FROM checked JOIN user_professors p ON p.id = professor_id
    WHERE time_in IS NULL OR time_out IS NULL OR time_in < previous_end ORDER BY 1 DESC, 2`],
  ['meeting-coverage', `SELECT ${meetingDate}::text AS "Date", ${faculty} AS "Faculty", m.course AS "Course",
      m.name AS "Meeting", m.status::text AS "Status",
      coalesce(nullif(m.duration_seconds, 0) / 60.0, m.duration_minutes)::numeric(10,1) AS "Minutes", p.department AS "Department"
    FROM meeting_records m LEFT JOIN user_professors p ON p.id = m.professor_id
    WHERE ${meetingDate} BETWEEN $1 AND $2 ORDER BY 1 DESC, 2, 4`],
  ['approval-turnaround', `WITH ar AS (${latestAr}), reports AS (
    SELECT user_id, 'AR' AS kind, submission_status AS status, current_stage AS stage, submitted_at, reviewed_at,
      current_since FROM ar UNION ALL
    SELECT professor_id, 'DTR', status, coalesce(current_stage, approval_stage), submitted_at, NULL, NULL
    FROM dtr_submissions WHERE period_start = $1 AND period_end = $2)
    SELECT ${faculty} AS "Faculty", kind AS "Document", status AS "Status", stage AS "Stage",
      submitted_at::date::text AS "Submitted",
      CASE WHEN status = 'pending' THEN current_date - submitted_at::date END AS "Days pending",
      CASE WHEN status = 'pending' THEN current_date - current_since::date END AS "Days at stage",
      CASE WHEN status <> 'pending' THEN reviewed_at::date - submitted_at::date END AS "Days to review", p.department AS "Department"
    FROM reports JOIN user_professors p ON p.id = user_id ORDER BY 6 DESC NULLS LAST, 1`],
  ['meeting-actions', `SELECT ${meetingDate}::text AS "Meeting date", m.name AS "Meeting",
      coalesce(item->>'task', item->>'text', CASE WHEN jsonb_typeof(item) = 'string' THEN item #>> '{}' END) AS "Action",
      item->>'owner' AS "Owner", item->>'due' AS "Due", item->>'status' AS "Status", p.department AS "Department"
    FROM meeting_records m LEFT JOIN user_professors p ON p.id = m.professor_id CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(m.action_items) = 'array' THEN m.action_items ELSE '[]' END) item
    WHERE ${meetingDate} BETWEEN $1 AND $2 ORDER BY 1 DESC, 2`],
  ['faculty-timeline', `WITH days AS (${dtrDays}), ar AS (${latestAr}), events AS (
    SELECT professor_id, shift_date AS day, 'DTR' AS source, concat_ws(' – ', time_in, time_out) AS detail FROM days
    UNION ALL SELECT ar.user_id, e.class_date, 'AR', concat_ws(' · ', e.course, e.topics)
      FROM ar JOIN report_entries e ON e.report_id = ar.id WHERE e.class_date BETWEEN $1 AND $2
    UNION ALL SELECT m.professor_id, ${meetingDate}, 'Meeting', concat_ws(' · ', m.course, m.name)
      FROM meeting_records m WHERE ${meetingDate} BETWEEN $1 AND $2)
    SELECT day::text AS "Date", ${faculty} AS "Faculty", source AS "Record", detail AS "Details", p.employee_id AS "Employee ID", p.department AS "Department"
    FROM events LEFT JOIN user_professors p ON p.id = professor_id ORDER BY 1 DESC, 2, 3, 4`],
]);

@Injectable()
export class AnalyticsService {
  constructor(private readonly database: DatabaseService) {}

  async report(name: string, period: string) {
    const sql = queries.get(name);
    if (!sql) throw new NotFoundException('Unknown analytics report.');
    const start = new Date(period + 'T00:00:00Z');
    const end = new Date(start);
    if (start.getUTCDate() === 1) end.setUTCDate(15);
    else end.setUTCMonth(end.getUTCMonth() + 1, 0);
    const result = await this.database.getClient().query(sql, [period, end.toISOString().slice(0, 10)]);
    return { columns: result.fields.map(field => field.name), rows: result.rows };
  }
}
