BEGIN;

ALTER TABLE professor_allocations
  ADD COLUMN IF NOT EXISTS course_units INTEGER;

UPDATE professor_allocations allocation
   SET course_units = course.units
  FROM curriculum_courses course
 WHERE course.id = allocation.course_id
   AND allocation.course_units IS NULL;

ALTER TABLE professor_allocations
  ALTER COLUMN course_units SET NOT NULL,
  ALTER COLUMN day_of_week DROP NOT NULL,
  ALTER COLUMN start_time DROP NOT NULL,
  ALTER COLUMN end_time DROP NOT NULL;

CREATE TABLE IF NOT EXISTS allocation_schedules (
  allocation_id UUID NOT NULL
    REFERENCES professor_allocations(id) ON DELETE CASCADE,
  day_of_week TEXT NOT NULL CHECK (day_of_week IN (
    'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'
  )),
  start_time TIME NOT NULL CHECK (start_time >= TIME '07:00'),
  end_time TIME NOT NULL CHECK (
    end_time > start_time AND end_time <= TIME '21:00'
  ),
  hours SMALLINT NOT NULL CHECK (hours BETWEEN 1 AND 3),
  schedule_order SMALLINT NOT NULL CHECK (schedule_order BETWEEN 1 AND 2),
  PRIMARY KEY (allocation_id, day_of_week),
  UNIQUE (allocation_id, schedule_order)
);

INSERT INTO allocation_schedules (
  allocation_id, day_of_week, start_time, end_time, hours, schedule_order
)
SELECT allocation.id,
       legacy.day_of_week,
       allocation.start_time,
       allocation.start_time + (duration.hours * INTERVAL '1 hour'),
       duration.hours,
       legacy.ordinality::SMALLINT
  FROM professor_allocations allocation
  JOIN curriculum_courses course ON course.id = allocation.course_id
  CROSS JOIN LATERAL UNNEST(allocation.day_of_week) WITH ORDINALITY
    AS legacy(day_of_week, ordinality)
  CROSS JOIN LATERAL (
    SELECT CASE
             WHEN course.units <= 3 THEN course.units
             WHEN legacy.ordinality = 1 THEN 3
             ELSE course.units - 3
           END AS hours
  ) duration
 WHERE course.units BETWEEN 1 AND 6
   AND CARDINALITY(allocation.day_of_week) =
       CASE WHEN course.units <= 3 THEN 1 ELSE 2 END
   AND allocation.start_time >= TIME '07:00'
   AND allocation.start_time + (duration.hours * INTERVAL '1 hour') <= TIME '21:00'
   AND NOT EXISTS (
     SELECT 1
       FROM allocation_schedules existing
      WHERE existing.allocation_id = allocation.id
   )
ON CONFLICT (allocation_id, day_of_week) DO NOTHING;

ALTER TABLE professor_allocations
  DROP CONSTRAINT IF EXISTS uq_professor_allocation_section;

ALTER TABLE professor_allocations
  ADD CONSTRAINT uq_professor_allocation_section
  UNIQUE (program_id, course_id, year_level, section, academic_year, semester);

CREATE INDEX IF NOT EXISTS idx_professor_allocations_professor_id
  ON professor_allocations(professor_id);
CREATE INDEX IF NOT EXISTS idx_professor_allocations_academic_term
  ON professor_allocations(academic_year, semester);
CREATE INDEX IF NOT EXISTS idx_professor_allocations_import_batch
  ON professor_allocations(import_batch_id);

COMMIT;
