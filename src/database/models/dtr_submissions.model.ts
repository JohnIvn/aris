import { Pool } from 'pg';

export default async function createDtrSubmissionsModel(client: Pool) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS dtr_submissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      professor_id UUID NOT NULL REFERENCES user_professors(id) ON DELETE CASCADE,
      period_start DATE NOT NULL,
      period_end DATE NOT NULL,
      approval_stage VARCHAR NOT NULL DEFAULT 'DTR-AP-STG-1',
      status VARCHAR NOT NULL DEFAULT 'pending',
      remarks TEXT,
      attachment_name VARCHAR,
      submitted_at TIMESTAMP NOT NULL DEFAULT NOW(),
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (professor_id, period_start, period_end)
    );

    CREATE TABLE IF NOT EXISTS dtr_submission_entries (
      submission_id UUID NOT NULL REFERENCES dtr_submissions(id) ON DELETE CASCADE,
      dtr_id UUID NOT NULL REFERENCES dtr(id) ON DELETE CASCADE,
      PRIMARY KEY (submission_id, dtr_id)
    );

    UPDATE dtr_submissions
       SET approval_stage = REPLACE(approval_stage, 'AR-AP-STG-', 'DTR-AP-STG-')
     WHERE approval_stage LIKE 'AR-AP-STG-%';

    ALTER TABLE dtr_submissions
      ADD COLUMN IF NOT EXISTS workflow_snapshot JSONB,
      ADD COLUMN IF NOT EXISTS current_stage TEXT,
      ADD COLUMN IF NOT EXISTS punch_days JSONB NOT NULL DEFAULT '[]',
      ADD COLUMN IF NOT EXISTS export_file JSONB;

    CREATE OR REPLACE VIEW dtr_submission_days AS
      SELECT e.submission_id, d.id, d.professor_id, d.shift_date, d.time_in, d.time_out,
             d.total_hours, d.created_at, d.updated_at, false AS from_punches
        FROM dtr_submission_entries e JOIN dtr d ON d.id = e.dtr_id
      UNION ALL
      SELECT s.id, s.id, s.professor_id, p.shift_date, p.time_in, p.time_out,
             p.total_hours, s.created_at, s.updated_at, true
        FROM dtr_submissions s
        CROSS JOIN LATERAL jsonb_to_recordset(s.punch_days) AS p(
          shift_date date, time_in time, time_out time, total_hours numeric
        );
  `);
}
