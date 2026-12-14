SELECT user_id, period_start, period_end, COUNT(*)
FROM accomplishment_reports
WHERE LOWER(submission_status) NOT IN ('rejected', 'returned', 'disapproved', 'declined')
GROUP BY user_id, period_start, period_end
HAVING COUNT(*) > 1;
