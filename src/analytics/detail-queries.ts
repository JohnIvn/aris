export function detailQueries(
  faculty: string,
  latestAr: string,
  dtrDays: string,
  dutyIntervals: string,
) {
  return new Map<string, string>([
    [
      'submission-timeliness',
      `WITH filings AS (
      SELECT user_id, 'AR' AS kind, min(created_at)::date AS first_date FROM accomplishment_reports
      WHERE period_start=$1 AND period_end=$2 GROUP BY user_id
      UNION ALL SELECT professor_id,'DTR',min(created_at)::date FROM dtr_submissions
      WHERE period_start=$1 AND period_end=$2 GROUP BY professor_id)
      SELECT ${faculty} AS "Faculty", p.employee_id AS "Employee ID", p.department AS "Department", k.kind AS "Document",
        f.first_date::text AS "First filed", c.deadline::text AS "Deadline",
        CASE WHEN f.first_date IS NULL THEN 'Outstanding' WHEN f.first_date <= c.deadline THEN 'On time' ELSE 'Late' END AS "Timing",
        CASE WHEN f.first_date IS NOT NULL THEN greatest(0, f.first_date-c.deadline) END AS "Days late"
      FROM analytics_cutoffs c JOIN user_professors p ON p.id=ANY(c.faculty_ids)
      CROSS JOIN (VALUES ('AR'),('DTR')) k(kind) LEFT JOIN filings f ON f.user_id=p.id AND f.kind=k.kind
      WHERE c.period_start=$1 ORDER BY 1,4`,
    ],
    [
      'payroll-handoff',
      `WITH ar AS (${latestAr}) SELECT ${faculty} AS "Faculty",p.department AS "Department",
      ar.id::text AS "Report ID", ar.reviewed_at::date::text AS "Final approval",
      ar.payroll_handoff_at::date::text AS "Payroll receipt",
      CASE WHEN ar.payroll_handoff_at IS NULL THEN 'Awaiting receipt' ELSE 'Received' END AS "Handoff",
      coalesce(ar.payroll_handoff_at::date,current_date)-ar.reviewed_at::date AS "Days"
      FROM ar JOIN user_professors p ON p.id=ar.user_id WHERE ar.submission_status='approved' ORDER BY 6,7 DESC`,
    ],
    [
      'attendance-history',
      `WITH days AS (${dtrDays}), checked AS (
      SELECT *,max(time_out) OVER (PARTITION BY professor_id,shift_date ORDER BY time_in,time_out
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prior_end FROM days)
      SELECT ${faculty} AS "Faculty",p.employee_id AS "Employee ID",p.department AS "Department",
        count(DISTINCT shift_date)::int AS "Recorded days",
        count(DISTINCT shift_date) FILTER (WHERE time_in IS NULL OR time_out IS NULL OR time_in < prior_end)::int AS "Affected days",
        count(DISTINCT shift_date) FILTER (WHERE time_in IS NULL)::int AS "Missing in days",
        count(DISTINCT shift_date) FILTER (WHERE time_out IS NULL)::int AS "Missing out days",
        count(DISTINCT shift_date) FILTER (WHERE time_in < prior_end)::int AS "Overlap days"
      FROM checked JOIN user_professors p ON p.id=professor_id GROUP BY p.id ORDER BY 5 DESC,1`,
    ],
    [
      'scheduled-classes',
      `WITH ar AS (${latestAr}), dates AS (
      SELECT date::date AS day FROM generate_series($1::date,least($2::date,(now() AT TIME ZONE 'Asia/Manila')::date), interval '1 day') date)
      SELECT dates.day::text AS "Date", ${faculty} AS "Faculty",p.department AS "Department",c.code AS "Course",p.employee_id AS "Employee ID",
        concat_ws(' ',pr.code,a.year_level,a.section) AS "Class", s.start_time::text AS "Scheduled start",
        s.end_time::text AS "Scheduled end",CASE WHEN EXISTS (SELECT 1 FROM ar JOIN report_entries e ON e.report_id=ar.id
          WHERE ar.user_id=a.professor_id AND e.class_date=dates.day AND upper(trim(e.code))=upper(trim(c.code))
          AND upper(trim(e.program))=upper(trim(pr.code)) AND e.year=a.year_level
          AND regexp_replace(upper(e.section),'[^A-Z0-9]','','g') IN (upper(a.section),
            regexp_replace(upper(pr.code || a.year_level || a.section),'[^A-Z0-9]','','g')))
        THEN 'Documented' ELSE 'No AR entry found' END AS "Coverage"
      FROM dates JOIN allocation_schedules s ON s.day_of_week=to_char(dates.day,'FMDay')
      JOIN professor_allocations a ON a.id=s.allocation_id
      JOIN curriculum_courses c ON c.id=a.course_id JOIN programs pr ON pr.id=a.program_id JOIN user_professors p ON p.id=a.professor_id
      WHERE a.academic_year=$3 AND a.semester=$4 ORDER BY 1,2,6`,
    ],
    [
      'reconciliation',
      `WITH ar AS (${latestAr}), classes AS (
      SELECT e.*,ar.user_id FROM ar JOIN report_entries e ON e.report_id=ar.id WHERE e.class_date BETWEEN $1 AND $2
    ), intervals AS (
      SELECT professor_id,shift_date AS day,time_in AS start_at,time_out AS end_at FROM (${dutyIntervals}) duty
    ), coverage AS (
      SELECT professor_id,day,range_agg(CASE WHEN end_at>start_at THEN tsrange(day+start_at,day+end_at,'[)') END) AS spans,
        bool_or(start_at IS NULL OR end_at IS NULL OR end_at<=start_at) AS incomplete,
        string_agg(concat_ws(' - ',start_at,end_at),', ' ORDER BY start_at) AS times FROM intervals GROUP BY professor_id,day)
      SELECT e.class_date::text AS "Date",${faculty} AS "Faculty",p.department AS "Department",e.course AS "Course",
        e.shift_start::text AS "Class start",e.shift_end::text AS "Class end",v.times AS "Duty intervals",
        CASE WHEN e.shift_end<=e.shift_start THEN 'Insufficient punch data'
          WHEN v.spans @> tsrange(e.class_date+e.shift_start,e.class_date+e.shift_end,'[)') THEN 'Fully covered'
          WHEN v.incomplete OR v.spans IS NULL THEN 'Insufficient punch data'
          WHEN v.spans && tsmultirange(tsrange(e.class_date+e.shift_start,e.class_date+e.shift_end,'[)')) THEN 'Partially covered'
          ELSE 'Outside recorded time' END AS "Reconciliation"
      FROM classes e JOIN user_professors p ON p.id=e.user_id LEFT JOIN coverage v ON v.professor_id=e.user_id AND v.day=e.class_date ORDER BY 1,2,5`,
    ],
    [
      'review-history',
      `WITH events AS (
      SELECT *, lead(event) OVER w AS next_event,lead(happened_at) OVER w AS next_time,
        bool_or(event='Filed') OVER (PARTITION BY kind,document_id) AS from_filing,
        bool_or(event='Returned') OVER (PARTITION BY kind,document_id) AS ever_returned
      FROM report_review_events WHERE period_start=$1 AND period_start <= $2 WINDOW w AS (PARTITION BY kind,document_id ORDER BY id))
      SELECT ${faculty} AS "Faculty",p.department AS "Department",kind AS "Document",document_id::text AS "Document ID",
        event AS "Event",stage AS "Stage",reason AS "Return reason",happened_at::date::text AS "Date",
        CASE WHEN event='Returned' AND next_event='Resubmitted' THEN next_time::date-happened_at::date END AS "Correction days",
        CASE WHEN event='Approved' AND from_filing THEN CASE WHEN ever_returned THEN 'After return' ELSE 'First pass' END END AS "Approval path"
      FROM events JOIN user_professors p ON p.id=professor_id ORDER BY happened_at DESC,events.id DESC`,
    ],
  ]);
}
