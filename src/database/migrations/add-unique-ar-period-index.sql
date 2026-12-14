CREATE UNIQUE INDEX IF NOT EXISTS idx_accomplishment_reports_active_half_period
ON accomplishment_reports (user_id, period_start, period_end)
WHERE LOWER(submission_status) NOT IN ('rejected', 'returned', 'disapproved', 'declined');
DROP INDEX IF EXISTS uq_ar_user_period_active;
