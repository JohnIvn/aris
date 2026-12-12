BEGIN;

DROP INDEX IF EXISTS idx_professor_allocations_room_term;
ALTER TABLE professor_allocations DROP COLUMN IF EXISTS class_type;
DROP TYPE IF EXISTS professor_allocation_class_type;

COMMIT;
