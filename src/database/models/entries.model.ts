import { Pool } from 'pg';

export default async function createReportEntries(client: Pool) {
  await client.query(
    `
    CREATE TABLE IF NOT EXISTS report_entries (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        report_id UUID NOT NULL REFERENCES accomplishment_reports(id) ON DELETE CASCADE,
        course TEXT NOT NULL,
        code TEXT NOT NULL,
        program TEXT NOT NULL,
        year INT NOT NULL,
        section TEXT NOT NULL,
        units INT NOT NULL,
        day TEXT NOT NULL,
        shift_hours NUMERIC(10, 2) NOT NULL,
        shift_start TIME NOT NULL,
        shift_end TIME NOT NULL,
        campus campuses NOT NULL,
        class_date DATE,
        topics TEXT NOT NULL,
        description TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
    );
    ALTER TABLE report_entries ALTER COLUMN class_date DROP NOT NULL;
    `,
  );
}
