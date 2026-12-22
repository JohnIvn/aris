export function planningQueries(faculty: string, latestAr: string) {
  const assignments = `SELECT a.id,a.professor_id,a.course_id,c.code,c.title,
    concat_ws(' ',pr.code,a.year_level,a.section) AS class
    FROM professor_allocations a JOIN curriculum_courses c ON c.id=a.course_id
    JOIN programs pr ON pr.id=a.program_id WHERE a.academic_year=$3 AND a.semester=$4`;
  const dates = `SELECT day::date FROM generate_series($1::date,$2::date,interval '1 day') day`;
  return new Map<string, string>([
    [
      'faculty-load',
      `WITH assignments AS (${assignments}), dates AS (${dates}),ar AS (${latestAr}),
      loads AS (SELECT a.professor_id,count(DISTINCT a.id) AS sections,count(DISTINCT a.course_id) AS courses,
        sum(extract(epoch FROM s.end_time-s.start_time)/3600) AS weekly,
        sum(extract(epoch FROM s.end_time-s.start_time)/3600*(SELECT count(*) FROM dates WHERE to_char(day,'FMDay')=s.day_of_week)) AS scheduled
        FROM assignments a LEFT JOIN allocation_schedules s ON s.allocation_id=a.id GROUP BY a.professor_id),
      submitted AS (SELECT ar.user_id,sum(e.shift_hours) AS hours FROM ar JOIN report_entries e ON e.report_id=ar.id
        WHERE e.class_date BETWEEN $1 AND $2 GROUP BY ar.user_id)
      SELECT ${faculty} AS "Faculty",p.employee_id AS "Employee ID",p.department AS "Department",coalesce(l.sections,0)::int AS "Sections",
        coalesce(l.courses,0)::int AS "Distinct courses",round(coalesce(l.weekly,0),2) AS "Weekly hours",
        t.weekly_hours AS "Weekly target",round(coalesce(l.scheduled,0),2) AS "Scheduled cutoff hours",
        coalesce(r.hours,0) AS "AR cutoff hours",CASE WHEN t.weekly_hours IS NULL THEN 'Target unset'
        WHEN l.weekly>t.weekly_hours THEN 'Above target' WHEN l.weekly=t.weekly_hours THEN 'At target' ELSE 'Below target' END AS "Load"
      FROM user_professors p LEFT JOIN loads l ON l.professor_id=p.id LEFT JOIN submitted r ON r.user_id=p.id
      LEFT JOIN faculty_load_targets t ON t.professor_id=p.id AND t.academic_year=$3 AND t.semester=$4
      WHERE p.created_at::date<=$2 OR l.professor_id IS NOT NULL OR r.user_id IS NOT NULL ORDER BY 6 DESC,1`,
    ],
    [
      'meeting-conflicts',
      `WITH assignments AS (${assignments}), dates AS (${dates}),
      sessions AS (SELECT a.*,d.day,d.day+s.start_time AS starts,d.day+s.end_time AS ends
        FROM assignments a JOIN allocation_schedules s ON s.allocation_id=a.id JOIN dates d ON to_char(d.day,'FMDay')=s.day_of_week),
      meetings AS (SELECT m.*,m.meeting_date+m.start_time AS starts,m.meeting_date+m.end_time+
        CASE WHEN m.end_time<m.start_time THEN interval '1 day' ELSE interval '0' END AS ends
        FROM meeting_records m WHERE m.meeting_date BETWEEN $1::date-1 AND $2 AND m.status::text NOT IN ('cancelled','canceled'))
      SELECT s.day::text AS "Date",${faculty} AS "Faculty",p.employee_id AS "Employee ID",p.department AS "Department",
        m.id AS "Meeting ID",m.name AS "Meeting",coalesce(m.meeting_purpose,'Unclassified') AS "Purpose",
        s.id AS "Allocation ID",s.code AS "Course",s.class AS "Section",greatest(m.starts,s.starts)::time::text AS "Overlap start",
        least(m.ends,s.ends)::time::text AS "Overlap end",
        round(extract(epoch FROM least(m.ends,s.ends)-greatest(m.starts,s.starts))/60,2) AS "Overlap minutes"
      FROM sessions s JOIN meetings m ON m.professor_id=s.professor_id AND m.starts<s.ends AND m.ends>s.starts AND m.ends>m.starts
        AND m.teaching_allocation_id IS DISTINCT FROM s.id JOIN user_professors p ON p.id=s.professor_id ORDER BY 1,2,11`,
    ],
    [
      'weekly-throughput',
      `WITH limits AS (SELECT greatest($1::date,(SELECT min(happened_at)::date FROM report_review_events)) AS start,
        least($2::date,current_date) AS finish WHERE EXISTS(SELECT 1 FROM report_review_events)),
      weeks AS (SELECT greatest(w::date,l.start) AS start,least(w::date+6,l.finish) AS finish FROM limits l
        CROSS JOIN LATERAL generate_series(date_trunc('week',l.start),l.finish,interval '1 week') w WHERE l.start<=l.finish),
      pending AS (SELECT user_id AS faculty,'AR' AS kind FROM accomplishment_reports WHERE submission_status='pending'
        UNION ALL SELECT professor_id,'DTR' FROM dtr_submissions WHERE status='pending'),
      balances AS (SELECT coalesce(p.department,'Unassigned department') AS dept,kind,count(*) AS balance FROM pending
        JOIN user_professors p ON p.id=faculty GROUP BY 1,2),
      changes AS (SELECT coalesce(p.department,'Unassigned department') AS dept,e.kind,e.happened_at::date AS day,
        count(*) FILTER(WHERE event IN ('Filed','Resubmitted')) AS entered,count(*) FILTER(WHERE event IN ('Approved','Returned')) AS exited
        FROM report_review_events e JOIN user_professors p ON p.id=e.professor_id
        WHERE happened_at >= $1::date GROUP BY 1,2,3),
      cohorts AS (SELECT dept,kind FROM balances UNION SELECT dept,kind FROM changes)
      SELECT w.start::text AS "Week starting",w.finish::text AS "Through",c.dept AS "Department",c.kind AS "Document",
        coalesce(sum(entered) FILTER(WHERE day BETWEEN w.start AND w.finish),0)::int AS "Entered",
        coalesce(sum(exited) FILTER(WHERE day BETWEEN w.start AND w.finish),0)::int AS "Exited",
        (coalesce(b.balance,0)-coalesce(sum(entered-exited) FILTER(WHERE day>w.finish),0))::int AS "Closing backlog"
      FROM cohorts c CROSS JOIN weeks w LEFT JOIN balances b USING(dept,kind) LEFT JOIN changes e USING(dept,kind)
      GROUP BY w.start,w.finish,c.dept,c.kind,b.balance ORDER BY 1,3,4`,
    ],
    [
      'activity-mix',
      `WITH ar AS (SELECT DISTINCT ON (user_id,period_start) * FROM accomplishment_reports
        WHERE period_start >= $3::date AND period_start <= $1::date AND period_end <= $2::date
        ORDER BY user_id, period_start, submitted_at DESC NULLS LAST,created_at DESC,id DESC), items AS (
      SELECT report_id,class_date AS day,'Teaching' AS category,sum(shift_hours) AS hours FROM report_entries
      WHERE class_date BETWEEN $3 AND $2 GROUP BY 1,2
      UNION ALL SELECT report_id,activity_date,category,hours FROM faculty_report_activities WHERE activity_date BETWEEN $3 AND $2)
      SELECT ${faculty} AS "Faculty",p.employee_id AS "Employee ID",p.department AS "Department",i.day::text AS "Date",
        ar.period_start::text AS "Cutoff",i.category AS "Activity",i.hours AS "Reported hours" FROM ar JOIN items i ON i.report_id=ar.id
        JOIN user_professors p ON p.id=ar.user_id ORDER BY 1,4,5`,
    ],
    [
      'absence-coverage',
      `SELECT d.duty_date::text AS "Date",${faculty} AS "Faculty",p.employee_id AS "Employee ID",p.department AS "Department",
      d.scheduled_hours AS "Scheduled hours",d.leave_hours AS "Approved leave hours",d.other_absence_hours AS "Other confirmed absence",
      d.leave_hours+d.other_absence_hours AS "Absent hours" FROM confirmed_duty_days d JOIN user_professors p ON p.id=d.professor_id
      WHERE duty_date BETWEEN $1 AND $2 ORDER BY 1,2`,
    ],
    [
      'section-demand',
      `WITH assignments AS (${assignments}) SELECT a.id AS "Allocation ID",a.code AS "Course",a.class AS "Section",
      (SELECT string_agg(concat_ws(' ',sc.day_of_week,sc.start_time::text || '-' || sc.end_time::text),', ' ORDER BY sc.day_of_week)
       FROM allocation_schedules sc WHERE sc.allocation_id=a.id) AS "Timetable",
      ${faculty} AS "Faculty",p.department AS "Department",s.enrollment AS "Enrollment",s.seats AS "Seats",s.waitlist AS "Waitlist",
      round(100.0*s.enrollment/s.seats,1) AS "Fill (%)",CASE WHEN s.seats IS NULL THEN 'No snapshot' WHEN s.enrollment>=s.seats
        THEN 'At or above capacity' ELSE 'Seats available' END AS "Capacity"
      FROM assignments a JOIN user_professors p ON p.id=a.professor_id LEFT JOIN section_demand_snapshots s ON s.allocation_id=a.id
        AND s.cutoff=$1::date WHERE $2::date >= $1::date ORDER BY a.code,a.class`,
    ],
  ]);
}
