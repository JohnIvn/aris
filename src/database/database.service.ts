import { createPlanningRecords } from './models/planning_records.model';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { createAnalyticsRecords } from './models/analytics_records.model';
import { Pool, PoolClient } from 'pg';
import * as dotenv from 'dotenv';
import chalk from 'chalk';
import { createEnumTypes } from './models/enums.model';
import { createStaffRoles } from './models/staff_roles.model';
import { createUserProfessors } from './models/user_professor.model';
import { createUserStaffs } from './models/user_staff.model';
import { createUserAdmins } from './models/user_admin.model';
import { createUserLogs } from './models/user_logs.model';
import { createAdminLogs } from './models/admin_logs.model';
import { createSessions } from './models/sessions.model';
import { createPasswordResets } from './models/password_resets.model';
import createReports from './models/reports.model';
import { createPayrollLogs } from './models/payroll_logs.model';
import { createPayrollModel } from './models/payroll.model';
import { createSystemSettings } from './models/system_settings.model';
import { createLoginAttempts } from './models/login_attempts.model';
import { createApprovalStages } from './models/approval_stages.model';
import { createAnnouncements } from './models/announcements.model';
import { createSystemLogs } from './models/system_logs.model';
import { createSupportChannels } from './models/support_channels.model';
import { createSupportTickets } from './models/support_tickets.model';
import { createBackups } from './models/backups.model';
import { createRestoreLogs } from './models/restore_logs.model';
import { createMeetingRecords } from './models/meeting_records.model';
import { createMeetingLogs } from './models/meeting_logs.model';
import createReportEntries from './models/entries.model';
import createDtrSubmissionsModel from './models/dtr_submissions.model';
import { createUserPreferences } from './models/user_preferences.model';
import { createHardwareEvents } from './models/hardware_events.model';
import { createSoftwareMonitoring } from './models/software_monitoring.model';
import { createUserNotifications } from './models/user_notifications.model';
import { createCurriculumModel } from './models/curriculum.model';
import { createDirectMessages } from './models/direct_messages.model';
import createDtrBiometricsModel from './models/dtr_biometrics.model';
import createAuthenticatorModel from './models/authenticators.model';
import createBiometricsTransactions from './models/biometrics_transactions.model';
import createUserIdBiometricsModel from './models/user_id_biometrics.model';
import createDocumentFormatIdentifierModel from './models/document_format_identifier.model';
import { createAttendanceMonitoringModel } from './models/attendance_monitoring.model';
import { createProfessorAllocations } from './models/professor_allocations.model';
import { requestEgressContext } from '../system-monitoring/request-egress-context';

dotenv.config();

console.log(chalk.bgBlue.black('[SERVICE] Database service loaded'));

@Injectable()
export class DatabaseService implements OnModuleInit {
  private pool: Pool;
  private connectionString: string;

  constructor() {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      console.error(
        chalk.red.bold('DATABASE_URL is not defined in environment variables'),
      );
      throw new Error('DATABASE_URL is missing');
    }

    this.connectionString = connectionString;

    this.pool = new Pool({
      connectionString,
      ssl:
        process.env.NODE_ENV === 'production'
          ? {
              rejectUnauthorized:
                process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
            }
          : false,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      statement_timeout: 10000,
    });

    this.pool.on('connect', (client) => this.trackQueryResults(client));
    this.pool.on('error', (error) => {
      console.error(chalk.red.bold('[DATABASE POOL ERROR]'), error.message);
    });

