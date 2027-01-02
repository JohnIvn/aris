import { importPlanningRows } from './planning-import';
import { planningQueries } from './planning-queries';
import { detailQueries } from './detail-queries';
import { detectAcademicTerm } from '../professor-allocation/allocation-rules';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  addDays,
  attendanceDayStatus,
  manilaDateAndTime,
  mondayOf,
  weeklyHoursCompliance,
  type AttendanceIssue,
} from './attendance-monitoring';

type AttendanceWeekDay = {
  date: string;
  expectedStart: string;
  expectedEnd: string;
  graceMinutes: number;
  timeIn: string | null;
  timeOut: string | null;
  renderedHours: number;
  status: string;
  issues: AttendanceIssue[];
};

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
export class AnalyticsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsService.name);
  private attendanceTimer: ReturnType<typeof setInterval> | null = null;
  private attendanceCheckRunning = false;
  private warnedNoHrRecipients = false;

  constructor(
    private readonly database: DatabaseService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.attendanceTimer = setInterval(() => {
      void this.checkAttendanceAlerts().catch((error: unknown) => {
        this.logger.error(
          'Attendance alert check failed.',
          error instanceof Error ? error.stack : String(error),
        );
      });
    }, 60_000);
    this.attendanceTimer.unref?.();
    void this.checkAttendanceAlerts().catch((error: unknown) => {
      this.logger.error(
        'Initial attendance alert check failed.',
        error instanceof Error ? error.stack : String(error),
      );
    });
  }

  onModuleDestroy() {
    if (this.attendanceTimer) clearInterval(this.attendanceTimer);
  }

  async attendancePolicies() {
    const result = await this.database.getClient().query(
      `SELECT p.id AS professor_id, p.employee_id,
          concat_ws(' ', p.firstname, p.lastname) AS professor_name,
          p.department, pol.required_weekly_hours::float8 AS required_weekly_hours,
          COALESCE(
            jsonb_agg(jsonb_build_object(
              'weekday', s.weekday,
              'expected_start', to_char(s.expected_start, 'HH24:MI'),
              'expected_end', to_char(s.expected_end, 'HH24:MI'),
              'grace_minutes', s.grace_minutes
            ) ORDER BY s.weekday) FILTER (WHERE s.weekday IS NOT NULL),
            '[]'::jsonb
          ) AS schedule
       FROM user_professors p
       LEFT JOIN professor_attendance_policies pol ON pol.professor_id = p.id
       LEFT JOIN professor_attendance_schedules s ON s.professor_id = p.id
       GROUP BY p.id, pol.required_weekly_hours
       ORDER BY p.lastname, p.firstname, p.employee_id`,
    );
    return result.rows;
  }

  async saveAttendancePolicy(professorId: string, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Provide attendance policy settings.');
    }

    const body = input as Record<string, unknown>;
    const requiredHours = body.required_weekly_hours;
    const schedule = body.schedule;
    if (
      typeof requiredHours !== 'number' ||
      !Number.isFinite(requiredHours) ||
      requiredHours <= 0 ||
      requiredHours > 168 ||
      !Array.isArray(schedule) ||
      schedule.length === 0 ||
      schedule.length > 7
    ) {
      throw new BadRequestException(
        'Provide weekly hours and at least one scheduled workday.',
      );
    }

    const days = new Set<number>();
    const scheduleRows = schedule.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new BadRequestException('Provide valid daily schedule settings.');
      }
      const row = item as Record<string, unknown>;
      const weekday = row.weekday;
      const start = row.expected_start;
      const end = row.expected_end;
      const grace = row.grace_minutes;
      if (
        typeof weekday !== 'number' ||
        !Number.isInteger(weekday) ||
        weekday < 0 ||
        weekday > 6 ||
        days.has(weekday) ||
        typeof start !== 'string' ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start) ||
        typeof end !== 'string' ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(end) ||
        end <= start ||
        typeof grace !== 'number' ||
        !Number.isInteger(grace) ||
        grace < 0 ||
        grace > 120
      ) {
        throw new BadRequestException(
          'Each workday needs a unique day, valid same-day start/end times, and 0–120 grace minutes.',
        );
      }
      days.add(weekday);
      return { weekday, start, end, grace };
    });

    const client = await this.database.getClient().connect();
    try {
      await client.query('BEGIN');
      const policy = await client.query(
        `INSERT INTO professor_attendance_policies (professor_id, required_weekly_hours)
         SELECT id, $2 FROM user_professors WHERE id = $1
         ON CONFLICT (professor_id) DO UPDATE
           SET required_weekly_hours = EXCLUDED.required_weekly_hours,
               updated_at = NOW()
         RETURNING professor_id`,
        [professorId, requiredHours],
      );
      if (!policy.rowCount) {
        throw new NotFoundException('Professor not found.');
      }

      await client.query(
        'DELETE FROM professor_attendance_schedules WHERE professor_id = $1',
        [professorId],
      );
      for (const row of scheduleRows) {
        await client.query(
          `INSERT INTO professor_attendance_schedules
             (professor_id, weekday, expected_start, expected_end, grace_minutes)
           VALUES ($1, $2, $3, $4, $5)`,
          [professorId, row.weekday, row.start, row.end, row.grace],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    return { saved: true };
  }

  async attendanceWeek(requestedStart: string) {
    const weekStart = mondayOf(requestedStart);
    const weekEnd = addDays(weekStart, 6);
    const result = await this.database.getClient().query<{
      professor_id: string;
      employee_id: string;
      professor_name: string;
      department: string | null;
      required_weekly_hours: number | string | null;
      rendered_hours: number | string;
      weekday: number | null;
      schedule_date: string | null;
      expected_start: string | null;
      expected_end: string | null;
      grace_minutes: number | null;
      time_in: string | null;
      time_out: string | null;
      has_missing_time_in: boolean;
      has_missing_time_out: boolean;
      day_hours: number | string | null;
    }>(
      `WITH days AS (${dtrDays}), daily AS (
         SELECT professor_id, shift_date,
           min(time_in)::text AS time_in,
           max(time_out)::text AS time_out,
           bool_or(time_in IS NULL) AS has_missing_time_in,
           bool_or(time_out IS NULL) AS has_missing_time_out,
           sum(CASE WHEN time_in IS NOT NULL AND time_out IS NOT NULL
             THEN greatest(extract(epoch FROM (time_out - time_in)) / 3600, 0)
             ELSE 0 END)::float8 AS day_hours
         FROM days GROUP BY professor_id, shift_date
       ), weekly AS (
         SELECT professor_id, sum(day_hours)::float8 AS rendered_hours
         FROM daily GROUP BY professor_id
       )
       SELECT p.id::text AS professor_id, p.employee_id,
         concat_ws(' ', p.firstname, p.lastname) AS professor_name, p.department,
         pol.required_weekly_hours::float8 AS required_weekly_hours,
         COALESCE(w.rendered_hours, 0)::float8 AS rendered_hours,
         s.weekday, calendar.day::date::text AS schedule_date,
         to_char(s.expected_start, 'HH24:MI') AS expected_start,
         to_char(s.expected_end, 'HH24:MI') AS expected_end,
         s.grace_minutes, d.time_in, d.time_out,
         COALESCE(d.has_missing_time_in, false) AS has_missing_time_in,
         COALESCE(d.has_missing_time_out, false) AS has_missing_time_out,
         COALESCE(d.day_hours, 0)::float8 AS day_hours
       FROM user_professors p
       LEFT JOIN professor_attendance_policies pol ON pol.professor_id = p.id
       LEFT JOIN weekly w ON w.professor_id = p.id
       LEFT JOIN professor_attendance_schedules s ON s.professor_id = p.id
       LEFT JOIN LATERAL generate_series($1::date, $2::date, INTERVAL '1 day')
         AS calendar(day) ON s.weekday = extract(dow FROM calendar.day)::int
       LEFT JOIN daily d ON d.professor_id = p.id AND d.shift_date = calendar.day::date
       ORDER BY p.lastname, p.firstname, s.weekday`,
      [weekStart, weekEnd],
    );

    const now = manilaDateAndTime();
    const professors = new Map<
      string,
      {
        professorId: string;
        employeeId: string;
        name: string;
        department: string | null;
        requiredWeeklyHours: number | null;
        renderedHours: number;
        remainingHours: number | null;
        compliant: boolean | null;
        days: AttendanceWeekDay[];
      }
    >();

    for (const row of result.rows) {
      const required =
        row.required_weekly_hours == null
          ? null
          : Number(row.required_weekly_hours);
      const rendered = Number(row.rendered_hours);
      let professor = professors.get(row.professor_id);
      if (!professor) {
        professor = {
          professorId: row.professor_id,
          employeeId: row.employee_id,
          name: row.professor_name,
          department: row.department,
          requiredWeeklyHours: required,
          renderedHours: rendered,
          remainingHours:
            required == null ? null : Math.max(0, required - rendered),
          compliant: weeklyHoursCompliance(
            rendered,
            required,
            weekEnd,
            now.date,
          ),
          days: [],
        };
        professors.set(row.professor_id, professor);
      }
      if (
        row.schedule_date &&
        row.expected_start &&
        row.expected_end &&
        row.grace_minutes != null
      ) {
        const result = attendanceDayStatus(
          row.schedule_date,
          row.expected_start,
          row.expected_end,
          row.grace_minutes,
          row.time_in?.slice(0, 5) ?? null,
          row.time_out?.slice(0, 5) ?? null,
          now,
          row.has_missing_time_in,
          row.has_missing_time_out,
        );
        professor.days.push({
          date: row.schedule_date,
          expectedStart: row.expected_start,
          expectedEnd: row.expected_end,
          graceMinutes: row.grace_minutes,
          timeIn: row.time_in?.slice(0, 5) ?? null,
          timeOut: row.time_out?.slice(0, 5) ?? null,
          renderedHours: Number(row.day_hours ?? 0),
          status: result.status,
          issues: result.issues,
        });
      }
    }

    return {
      weekStart,
      weekEnd,
      professors: [...professors.values()],
    };
  }

  private async checkAttendanceAlerts() {
    if (this.attendanceCheckRunning) return;
    this.attendanceCheckRunning = true;
    try {
      const now = manilaDateAndTime();
      const currentWeek = mondayOf(now.date);
      const previousWeek = addDays(currentWeek, -7);
      const recipients = await this.database.getClient().query<{ id: string }>(
        `SELECT s.id::text AS id
           FROM user_staffs s
           JOIN staff_roles r ON r.name = s.position
           WHERE (upper(r.name) = 'HR' OR upper(COALESCE(r.code, '')) = 'HR')
             AND r.is_active AND NOT s.is_banned`,
      );
      if (recipients.rows.length) {
        this.warnedNoHrRecipients = false;
      } else if (!this.warnedNoHrRecipients) {
        this.logger.warn(
          'Attendance alerts are being recorded, but no active HR staff can receive them.',
        );
        this.warnedNoHrRecipients = true;
      }

      const reports = await Promise.all([
        this.attendanceWeek(previousWeek),
        this.attendanceWeek(currentWeek),
      ]);
      for (const report of reports) {
        for (const professor of report.professors) {
          for (const day of professor.days) {
            const issueTypes: Record<AttendanceIssue, string> = {
              'Missing time-in': 'missing_time_in',
              'Missing time-out': 'missing_time_out',
              'Late arrival': 'late_arrival',
              'Early departure': 'early_departure',
            };
            for (const issue of day.issues) {
              const alertType = issueTypes[issue];
              if (!alertType) continue;
              await this.recordAttendanceAlert(
                professor.professorId,
                day.date,
                alertType,
                {
                  issue,
                  expectedStart: day.expectedStart,
                  expectedEnd: day.expectedEnd,
                  timeIn: day.timeIn,
                  timeOut: day.timeOut,
                },
                `Attendance alert: ${issue}`,
                `${professor.name} — ${issue.toLowerCase()} on ${day.date}. Expected ${day.expectedStart}–${day.expectedEnd}; recorded ${day.timeIn ?? 'no time-in'}–${day.timeOut ?? 'no time-out'}.`,
                recipients.rows.map((recipient) => recipient.id),
              );
            }
          }
        }
      }

      const completedWeek = reports[0];
      for (const professor of completedWeek.professors) {
        if (
          professor.requiredWeeklyHours == null ||
          professor.compliant !== false
        ) {
          continue;
        }
        await this.recordAttendanceAlert(
          professor.professorId,
          completedWeek.weekStart,
          'insufficient_weekly_hours',
          {
            weekStart: completedWeek.weekStart,
            weekEnd: completedWeek.weekEnd,
            renderedHours: professor.renderedHours,
            requiredWeeklyHours: professor.requiredWeeklyHours,
          },
          'Attendance alert: Insufficient weekly hours',
          `${professor.name} rendered ${professor.renderedHours.toFixed(1)} of ${professor.requiredWeeklyHours} required hours for ${completedWeek.weekStart}–${completedWeek.weekEnd}.`,
          recipients.rows.map((recipient) => recipient.id),
        );
      }
    } finally {
      this.attendanceCheckRunning = false;
    }
  }

  private async recordAttendanceAlert(
    professorId: string,
    attendanceDate: string,
    alertType: string,
    details: Record<string, unknown>,
    title: string,
    description: string,
    recipients: string[],
  ) {
    const db = this.database.getClient();
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO attendance_monitoring_alerts
         (professor_id, attendance_date, alert_type, details)
       VALUES ($1, $2::date, $3, $4::jsonb)
       ON CONFLICT (professor_id, attendance_date, alert_type)
       DO NOTHING
       RETURNING id::text AS id`,
      [professorId, attendanceDate, alertType, JSON.stringify(details)],
    );
    const existing = inserted.rows[0]
      ? null
      : await db.query<{ id: string }>(
          `SELECT id::text AS id FROM attendance_monitoring_alerts
           WHERE professor_id = $1 AND attendance_date = $2::date AND alert_type = $3`,
          [professorId, attendanceDate, alertType],
        );
    const alertId = inserted.rows[0]?.id ?? existing?.rows[0]?.id;
    if (!alertId) {
      throw new Error('Attendance alert could not be persisted.');
    }
    for (const staffId of recipients) {
      await this.notifications.createAttendanceAlertNotification(
        staffId,
        alertId,
        title,
        description,
      );
    }
    if (
      alertType === 'missing_time_in' ||
      alertType === 'missing_time_out' ||
      alertType === 'missing_both'
    ) {
      await this.notifications.createProfessorAttendanceAlertNotification(
        professorId,
        alertId,
        title,
        description,
      );
    }
  }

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
