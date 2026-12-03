BEGIN;

UPDATE professor_allocations allocation
   SET day_of_week = schedule_data.days,
       start_time = schedule_data.first_start,
       end_time = schedule_data.last_end
  FROM (
    SELECT allocation_id,
           ARRAY_AGG(day_of_week ORDER BY schedule_order) AS days,
           (ARRAY_AGG(start_time ORDER BY schedule_order))[1] AS first_start,
           (ARRAY_AGG(end_time ORDER BY schedule_order))[1] AS last_end
      FROM allocation_schedules
     GROUP BY allocation_id
  ) schedule_data
 WHERE allocation.id = schedule_data.allocation_id;

DROP INDEX IF EXISTS idx_professor_allocations_professor_id;
DROP INDEX IF EXISTS idx_professor_allocations_academic_term;
DROP INDEX IF EXISTS idx_professor_allocations_import_batch;

ALTER TABLE professor_allocations
  DROP CONSTRAINT IF EXISTS uq_professor_allocation_section;

ALTER TABLE professor_allocations
  ADD CONSTRAINT uq_professor_allocation_section
  UNIQUE (course_id, year_level, section, academic_year, semester);

DROP TABLE IF EXISTS allocation_schedules;
ALTER TABLE professor_allocations DROP COLUMN IF EXISTS course_units;

COMMIT;