    console.log(chalk.blueBright('Database client initialized.'));
  }

  async onModuleInit() {
    console.log(chalk.yellow('Connecting to the database...'));

    try {
      await this.pool.query('SELECT 1');
      console.log(chalk.green('Connected to the database!'));

      const dbUrl = (() => {
        try {
          const url = new URL(this.connectionString);
          return `${url.protocol}//${url.hostname}:${url.port}${url.pathname}`;
        } catch {
          return 'database';
        }
      })();
      console.log(chalk.blueBright(`Connected to ${dbUrl}`));

      console.log(chalk.cyan('Creating tables...'));

      await createEnumTypes(this.pool);
      await createStaffRoles(this.pool);
      await createUserProfessors(this.pool);
      await createUserStaffs(this.pool);
      await createUserAdmins(this.pool);
      await createUserLogs(this.pool);
      await createAdminLogs(this.pool);
      await createSessions(this.pool);
      await createPasswordResets(this.pool);
      await createApprovalStages(this.pool);
      await createReports(this.pool);
      await createReportEntries(this.pool);
      await createPayrollLogs(this.pool);
      await createPayrollModel(this.pool);
      await createSystemSettings(this.pool);
      await createLoginAttempts(this.pool);
      await createAnnouncements(this.pool);
      await createSystemLogs(this.pool);
      await createSupportChannels(this.pool);
      await createSupportTickets(this.pool);
      await createBackups(this.pool);
      await createRestoreLogs(this.pool);
      await createMeetingRecords(this.pool);
      await createMeetingLogs(this.pool);
      await createHardwareEvents(this.pool);
      await createSoftwareMonitoring(this.pool);
      await createAuthenticatorModel(this.pool);
      await createDtrBiometricsModel(this.pool);
      await createDtrSubmissionsModel(this.pool);
      await createAnalyticsRecords(this.pool);
      await createUserPreferences(this.pool);
      await createUserNotifications(this.pool);
      await createAttendanceMonitoringModel(this.pool);
      await createCurriculumModel(this.pool);
      await createProfessorAllocations(this.pool);
      await createPlanningRecords(this.pool);
      await createDirectMessages(this.pool);
      await createBiometricsTransactions(this.pool);
      await createUserIdBiometricsModel(this.pool);
      await createDocumentFormatIdentifierModel(this.pool);
      await this.pool.query(`
        ALTER TABLE user_admins ADD COLUMN IF NOT EXISTS phone TEXT;
        ALTER TABLE user_professors ADD COLUMN IF NOT EXISTS phone TEXT;
        ALTER TABLE user_staffs ADD COLUMN IF NOT EXISTS phone TEXT;
        ALTER TABLE user_admins ADD COLUMN IF NOT EXISTS address TEXT;
        ALTER TABLE user_professors ADD COLUMN IF NOT EXISTS address TEXT;
        ALTER TABLE user_staffs ADD COLUMN IF NOT EXISTS address TEXT;

        CREATE OR REPLACE FUNCTION check_cross_role_unique_email_and_username()
        RETURNS TRIGGER AS $$
        DECLARE
          v_conflict RECORD;
          v_tbl TEXT;
          v_tables TEXT[] := ARRAY['user_admins', 'user_professors', 'user_staffs'];
        BEGIN
          IF NEW.email IS NOT NULL THEN
            NEW.email := LOWER(TRIM(NEW.email));
          END IF;
          IF NEW.username IS NOT NULL THEN
            NEW.username := TRIM(NEW.username);
          END IF;

          FOREACH v_tbl IN ARRAY v_tables LOOP
            IF NEW.email IS NOT NULL THEN
              EXECUTE format('SELECT id FROM %I WHERE LOWER(email) = $1 AND id <> $2 LIMIT 1', v_tbl)
              INTO v_conflict
              USING NEW.email, COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);
              IF v_conflict IS NOT NULL THEN
                RAISE EXCEPTION 'Email "%" is already in use by another user', NEW.email
                  USING ERRCODE = 'unique_violation';
              END IF;
            END IF;

            IF NEW.username IS NOT NULL THEN
              EXECUTE format('SELECT id FROM %I WHERE LOWER(username) = LOWER($1) AND id <> $2 LIMIT 1', v_tbl)
              INTO v_conflict
              USING NEW.username, COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);
              IF v_conflict IS NOT NULL THEN
                RAISE EXCEPTION 'Username "%" is already in use by another user', NEW.username
                  USING ERRCODE = 'unique_violation';
              END IF;
            END IF;
          END LOOP;

          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;

        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_unique_user_admins') THEN
            CREATE TRIGGER trg_unique_user_admins
            BEFORE INSERT OR UPDATE OF email, username ON user_admins
            FOR EACH ROW EXECUTE FUNCTION check_cross_role_unique_email_and_username();
          END IF;

          IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_unique_user_professors') THEN
            CREATE TRIGGER trg_unique_user_professors
            BEFORE INSERT OR UPDATE OF email, username ON user_professors
            FOR EACH ROW EXECUTE FUNCTION check_cross_role_unique_email_and_username();
          END IF;

          IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_unique_user_staffs') THEN
            CREATE TRIGGER trg_unique_user_staffs
            BEFORE INSERT OR UPDATE OF email, username ON user_staffs
            FOR EACH ROW EXECUTE FUNCTION check_cross_role_unique_email_and_username();
          END IF;
        END $$;
      `);
      console.log(chalk.bgGreen.black('[SUPABASE] All tables are ready!'));
    } catch (error) {
      console.error(
        chalk.red.bold('Failed to initialize database:'),
        error instanceof Error ? error.message : error,
      );
      throw error;
    }
  }

  getClient(): Pool {
    return this.pool;
  }

  private trackQueryResults(client: PoolClient) {
    client.query = new Proxy(client.query.bind(client), {
      apply: (target, thisArg, args) => {
        let callbackIndex = -1;
        for (let index = args.length - 1; index >= 0; index--) {
          if (typeof args[index] === 'function') {
            callbackIndex = index;
            break;
          }
        }

        if (callbackIndex >= 0) {
          const callback = args[callbackIndex];
          args[callbackIndex] = (...callbackArgs: unknown[]) => {
            if (!callbackArgs[0]) this.recordEstimatedResult(callbackArgs[1]);
            return Reflect.apply(callback, thisArg, callbackArgs);
          };
          return Reflect.apply(target, thisArg, args);
        }

        const result = Reflect.apply(target, thisArg, args);
        if (result instanceof Promise) {
          return result.then((queryResult: unknown) => {
            this.recordEstimatedResult(queryResult);
            return queryResult;
          });
        }
        return result;
      },
    });
  }

  private recordEstimatedResult(result: unknown) {
    if (
      typeof result !== 'object' ||
      result === null ||
      !('rows' in result) ||
      !Array.isArray(result.rows)
    ) {
      return;
    }

    const request = requestEgressContext.getStore();
    if (!request) return;

    request.queryCount++;
    try {
      for (const row of result.rows) {
        const serializedRow = JSON.stringify(row);
        if (serializedRow !== undefined) {
          request.estimatedResultBytes += Buffer.byteLength(serializedRow);
        }
      }
    } catch (error) {
      console.error(
        '[DATABASE EGRESS METRICS ERROR]',
        error instanceof Error ? error.message : error,
      );
    }
  }
}
