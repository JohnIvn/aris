import { Injectable, Logger } from '@nestjs/common';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { MultipartFile } from '@fastify/multipart';
import type { UserSession } from '../lib/data/interfaces';
import { DatabaseService } from '../database/database.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';

const AR_FORMAT_BUCKET = process.env.SUPABASE_AR_FORMAT_BUCKET ?? 'ar_format';
const AR_FORMAT_MAIN_FILE_KEY = 'ar_format_main_file';
const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

@Injectable()
export class ReportsBucketService {
  private readonly logger = new Logger(ReportsBucketService.name);

  constructor(private readonly databaseService: DatabaseService) {}

  private get db() {
    return this.databaseService.getClient();
  }

  private getSupabase(): SupabaseClient {
    const url = process.env.SUPABASE_URL ?? process.env.DATABASE_REST_URL;
    const key =
      process.env.SUPABASE_SERVICE_ROLE_KEY ??
      process.env.DATABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
      throw new Error(
        'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured',
      );
    }
    return createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }

  private async ensureBucket(supabase: SupabaseClient) {
    const { data: buckets, error: listError } =
      await supabase.storage.listBuckets();
    if (listError)
      throw new Error(
        `Unable to inspect storage buckets: ${listError.message}`,
      );
    if (buckets?.some((bucket) => bucket.name === AR_FORMAT_BUCKET)) return;

    const { error: createError } = await supabase.storage.createBucket(
      AR_FORMAT_BUCKET,
      {
        public: false,
        fileSizeLimit: '20MB',
      },
    );
    if (createError && !/already exists/i.test(createError.message)) {
      throw new Error(
        `Unable to create AR Format bucket: ${createError.message}`,
      );
    }
  }

  private async designateMain(userId: string, name: string) {
    await this.db.query(
      `INSERT INTO system_settings
             (setting_key, setting_value, data_type, category, description, updated_by)
           VALUES ($3, $1, 'string', 'system', 'The AR Format file downloaded by clients', $2)
           ON CONFLICT (setting_key) DO UPDATE
             SET setting_value = EXCLUDED.setting_value,
                 updated_by = EXCLUDED.updated_by,
                 updated_at = NOW()`,
      [name, userId, AR_FORMAT_MAIN_FILE_KEY],
    );
  }

  async listFiles() {
    try {
      const supabase = this.getSupabase();
      await this.ensureBucket(supabase);
      const { data, error } = await supabase.storage
        .from(AR_FORMAT_BUCKET)
        .list('', {
          limit: 100,
          sortBy: { column: 'updated_at', order: 'desc' },
        });
      if (error)
        throw new Error(`Unable to list AR Format files: ${error.message}`);
      const mainFileResult = await this.db.query<{ setting_value: string }>(
        `SELECT setting_value FROM system_settings
         WHERE setting_key = $1 LIMIT 1`,
        [AR_FORMAT_MAIN_FILE_KEY],
      );
      const mainFile = mainFileResult.rows[0]?.setting_value ?? null;

      return data.map((file) => ({
        id: file.id,
        name: file.name,
        is_main: file.name === mainFile,
        size: file.metadata?.size ? Number(file.metadata.size) : null,
        mimetype: file.metadata?.mimetype ?? null,
        created_at: file.created_at,
        updated_at: file.updated_at,
      }));
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : 'Unable to list AR Format files',
        500,
      );
    }
  }

  async getMainFile() {
    try {
      const mainFileResult = await this.db.query<{ setting_value: string }>(
        `SELECT setting_value FROM system_settings
         WHERE setting_key = $1 LIMIT 1`,
        [AR_FORMAT_MAIN_FILE_KEY],
      );
      const mainFile = mainFileResult.rows[0]?.setting_value;
      if (!mainFile) {
        return this.invalid('No main AR Format file has been designated', 404);
      }

      return this.getFile(mainFile);
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : 'Unable to download main AR Format file',
        500,
      );
    }
  }

  async getFile(name: string | undefined) {
    try {
      if (!name || name.includes('/') || name.includes('\\')) {
        return this.invalid('A valid AR Format filename is required');
      }

      const supabase = this.getSupabase();
      await this.ensureBucket(supabase);
      const { data, error } = await supabase.storage
        .from(AR_FORMAT_BUCKET)
        .download(name);
      if (error)
        throw new Error(`Unable to download AR Format file: ${error.message}`);

      const content = Buffer.from(await data.arrayBuffer()).toString('base64');
      return { name, content };
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : 'Unable to download AR Format file',
        500,
      );
    }
  }

  async setMainFile(user: UserSession, name: string | undefined) {
    try {
      if (!name || name.includes('/') || name.includes('\\')) {
        return this.invalid('A valid AR Format filename is required');
      }

      const supabase = this.getSupabase();
      await this.ensureBucket(supabase);
      const { data: files, error: listError } = await supabase.storage
        .from(AR_FORMAT_BUCKET)
        .list('', { limit: 100 });
      if (listError)
        throw new Error(
          `Unable to verify AR Format file: ${listError.message}`,
        );
      if (!files.some((file) => file.name === name)) {
        return this.invalid('The selected AR Format file does not exist', 404);
      }

      await this.designateMain(user.id, name);

      return SuccessHandler('Main AR Format file updated successfully', 200, {
        name,
      });
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : 'Unable to set main AR Format file',
        500,
      );
    }
  }

  async uploadFile(user: UserSession, file: MultipartFile, setMain = false) {
    try {
      if (!file.filename.toLowerCase().endsWith('.docx')) {
        return this.invalid('Only Word (.docx) files are supported');
      }

      const supabase = this.getSupabase();
      await this.ensureBucket(supabase);
      const safeName = file.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      const objectPath = `${Date.now()}-${safeName}`;
      const { error } = await supabase.storage
        .from(AR_FORMAT_BUCKET)
        .upload(objectPath, await file.toBuffer(), {
          contentType: DOCX_MIME,
          upsert: false,
        });
      if (error) throw new Error(`AR Format upload failed: ${error.message}`);

      if (setMain) await this.designateMain(user.id, objectPath);

      return SuccessHandler('AR Format file uploaded successfully', 201, {
        name: objectPath,
        is_main: setMain,
      });
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error ? error.message : 'AR Format upload failed',
        500,
      );
    }
  }

  async deleteFile(name: string | undefined) {
    try {
      if (!name || name.includes('/') || name.includes('\\')) {
        return this.invalid('A valid AR Format filename is required');
      }

      const supabase = this.getSupabase();
      await this.ensureBucket(supabase);
      const { data: files, error: listError } = await supabase.storage
        .from(AR_FORMAT_BUCKET)
        .list('', { limit: 100 });
      if (listError)
        throw new Error(
          `Unable to verify AR Format file: ${listError.message}`,
        );
      if (!files.some((file) => file.name === name)) {
        return this.invalid('The selected AR Format file does not exist', 404);
      }

      const { error: removeError } = await supabase.storage
        .from(AR_FORMAT_BUCKET)
        .remove([name]);
      if (removeError)
        throw new Error(
          `Unable to delete AR Format file: ${removeError.message}`,
        );

      // If the deleted file was the designated main file, clear the designation
      await this.db.query(
        `DELETE FROM system_settings
         WHERE setting_key = $1 AND setting_value = $2`,
        [AR_FORMAT_MAIN_FILE_KEY, name],
      );

      return SuccessHandler('AR Format file deleted successfully', 200, {
        name,
      });
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : 'Unable to delete AR Format file',
        500,
      );
    }
  }

  invalid(message: string, status = 400) {
    return ErrorHandler(message, status);
  }
}
