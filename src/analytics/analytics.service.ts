import { importPlanningRows } from './planning-import';
import { planningQueries } from './planning-queries';
import { detailQueries } from './detail-queries';
import { detectAcademicTerm } from '../professor-allocation/allocation-rules';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

const faculty = "concat_ws(', ', p.lastname, p.firstname)";
const latestAr = `SELECT DISTINCT ON (user_id) * FROM accomplishment_reports
  WHERE period_start = $1 AND period_end = $2 ORDER BY user_id, submitted_at DESC NULLS LAST, created_at DESC, id DESC`;
// Keep consecutive device punches separate so breaks and incomplete pairs remain visible.
const dutyIntervals = `WITH punches AS (
  SELECT b.professor_id,t.punch_time::date AS day,t.punch_time::time AS clock_time,t.id,
    CASE WHEN lower(replace(t.punch_state_display,' ','')) IN ('in','checkin','timein','breakin','overtimein') THEN 'in'
      WHEN lower(replace(t.punch_state_display,' ','')) IN ('out','checkout','timeout','breakout','overtimeout') THEN 'out' END AS direction
  FROM attendance_transactions t JOIN user_id_biometrics b ON b.biometrics_emp_id=t.emp
  WHERE b.professor_id IS NOT NULL AND t.punch_time >= $1::date AND t.punch_time < $2::date + 1
), ordered AS (
  SELECT *,lead(clock_time) OVER w AS next_at,lead(direction) OVER w AS next_direction,lag(direction) OVER w AS previous_direction
  FROM punches WHERE direction IS NOT NULL WINDOW w AS (PARTITION BY professor_id,day ORDER BY clock_time,id)
)
SELECT professor_id,shift_date,time_in,time_out FROM dtr WHERE shift_date BETWEEN $1 AND $2
UNION ALL SELECT o.professor_id,o.day,
  CASE WHEN direction='in' THEN clock_time END,
  CASE WHEN direction='out' THEN clock_time WHEN next_direction='out' THEN next_at END
FROM ordered o WHERE (direction='in' OR previous_direction IS DISTINCT FROM 'in')
  AND NOT EXISTS(SELECT 1 FROM dtr d WHERE d.professor_id=o.professor_id AND d.shift_date=o.day)`;
const dtrDays = `WITH intervals AS (${dutyIntervals})
  SELECT * FROM intervals UNION ALL SELECT DISTINCT s.professor_id,s.shift_date,s.time_in,s.time_out
  FROM dtr_submission_days s WHERE s.from_punches AND s.shift_date BETWEEN $1 AND $2
    AND NOT EXISTS(SELECT 1 FROM intervals i WHERE i.professor_id=s.professor_id AND i.shift_date=s.shift_date)`;
const meetingDate = 'coalesce(m.meeting_date, m.started_at::date)';

