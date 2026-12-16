import { Pool } from 'pg';

export async function createAnalyticsRecords(db: Pool) {
  await db.query(`
    ALTER TABLE accomplishment_reports ADD COLUMN IF NOT EXISTS payroll_handoff_at timestamp;
    CREATE TABLE IF NOT EXISTS analytics_cutoffs (
      period_start date PRIMARY KEY, deadline date NOT NULL, faculty_ids uuid[] NOT NULL
    );
    CREATE TABLE IF NOT EXISTS report_review_events (
      id bigserial PRIMARY KEY, kind text NOT NULL, document_id uuid NOT NULL,
      professor_id uuid NOT NULL, period_start date NOT NULL, event text NOT NULL,
      stage text, reason text, happened_at timestamp NOT NULL DEFAULT localtimestamp
    );
    CREATE INDEX IF NOT EXISTS report_review_period ON report_review_events(period_start, kind, document_id, id);
    CREATE OR REPLACE FUNCTION record_report_review_event() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      current_row jsonb := to_jsonb(NEW);
      previous_row jsonb := to_jsonb(OLD);
      status_key text := TG_ARGV[1];
      current_status text := lower(current_row->>status_key);
      previous_status text := lower(previous_row->>status_key);
      operation text;
    BEGIN
      IF TG_OP = 'INSERT' THEN operation := 'Filed';
      ELSIF previous_status IS DISTINCT FROM current_status THEN
        IF current_status IN ('disapproved','returned','declined','rejected') THEN operation := 'Returned';
        ELSIF current_status = 'approved' THEN operation := 'Approved';
        ELSIF current_status = 'pending' AND previous_status IN ('disapproved','returned','declined','rejected') THEN operation := 'Resubmitted';
        END IF;
      END IF;
      IF operation IS NOT NULL THEN
        INSERT INTO report_review_events(kind, document_id, professor_id, period_start, event, stage, reason)
        VALUES (TG_ARGV[0], NEW.id, (current_row->>TG_ARGV[2])::uuid, NEW.period_start, operation,
          coalesce(previous_row->>'current_stage', current_row->>'current_stage', previous_row->>'approval_stage'),
          CASE WHEN operation = 'Returned' THEN nullif(trim(NEW.remarks),'') END);
      END IF;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE FUNCTION reset_payroll_handoff() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      NEW.payroll_handoff_at := NULL;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE TRIGGER reset_ar_handoff BEFORE UPDATE OF submission_status ON accomplishment_reports
      FOR EACH ROW WHEN (OLD.submission_status='approved' AND NEW.submission_status IS DISTINCT FROM OLD.submission_status)
      EXECUTE FUNCTION reset_payroll_handoff();
    CREATE OR REPLACE TRIGGER analytics_ar_events AFTER INSERT OR UPDATE OF submission_status ON accomplishment_reports
      FOR EACH ROW EXECUTE FUNCTION record_report_review_event('AR','submission_status','user_id');
    CREATE OR REPLACE TRIGGER analytics_dtr_events AFTER INSERT OR UPDATE OF status ON dtr_submissions
      FOR EACH ROW EXECUTE FUNCTION record_report_review_event('DTR','status','professor_id');
  `);
}
