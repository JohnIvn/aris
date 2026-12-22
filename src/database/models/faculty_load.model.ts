import { Pool } from 'pg';

export default async function createFacultyLoadSchedulesModel(client: Pool) {
  await client.query(`
        CREATE TABLE IF NOT EXISTS faculty_load_data (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        professor_id UUID REFERENCES user_professors(id) ON DELETE CASCADE,

        subject_code VARCHAR(30) NOT NULL,
        description TEXT NOT NULL,
        units SMALLINT NOT NULL CHECK (units > 0),

        year_section VARCHAR(50) NOT NULL,
        course VARCHAR(50) NOT NULL,

        days TEXT[] NOT NULL,
        times TEXT[] NOT NULL,

        room VARCHAR(50),
        college VARCHAR(100),
        campus VARCHAR(100),

        mode VARCHAR(30) NOT NULL
            CHECK (mode IN ('F2f', 'Online')),

        is_active BOOLEAN NOT NULL DEFAULT TRUE,

        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE OR REPLACE FUNCTION update_faculty_load_data_timestamp()
    RETURNS TRIGGER AS $$
    BEGIN
        NEW.updated_at = NOW();
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER trg_faculty_load_data_updated_at
    BEFORE UPDATE ON faculty_load_data
    FOR EACH ROW
    EXECUTE FUNCTION update_faculty_load_data_timestamp();

    CREATE INDEX idx_faculty_load_data_active
    ON faculty_load_data (is_active);

    CREATE INDEX idx_faculty_load_data_subject
    ON faculty_load_data (subject_code);

    CREATE INDEX idx_faculty_load_data_section
    ON faculty_load_data (year_section);
`);
}
