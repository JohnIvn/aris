import { Pool } from 'pg';

export async function createProfessorAllocations(client: Pool) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS professor_allocations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      professor_id UUID NOT NULL REFERENCES user_professors(id) ON DELETE RESTRICT,
      course_id UUID NOT NULL REFERENCES curriculum_courses(id) ON DELETE RESTRICT,
      program_id UUID NOT NULL REFERENCES programs(id) ON DELETE RESTRICT,
      year_level SMALLINT NOT NULL CHECK (year_level BETWEEN 1 AND 4),
      section TEXT NOT NULL CHECK (section IN ('A', 'B', 'C', 'D')),
      academic_year TEXT NOT NULL CHECK (academic_year ~ '^[0-9]{4}-[0-9]{4}$'),
      semester TEXT NOT NULL CHECK (semester IN ('1st', '2nd', 'Summer')),
      day_of_week TEXT[] NOT NULL CHECK (
        cardinality(day_of_week) > 0
        AND day_of_week <@ ARRAY['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']::TEXT[]
      ),
      start_time TIME NOT NULL,
      end_time TIME NOT NULL CHECK (end_time > start_time),
      room TEXT,
      created_by UUID REFERENCES user_admins(id) ON DELETE RESTRICT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      import_batch_id UUID,
      CONSTRAINT uq_professor_allocation_section
        UNIQUE (course_id, year_level, section, academic_year, semester)
    );

    CREATE INDEX IF NOT EXISTS idx_professor_allocations_professor
      ON professor_allocations (professor_id);
    CREATE INDEX IF NOT EXISTS idx_professor_allocations_academic_term
      ON professor_allocations (academic_year, semester);
    CREATE INDEX IF NOT EXISTS idx_professor_allocations_import_batch
      ON professor_allocations (import_batch_id);
    CREATE INDEX IF NOT EXISTS idx_professor_allocations_program_course
      ON professor_allocations (program_id, course_id);

    CREATE TABLE IF NOT EXISTS academic_terms (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      academic_year TEXT NOT NULL CHECK (academic_year ~ '^[0-9]{4}-[0-9]{4}$'),
      semester TEXT NOT NULL CHECK (semester IN ('1st', '2nd', 'Summer')),
      start_date DATE NOT NULL,
      end_date DATE NOT NULL CHECK (end_date >= start_date),
      updated_by UUID REFERENCES user_admins(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_academic_terms_year_sem UNIQUE (academic_year, semester)
    );
  `);
}
