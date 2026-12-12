
import { Pool } from 'pg';

export default async function createDocumentFormatIdentifierModel(
  client: Pool,
) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS document_format_identifiers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      fields TEXT[] DEFAULT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )`,
  );
}
