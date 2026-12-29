import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { MultipartFile } from '@fastify/multipart';
import type { UserSession } from '../lib/data/interfaces';
import { DatabaseService } from '../database/database.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';

export enum BucketFormat {
  AR = 'ar',
  DTR = 'dtr',
}

const FORMATS: Record<
  BucketFormat,
  { bucket: string; label: string; mainKey: string }
> = {
  [BucketFormat.AR]: {
    bucket: process.env.SUPABASE_AR_FORMAT_BUCKET ?? 'ar_format',
    label: 'AR Format',
    mainKey: 'ar_format_main_file',
  },
  [BucketFormat.DTR]: {
    bucket: process.env.SUPABASE_DTR_FORMAT_BUCKET ?? 'dtr_format',
    label: 'DTR Format',
    mainKey: 'dtr_format_main_file',
  },
};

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

  private async ensureBucket(supabase: SupabaseClient, format: BucketFormat) {
    const { bucket: name, label } = FORMATS[format];
    const { data: buckets, error: listError } =
      await supabase.storage.listBuckets();
    if (listError)
      throw new Error(
        `Unable to inspect storage buckets: ${listError.message}`,
      );
    if (buckets?.some((bucket) => bucket.name === name)) return;

    const { error: createError } = await supabase.storage.createBucket(name, {
      public: false,
      fileSizeLimit: '20MB',
    });
    if (createError && !/already exists/i.test(createError.message)) {
      throw new Error(
        `Unable to create ${label} bucket: ${createError.message}`,
      );
    }
  }

  private async designateMain(
    userId: string,
    format: BucketFormat,
    name: string,
  ) {
    const { label, mainKey } = FORMATS[format];
    await this.db.query(
      `INSERT INTO system_settings
             (setting_key, setting_value, data_type, category, description, updated_by)
           VALUES ($3, $1, 'string', 'system', $4, $2)
           ON CONFLICT (setting_key) DO UPDATE
             SET setting_value = EXCLUDED.setting_value,
                 updated_by = EXCLUDED.updated_by,
                 updated_at = NOW()`,
      [name, userId, mainKey, `The ${label} file downloaded by clients`],
    );
  }

  async listFiles(format: BucketFormat) {
    const { bucket, label, mainKey } = FORMATS[format];
    try {
      const supabase = this.getSupabase();
      await this.ensureBucket(supabase, format);
      const { data, error } = await supabase.storage.from(bucket).list('', {
        limit: 100,
        sortBy: { column: 'updated_at', order: 'desc' },
      });
      if (error)
        throw new Error(`Unable to list ${label} files: ${error.message}`);
      const mainFileResult = await this.db.query<{ setting_value: string }>(
        `SELECT setting_value FROM system_settings
         WHERE setting_key = $1 LIMIT 1`,
        [mainKey],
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
          : `Unable to list ${label} files`,
        500,
      );
    }
  }

  async getMainFile(format: BucketFormat) {
    const { label, mainKey } = FORMATS[format];
    try {
      const mainFileResult = await this.db.query<{ setting_value: string }>(
        `SELECT setting_value FROM system_settings
         WHERE setting_key = $1 LIMIT 1`,
        [mainKey],
      );
      const mainFile = mainFileResult.rows[0]?.setting_value;
      if (!mainFile) {
        return this.invalid(`No main ${label} file has been designated`, 404);
      }

      return this.getFile(format, mainFile);
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : `Unable to download main ${label} file`,
        500,
      );
    }
  }

  async getFile(format: BucketFormat, name: string | undefined) {
    const { bucket, label } = FORMATS[format];
    try {
      if (!name || name.includes('/') || name.includes('\\')) {
        return this.invalid(`A valid ${label} filename is required`);
      }

      const supabase = this.getSupabase();
      await this.ensureBucket(supabase, format);
      const { data, error } = await supabase.storage
        .from(bucket)
        .download(name);
      if (error)
        throw new Error(`Unable to download ${label} file: ${error.message}`);

      const content = Buffer.from(await data.arrayBuffer()).toString('base64');
      return { name, content };
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : `Unable to download ${label} file`,
        500,
      );
    }
  }

  async getFileBytes(
    format: BucketFormat,
    name: string | undefined,
  ): Promise<Buffer> {
    const { bucket, label } = FORMATS[format];
    if (!name || name.includes('/') || name.includes('\\')) {
      throw new BadRequestException(`A valid ${label} filename is required`);
    }

    const supabase = this.getSupabase();
    await this.ensureBucket(supabase, format);
    const { data, error } = await supabase.storage.from(bucket).download(name);
    if (error) {
      if (/not found/i.test(error.message)) {
        throw new NotFoundException(`${label} file was not found`);
      }
      this.logger.error(`Unable to download ${label} file: ${error.message}`);
      throw new InternalServerErrorException(
        `Unable to download ${label} file`,
      );
    }

    return Buffer.from(await data.arrayBuffer());
  }

  async setMainFile(
    user: UserSession,
    format: BucketFormat,
    name: string | undefined,
  ) {
    const { bucket, label } = FORMATS[format];
    try {
      if (!name || name.includes('/') || name.includes('\\')) {
        return this.invalid(`A valid ${label} filename is required`);
      }

      const supabase = this.getSupabase();
      await this.ensureBucket(supabase, format);
      const { data: files, error: listError } = await supabase.storage
        .from(bucket)
        .list('', { limit: 100 });
      if (listError)
        throw new Error(`Unable to verify ${label} file: ${listError.message}`);
      if (!files.some((file) => file.name === name)) {
        return this.invalid(`The selected ${label} file does not exist`, 404);
      }

      await this.designateMain(user.id, format, name);

      return SuccessHandler(`Main ${label} file updated successfully`, 200, {
        name,
      });
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : `Unable to set main ${label} file`,
        500,
      );
    }
  }

  async uploadFile(
    user: UserSession,
    format: BucketFormat,
    file: MultipartFile,
    setMain = false,
  ) {
    const { bucket, label } = FORMATS[format];
    try {
      if (!file.filename.toLowerCase().endsWith('.docx')) {
        return this.invalid('Only Word (.docx) files are supported');
      }

      const supabase = this.getSupabase();
      await this.ensureBucket(supabase, format);
      const safeName = file.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      const objectPath = `${Date.now()}-${safeName}`;
      const { error } = await supabase.storage
        .from(bucket)
        .upload(objectPath, await file.toBuffer(), {
          contentType: DOCX_MIME,
          upsert: false,
        });
      if (error) throw new Error(`${label} upload failed: ${error.message}`);

      if (setMain) await this.designateMain(user.id, format, objectPath);

      return SuccessHandler(`${label} file uploaded successfully`, 201, {
        name: objectPath,
        is_main: setMain,
      });
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error ? error.message : `${label} upload failed`,
        500,
      );
    }
  }

  async deleteFile(format: BucketFormat, name: string | undefined) {
    const { bucket, label, mainKey } = FORMATS[format];
    try {
      if (!name || name.includes('/') || name.includes('\\')) {
        return this.invalid(`A valid ${label} filename is required`);
      }

      const supabase = this.getSupabase();
      await this.ensureBucket(supabase, format);
      const { data: files, error: listError } = await supabase.storage
        .from(bucket)
        .list('', { limit: 100 });
      if (listError)
        throw new Error(`Unable to verify ${label} file: ${listError.message}`);
      if (!files.some((file) => file.name === name)) {
        return this.invalid(`The selected ${label} file does not exist`, 404);
      }

      const { error: removeError } = await supabase.storage
        .from(bucket)
        .remove([name]);
      if (removeError)
        throw new Error(
          `Unable to delete ${label} file: ${removeError.message}`,
        );

      // If the deleted file was the designated main file, clear the designation
      await this.db.query(
        `DELETE FROM system_settings
         WHERE setting_key = $1 AND setting_value = $2`,
        [mainKey, name],
      );

      return SuccessHandler(`${label} file deleted successfully`, 200, {
        name,
      });
    } catch (error) {
      this.logger.error(error);
      return this.invalid(
        error instanceof Error
          ? error.message
          : `Unable to delete ${label} file`,
        500,
      );
    }
  }

  invalid(message: string, status = 400) {
    return ErrorHandler(message, status);
  }
}
