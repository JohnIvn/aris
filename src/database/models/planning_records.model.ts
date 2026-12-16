import { Pool } from 'pg';

export async function createPlanningRecords(db: Pool) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS faculty_load_targets (
      professor_id uuid REFERENCES user_professors(id) ON DELETE CASCADE,
      academic_year text, semester text, weekly_hours numeric NOT NULL CHECK(weekly_hours>0),
      PRIMARY KEY(professor_id,academic_year,semester)
    );
    ALTER TABLE meeting_records ADD COLUMN IF NOT EXISTS meeting_purpose text,
      ADD COLUMN IF NOT EXISTS teaching_allocation_id uuid REFERENCES professor_allocations(id) ON DELETE SET NULL;
    CREATE TABLE IF NOT EXISTS faculty_report_activities (
      report_id uuid REFERENCES accomplishment_reports(id) ON DELETE CASCADE, activity_date date,
      category text, hours numeric NOT NULL CHECK(hours>0 AND hours<=24),
      PRIMARY KEY(report_id,activity_date,category)
    );
    CREATE TABLE IF NOT EXISTS confirmed_duty_days (
      professor_id uuid REFERENCES user_professors(id) ON DELETE CASCADE, duty_date date,
      scheduled_hours numeric NOT NULL CHECK(scheduled_hours>0 AND scheduled_hours<=24),
      leave_hours numeric NOT NULL CHECK(leave_hours>=0), other_absence_hours numeric NOT NULL CHECK(other_absence_hours>=0),
      CHECK(leave_hours+other_absence_hours<=scheduled_hours), PRIMARY KEY(professor_id,duty_date)
    );
    CREATE TABLE IF NOT EXISTS section_demand_snapshots (
      allocation_id uuid REFERENCES professor_allocations(id) ON DELETE CASCADE, cutoff date,
      enrollment int NOT NULL CHECK(enrollment>=0), seats int NOT NULL CHECK(seats>0),
      waitlist int NOT NULL CHECK(waitlist>=0), PRIMARY KEY(allocation_id,cutoff)
    );
  `);
}