const queries = new Map<string, string>([
  ...planningQueries(faculty, latestAr),
  ...detailQueries(faculty, latestAr, dtrDays, dutyIntervals),
  [
    'cutoff-completion',
    `WITH ar AS (${latestAr})
    SELECT ${faculty} AS "Faculty", p.employee_id AS "Employee ID",
      CASE WHEN ar.id IS NOT NULL AND d.id IS NOT NULL THEN 'Both submitted'
        WHEN ar.id IS NOT NULL THEN 'AR only' WHEN d.id IS NOT NULL THEN 'DTR only' ELSE 'Neither submitted' END AS "Completion",
      ar.submission_status AS "AR status", ar.current_stage AS "AR stage",
      d.status AS "DTR status", coalesce(d.current_stage, d.approval_stage) AS "DTR stage", CASE WHEN cfg.period_start IS NULL THEN 'Faculty roster estimate' ELSE 'Confirmed filing roster' END AS "Roster basis", p.department AS "Department"
    FROM user_professors p LEFT JOIN ar ON ar.user_id = p.id
    LEFT JOIN dtr_submissions d ON d.professor_id = p.id AND d.period_start = $1 AND d.period_end = $2
    LEFT JOIN analytics_cutoffs cfg ON cfg.period_start=$1
    WHERE CASE WHEN cfg.period_start IS NOT NULL THEN p.id=ANY(cfg.faculty_ids) ELSE p.created_at::date <= $2 OR ar.id IS NOT NULL OR d.id IS NOT NULL END ORDER BY 1, 2`,
  ],
  [
    'teaching-coverage',
    `WITH ar AS (${latestAr})
    SELECT ${faculty} AS "Faculty", e.class_date::text AS "Class date", e.course AS "Course",
      concat_ws(' ', e.program, e.year, e.section) AS "Class", e.topics AS "Topics", e.shift_hours AS "Reported hours", p.employee_id AS "Employee ID", p.department AS "Department"
    FROM ar JOIN user_professors p ON p.id = ar.user_id JOIN report_entries e ON e.report_id = ar.id ORDER BY 1, 2, 3`,
  ],
  [
    'attendance-exceptions',
    `WITH days AS (${dtrDays}), checked AS (
    SELECT *, max(time_out) OVER (PARTITION BY professor_id, shift_date ORDER BY time_in, time_out
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_end FROM days)
    SELECT shift_date::text AS "Date", ${faculty} AS "Faculty", time_in::text AS "Time in", time_out::text AS "Time out",
      concat_ws(', ', CASE WHEN time_in IS NULL THEN 'Missing time in' END,
        CASE WHEN time_out IS NULL THEN 'Missing time out' END,
        CASE WHEN time_in < previous_end THEN 'Overlapping entry' END) AS "Exception", p.employee_id AS "Employee ID", p.department AS "Department"
    FROM checked JOIN user_professors p ON p.id = professor_id
    WHERE time_in IS NULL OR time_out IS NULL OR time_in < previous_end ORDER BY 1 DESC, 2`,
  ],
  [
    'meeting-coverage',
    `SELECT ${meetingDate}::text AS "Date", ${faculty} AS "Faculty", m.course AS "Course",
      m.name AS "Meeting", m.status::text AS "Status",
      coalesce(nullif(m.duration_seconds, 0) / 60.0, m.duration_minutes)::numeric(10,1) AS "Minutes", CASE WHEN nullif(trim(m.overview),'') IS NULL THEN 'Missing' ELSE 'Recorded' END AS "Summary", p.department AS "Department"
    FROM meeting_records m LEFT JOIN user_professors p ON p.id = m.professor_id
    WHERE ${meetingDate} BETWEEN $1 AND $2 ORDER BY 1 DESC, 2, 4`,
  ],
  [
    'approval-turnaround',
    `WITH ar AS (${latestAr}), reports AS (
    SELECT user_id, 'AR' AS kind, submission_status AS status, current_stage AS stage, submitted_at, reviewed_at,
      current_since FROM ar UNION ALL
    SELECT professor_id, 'DTR', status, coalesce(current_stage, approval_stage), submitted_at,
      (SELECT max(happened_at) FROM report_review_events WHERE kind='DTR' AND document_id=dtr_submissions.id
       AND event IN ('Approved','Returned') AND happened_at>=submitted_at), NULL
    FROM dtr_submissions WHERE period_start = $1 AND period_end = $2)
    SELECT ${faculty} AS "Faculty", kind AS "Document", status AS "Status", stage AS "Stage",
      submitted_at::date::text AS "Submitted",
      CASE WHEN status = 'pending' THEN current_date - submitted_at::date END AS "Days pending",
      CASE WHEN status = 'pending' THEN current_date - current_since::date END AS "Days at stage",
      CASE WHEN status <> 'pending' THEN reviewed_at::date - submitted_at::date END AS "Days to review", p.department AS "Department"
    FROM reports JOIN user_professors p ON p.id = user_id ORDER BY 6 DESC NULLS LAST, 1`,
  ],
  [
    'meeting-actions',
    `SELECT ${meetingDate}::text AS "Meeting date", m.name AS "Meeting",
      coalesce(item->>'task', item->>'text', CASE WHEN jsonb_typeof(item) = 'string' THEN item #>> '{}' END) AS "Action",
      item->>'owner' AS "Owner", item->>'due' AS "Due", item->>'status' AS "Status", p.department AS "Department"
    FROM meeting_records m LEFT JOIN user_professors p ON p.id = m.professor_id CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(m.action_items) = 'array' THEN m.action_items ELSE '[]' END) item
    WHERE ${meetingDate} BETWEEN $1 AND $2 ORDER BY 1 DESC, 2`,
  ],
  [
    'faculty-timeline',
    `WITH days AS (${dtrDays}), ar AS (${latestAr}), events AS (
    SELECT professor_id, shift_date AS day, 'DTR' AS source, concat_ws(' – ', time_in, time_out) AS detail FROM days
    UNION ALL SELECT ar.user_id, e.class_date, 'AR', concat_ws(' · ', e.course, e.topics)
      FROM ar JOIN report_entries e ON e.report_id = ar.id WHERE e.class_date BETWEEN $1 AND $2
    UNION ALL SELECT m.professor_id, ${meetingDate}, 'Meeting', concat_ws(' · ', m.course, m.name)
      FROM meeting_records m WHERE ${meetingDate} BETWEEN $1 AND $2)
    SELECT day::text AS "Date", ${faculty} AS "Faculty", source AS "Record", detail AS "Details", p.employee_id AS "Employee ID", p.department AS "Department"
    FROM events LEFT JOIN user_professors p ON p.id = professor_id ORDER BY 1 DESC, 2, 3, 4`,
  ],
]);

