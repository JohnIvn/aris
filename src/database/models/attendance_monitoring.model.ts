import { Pool } from 'pg';

export async function createAttendanceMonitoringModel(client: Pool) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS professor_attendance_policies (
      professor_id UUID PRIMARY KEY REFERENCES user_professors(id) ON DELETE CASCADE,
      required_weekly_hours NUMERIC(5,2) NOT NULL
        CHECK (required_weekly_hours > 0 AND required_weekly_hours <= 168),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS professor_attendance_schedules (
      professor_id UUID NOT NULL REFERENCES professor_attendance_policies(professor_id) ON DELETE CASCADE,
      weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
      expected_start TIME NOT NULL,
      expected_end TIME NOT NULL CHECK (expected_end > expected_start),
      grace_minutes SMALLINT NOT NULL DEFAULT 0 CHECK (grace_minutes BETWEEN 0 AND 120),
      PRIMARY KEY (professor_id, weekday)
    );

    CREATE TABLE IF NOT EXISTS attendance_monitoring_alerts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      professor_id UUID NOT NULL REFERENCES user_professors(id) ON DELETE CASCADE,
      attendance_date DATE NOT NULL,
      alert_type TEXT NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (professor_id, attendance_date, alert_type)
    );

    ALTER TABLE user_notifications
      ADD COLUMN IF NOT EXISTS attendance_alert_id UUID
      REFERENCES attendance_monitoring_alerts(id) ON DELETE CASCADE;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_alert_notification
      ON user_notifications (staff_id, attendance_alert_id)
      WHERE type = 'attendance_alert' AND attendance_alert_id IS NOT NULL;
  `);
}
