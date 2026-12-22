import { Pool } from 'pg';

export async function createPasswordResets(db: Pool) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS password_resets (
      role user_role NOT NULL,
      user_id UUID NOT NULL,
      code_hash TEXT NOT NULL,
      issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (role, user_id)
    );
    ALTER TABLE password_resets ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
  `);
}
