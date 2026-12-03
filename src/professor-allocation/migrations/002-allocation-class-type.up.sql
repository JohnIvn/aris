BEGIN;

DO $$
BEGIN
  CREATE TYPE professor_allocation_class_type AS ENUM ('Online', 'Hybrid', 'F2F');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE professor_allocations
  ADD COLUMN IF NOT EXISTS class_type professor_allocation_class_type
  NOT NULL DEFAULT 'F2F';

UPDATE professor_allocations
   SET class_type = 'F2F'
 WHERE class_type IS NULL;

UPDATE professor_allocations
   SET room = UPPER(REGEXP_REPLACE(TRIM(room), '\s+', ' ', 'g'))
 WHERE room IS NOT NULL;

ALTER TABLE professor_allocations
  ALTER COLUMN class_type SET DEFAULT 'F2F',
  ALTER COLUMN class_type SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_professor_allocations_room_term
  ON professor_allocations(academic_year, semester, room)
  WHERE class_type <> 'Online' AND room IS NOT NULL;

COMMIT;