@Injectable()
export class AnalyticsService {
  constructor(private readonly database: DatabaseService) {}

  async report(name: string, period: string) {
    if (name === 'completion-history' || name === 'recurring-attendance') {
      let cursor = period;
      const rows: Record<string, unknown>[] = [];
      for (let i = 0; i < 6; i++) {
        const result = await this.single(
          name === 'completion-history'
            ? 'cutoff-completion'
            : 'attendance-history',
          cursor,
        );
        rows.push(...result.rows.map((row) => ({ Cutoff: cursor, ...row })));
        const date = new Date(cursor + 'T00:00:00Z');
        if (date.getUTCDate() === 16) date.setUTCDate(1);
        else date.setUTCMonth(date.getUTCMonth() - 1, 16);
        cursor = date.toISOString().slice(0, 10);
      }
      return { columns: Object.keys(rows[0] ?? {}), rows };
    }
    return this.single(name, period);
  }

  private async single(name: string, period: string) {
    const sql = queries.get(name);
    if (!sql) throw new NotFoundException('Unknown analytics report.');
    const start = new Date(period + 'T00:00:00Z');
    const end = new Date(start);
    if (start.getUTCDate() === 1) end.setUTCDate(15);
    else end.setUTCMonth(end.getUTCMonth() + 1, 0);
    const params = [period, end.toISOString().slice(0, 10)];
    if (
      [
        'scheduled-classes',
        'faculty-load',
        'meeting-conflicts',
        'section-demand',
      ].includes(name)
    ) {
      const term = detectAcademicTerm(start);
      params.push(term.academic_year, term.semester);
    }
    if (name === 'activity-mix') {
      const term = detectAcademicTerm(start);
      const year = Number(term.academic_year.slice(0, 4));
      params.push(
        term.semester === '1st'
          ? `${year}-06-01`
          : term.semester === '2nd'
            ? `${year}-12-01`
            : `${year + 1}-04-16`,
      );
    }
    const result = await this.database.getClient().query(sql, params);
    return {
      columns: result.fields.map((field) => field.name),
      rows: result.rows,
    };
  }

  importPlanning(view: string, period: string, rows: unknown) {
    return importPlanningRows(this.database.getClient(), view, period, rows);
  }

  async settings(period: string) {
    const db = this.database.getClient();
    const [settings, faculty] = await Promise.all([
      db.query(
        'SELECT deadline::text,faculty_ids FROM analytics_cutoffs WHERE period_start=$1',
        [period],
      ),
      db.query(
        `SELECT id,concat_ws(', ',lastname,firstname) AS name,employee_id FROM user_professors ORDER BY lastname,firstname,employee_id`,
      ),
    ]);
    return { config: settings.rows[0] ?? null, faculty: faculty.rows };
  }

  async configure(period: string, deadline: string, ids: unknown) {
    if (
      typeof deadline !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(deadline) ||
      !Number.isFinite(Date.parse(deadline)) ||
      new Date(deadline).toISOString().slice(0, 10) !== deadline ||
      !Array.isArray(ids) ||
      !ids.length ||
      ids.some(
        (id) =>
          typeof id !== 'string' ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),
      )
    ) {
      throw new BadRequestException(
        'Provide a valid deadline and select the expected faculty.',
      );
    }
    const facultyIds = [...new Set(ids)];
    const result = await this.database.getClient().query(
      `INSERT INTO analytics_cutoffs(period_start,deadline,faculty_ids)
      SELECT $1::date,$2::date,array_agg(id) FROM user_professors WHERE id=ANY($3::uuid[]) HAVING count(*)=cardinality($3::uuid[])
      ON CONFLICT(period_start) DO UPDATE SET deadline=excluded.deadline,faculty_ids=excluded.faculty_ids`,
      [period, deadline, facultyIds],
    );
    if (!result.rowCount)
      throw new BadRequestException('The selected faculty roster has changed.');
    return { saved: true };
  }

  async receive(id: string) {
    const result = await this.database.getClient().query(
      `UPDATE accomplishment_reports SET payroll_handoff_at=coalesce(payroll_handoff_at,localtimestamp)
      WHERE id=$1 AND submission_status='approved' RETURNING id`,
      [id],
    );
    if (!result.rowCount) throw new NotFoundException('Approved AR not found.');
    return { received: true };
  }
}
