import {
  BadRequestException,
  HttpException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { LoggerService } from '../logger/logger.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';
import type { UserSession } from '../lib/data/interfaces';
import { AuditService } from '../audit/audit.service';
import { ALLOCATION_CONFIG } from '../professor-allocation/allocation-rules';

export interface HistoryRecord {
  id: string;
  type: 'AR' | 'DTR';
  period: string;
  units: string;
  submitted: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Disapproved';
  stage?: string;
  currentStage?: string;
  event: string;
  record: any;
}

export interface LatestSubmission {
  type: 'AR' | 'DTR';
  period: string;
  units: string;
  reference: string;
  filed: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Disapproved';
  currentStage: string;
  currentSince: string;
}

function formatDisplayDate(d: Date | string | null): string {
  if (!d) return '—';
  const date = new Date(d);
  if (isNaN(date.getTime())) return String(d);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function getHalfMonthRange(periodText: string): {
  periodStart: string;
  periodEnd: string;
} | null {
  const match = periodText.match(/^([A-Za-z]+)\s+(\d{4})\s+(I|II)$/i);
  if (!match) return null;

  const months = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
  const monthIndex = months.indexOf(match[1].toLowerCase());
  if (monthIndex < 0) return null;

  const year = Number(match[2]);
  const half = match[3].toUpperCase();
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const month = String(monthIndex + 1).padStart(2, '0');
  return {
    periodStart: `${year}-${month}-${half === 'I' ? '01' : '16'}`,
    periodEnd: `${year}-${month}-${half === 'I' ? '15' : String(lastDay).padStart(2, '0')}`,
  };
}

function parseCampus(
  c: string | undefined,
): 'south' | 'congress' | 'camarin' | 'bagong silang' {
  const lower = (c || '').toLowerCase();
  if (lower.includes('south')) return 'south';
  if (lower.includes('camarin')) return 'camarin';
  if (lower.includes('bagong') || lower.includes('silang'))
    return 'bagong silang';
  return 'congress';
}

function parseSection(sectionValue: string): {
  program: string;
  year: number;
  section: string;
} {
  const section = sectionValue.trim();
  const match = section.match(/^(.+?)(?:\s+)(\d+)(?:[-\s]?)([A-Za-z].*)$/);
  if (match) {
    return {
      program: match[1].trim(),
      year: Number(match[2]),
      section: section,
    };
  }
  const parts = section.split(/\s+/);
  return {
    program: parts[0] || '',
    year: 1,
    section: section || '—',
  };
}

function parseSqlTime(t: string | undefined, defaultVal: string): string {
  if (!t) return defaultVal;
  try {
    const clean = t.trim().toUpperCase();
    const isPM = clean.includes('PM');
    const isAM = clean.includes('AM');
    const numPart = clean.replace(/[APM\s]/g, '');
    const [hStr, mStr] = numPart.split(':');
    let h = parseInt(hStr, 10);
    const m = parseInt(mStr || '0', 10);
    if (isNaN(h)) return defaultVal;
    if (isPM && h < 12) h += 12;
    if (isAM && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
  } catch {
    return defaultVal;
  }
}

@Injectable()
export class ProfessorSubmissionsService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly loggerService: LoggerService,
    private readonly auditService: AuditService,
  ) {}

  private get client() {
    return this.databaseService.getClient();
  }

  private async resolveProfessor(
    user?: UserSession,
    emailQuery?: string,
    nameQuery?: string,
    empIdQuery?: string,
  ) {
    const targetEmail = user?.email || emailQuery || null;
    const targetId = user?.id || null;

    if (targetId) {
      const res = await this.client.query(
        'SELECT * FROM user_professors WHERE id = $1 LIMIT 1',
        [targetId],
      );
      if (res.rows.length > 0) return res.rows[0];
    }

    if (targetEmail) {
      const res = await this.client.query(
        'SELECT * FROM user_professors WHERE LOWER(email) = LOWER($1) LIMIT 1',
        [targetEmail],
      );
      if (res.rows.length > 0) return res.rows[0];
    }

    if (empIdQuery) {
      const res = await this.client.query(
        'SELECT * FROM user_professors WHERE employee_id = $1 OR employee_id = $2 LIMIT 1',
        [empIdQuery, `PROF-${empIdQuery}`],
      );
      if (res.rows.length > 0) return res.rows[0];
    }

    if (nameQuery && nameQuery.trim()) {
      const cleanName = nameQuery
        .replace(/^(Dr\.|Prof\.|Mr\.|Ms\.|Mrs\.)\s*/i, '')
        .trim();
      const res = await this.client.query(
        "SELECT * FROM user_professors WHERE LOWER(firstname || ' ' || lastname) LIKE LOWER($1) OR LOWER(lastname) LIKE LOWER($2) LIMIT 1",
        [`%${cleanName}%`, `%${cleanName}%`],
      );
      if (res.rows.length > 0) return res.rows[0];
    }

    // Default to first professor in database if no user specified
    const fallback = await this.client.query(
      'SELECT * FROM user_professors ORDER BY created_at ASC LIMIT 1',
    );
    return fallback.rows[0] || null;
  }

  async createAccomplishmentReport(user: UserSession | undefined, data: any) {
    if (data.type === 'DTR' || data.recordType?.includes('DTR')) {
      return this.createDtrSubmission(user, data);
    }
    const type = 'AR';
    const client = await this.client.connect();
    try {
      await client.query('BEGIN');
      const periodText = String(data.period || data.record?.period || '');
      const recordPayload = data.record || data;
      const rawReference: string =
        data.reference ||
        recordPayload.reference ||
        (data.id && typeof data.id === 'string' && !data.id.includes('-')
          ? data.id
          : '') ||
        '';
      let reference: string = rawReference || `${type}-${Date.now()}`;
      const period: string = data.period || 'Current Cycle';
      const periodStart = String(data.periodStart || '');
      const periodEnd = String(data.periodEnd || '');
      const hasPeriodDates =
        /^\d{4}-\d{2}-\d{2}$/.test(periodStart) &&
        /^\d{4}-\d{2}-\d{2}$/.test(periodEnd);
      const units: string = data.units || '3 courses';
      const event: string = data.event || `${type} submitted · ${period}`;
      if (!user?.id)
        throw new BadRequestException(
          'A signed-in faculty member and an AR are required.',
        );
      const identity = await client.query(
        `SELECT id, employee_id, default_campus FROM user_professors WHERE id = $1
         UNION ALL SELECT id, employee_id, NULL FROM user_staffs WHERE id = $1 LIMIT 1`,
        [user.id],
      );
      const prof = identity.rows[0];
      if (!prof)
        throw new BadRequestException('Faculty account could not be resolved.');
      const profId = prof.id;
      const employeeId = prof.employee_id;
      const facultyNo = employeeId;
      const topics = recordPayload.topics || null;
      const notes = recordPayload.notes || null;
      let stage: any;

      let reportId: string | null = null;

      // 1. Primary insert or update directly into accomplishment_reports & report_entries
      const arRange = getHalfMonthRange(periodText);
      if (!arRange && !hasPeriodDates) {
        throw new BadRequestException(
          'AR period must use Month YYYY I or Month YYYY II',
        );
      }

      const finalPeriodStart = hasPeriodDates
        ? periodStart
        : arRange!.periodStart;
      const finalPeriodEnd = hasPeriodDates ? periodEnd : arRange!.periodEnd;

      const isRevision = data.is_revision === true || data.isRevision === true;
      let existingReportId: string | undefined;
      if (isRevision) {
        const requestedId =
          data.report_id ||
          recordPayload.report_id ||
          data.id ||
          recordPayload.id;
        const target = await client.query(
          `SELECT id, workflow_snapshot, submission_payload, submission_reference
             FROM accomplishment_reports
             WHERE user_id = $1 AND period_start = $2 AND period_end = $3
               AND (id::text = $4 OR ($4 = $5 AND submission_reference = $5))
               AND lower(submission_status) IN ('returned','declined','rejected','disapproved')
             FOR UPDATE`,
          [
            profId,
            finalPeriodStart,
            finalPeriodEnd,
            requestedId || reference,
            reference,
          ],
        );
        const previous = target.rows[0];
        if (!previous)
          throw new ConflictException(
            'This report is no longer available for correction. Refresh History.',
          );
        existingReportId = previous.id;
        reference = previous.submission_reference || reference;
        recordPayload.reference = reference;
        const prior = previous.submission_payload || {};
        const stored = prior.attachmentFiles?.length
          ? prior.attachmentFiles
          : prior.attachmentFile
            ? [prior.attachmentFile]
            : [];
        if (Array.isArray(recordPayload.attachmentFiles)) {
          recordPayload.attachmentFiles = recordPayload.attachmentFiles.map(
            (file: any) => {
              if (file.content !== undefined || file.storedIndex === undefined)
                return file;
              const saved = stored[file.storedIndex];
              if (!saved || saved.name !== file.name)
                throw new ConflictException(
                  'The attachments have changed. Refresh History.',
                );
              return saved;
            },
          );
          recordPayload.attachmentFile = recordPayload.attachmentFiles.find(
            (file: any) => file.content !== undefined,
          );
        }
        // Older desktop clients send only newly uploaded bytes and a joined list of retained names.
        if (
          !Array.isArray(recordPayload.attachmentNames) &&
          recordPayload.attachment
        ) {
          const incoming = recordPayload.attachmentFiles ?? [];
          const labels = ', ' + recordPayload.attachment + ', ';
          const retained = stored.filter(
            (file: { name: string }) =>
              labels.includes(', ' + file.name + ', ') &&
              !incoming.some(
                (item: { name: string }) => item.name === file.name,
              ),
          );
          recordPayload.attachmentFiles = [...retained, ...incoming];
          recordPayload.attachmentFile = recordPayload.attachmentFiles.find(
            (file: any) => file.content !== undefined,
          );
        }
        const snapshot = previous.workflow_snapshot;
        stage = (Array.isArray(snapshot) ? snapshot : snapshot?.stages)?.[0];
      }
      let repRes;
      if (existingReportId) {
        if (!stage) {
          const stages = await client.query(
            "SELECT * FROM approval_stages WHERE document_type IN ('AR','ALL') AND is_active ORDER BY stage_order LIMIT 1",
          );
          stage = stages.rows[0] || {
            stage_key: 'AR-AP-STG-1',
            label: 'Checker',
            stage_order: 1,
          };
        }

        repRes = await client.query(
          `
            UPDATE accomplishment_reports
               SET approval_stage = $11,
                   period_start = COALESCE($9::date, period_start),
                   period_end = COALESCE($10::date, period_end),
                   submission_status = 'pending',
                   submission_reference = $2,
                   submission_event = $3,
                   submission_units = $4,
                   submission_topics = $5,
                   submission_notes = $6,
                   submission_payload = $7::jsonb,
                   submitted_at = NOW(),
                   reviewed_by = NULL,
                   reviewed_at = NULL,
                   current_stage = $12,
                   current_since = NOW(),
                   remarks = $1,
                   payroll_availability = FALSE,
                   payroll_received = FALSE,
                   payroll_received_date = NULL,
                   updated_at = NOW()
             WHERE id = $8
             RETURNING id;
            `,
          [
            'Resubmitted with corrections. Pending review.',
            reference,
            event,
            units,
            topics,
            notes,
            JSON.stringify(recordPayload),
            existingReportId,
            finalPeriodStart,
            finalPeriodEnd,
            stage.stage_key || stage.key,
            stage.label || stage.role_name,
          ],
        );
        if (repRes.rows.length > 0) {
          reportId = repRes.rows[0].id;
          await client.query(
            `DELETE FROM report_entries WHERE report_id = $1`,
            [reportId],
          );
        }
      }

      if (!reportId) {
        const arStagesRes = await client.query(
          `SELECT id, stage_key, label, role_name, stage_order, document_type, color, description, is_final
               FROM approval_stages
              WHERE is_active = TRUE AND (document_type = 'AR' OR document_type = 'ALL')
              ORDER BY stage_order ASC`,
        );
        const activeArStages =
          arStagesRes.rows.length > 0
            ? arStagesRes.rows
            : [
                {
                  stage_key: 'AR-AP-STG-1',
                  label: 'Checker',
                  role_name: 'Checker',
                  stage_order: 1,
                  color: '#3a7d4e',
                  is_final: false,
                },
                {
                  stage_key: 'AR-AP-STG-2',
                  label: 'Secretary',
                  role_name: 'Secretary',
                  stage_order: 2,
                  color: '#3f8ecc',
                  is_final: false,
                },
                {
                  stage_key: 'AR-AP-STG-3',
                  label: 'HR',
                  role_name: 'HR',
                  stage_order: 3,
                  color: '#8a63c4',
                  is_final: false,
                },
                {
                  stage_key: 'AR-AP-STG-4',
                  label: 'Accounting',
                  role_name: 'Accounting',
                  stage_order: 4,
                  color: '#d99a2b',
                  is_final: true,
                },
              ];
        stage = activeArStages[0];

        repRes = await client.query(
          `
            INSERT INTO accomplishment_reports (
              user_id, employee_id, faculty_no, period_start, period_end, approval_stage, remarks, workflow_snapshot, created_at, updated_at
            ) VALUES (
              $1, $2, $3, $5::date, $6::date, $7, $4, $8::jsonb, NOW(), NOW()
            )
            RETURNING id;
            `,
          [
            profId,
            employeeId,
            facultyNo,
            notes || 'Submitted from ARIS Desktop',
            finalPeriodStart,
            finalPeriodEnd,
            stage.stage_key,
            JSON.stringify(activeArStages),
          ],
        );
        reportId = repRes.rows[0]?.id || null;
        if (reportId) {
          await client.query(
            `UPDATE accomplishment_reports
                  SET submission_status = 'pending',
                      submission_reference = $1,
                      submission_event = $2,
                      submission_units = $3,
                      submission_topics = $4,
                      submission_notes = $5,
                      submission_payload = $6::jsonb,
                      submitted_at = NOW(),
                      current_stage = $7,
                      current_since = NOW()
                WHERE id = $8`,
            [
              reference,
              event,
              units,
              topics,
              notes,
              JSON.stringify(recordPayload),
              stage.label,
              reportId,
            ],
          );
        }
      }

      if (reportId && Array.isArray(recordPayload.tables)) {
        for (const tbl of recordPayload.tables) {
          const courseTitle = tbl.title || 'Course';
          const courseTopics = tbl.topics || recordPayload.topics || '';
          const courseTasks = tbl.tasks || recordPayload.tasks || '';
          if (Array.isArray(tbl.rows)) {
            const dates = [
              ...new Set<string>(
                String(tbl.datesHeld || tbl.meta || '')
                  .split(',')
                  .map((value) => value.trim())
                  .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)),
              ),
            ];
            const unmatchedDates = new Set(dates);
            for (const row of tbl.rows) {
              const code = String(row[0] || '').trim();
              const section = String(row[1] || '').trim();
              const sectionInfo = parseSection(section);
              const unitVal = parseInt(row[2], 10) || 0;
              const day = String(row[3] || '');
              const timeStr = String(row[4] || '');
              const campusVal = parseCampus(
                String(row[5] || '').trim() || prof.default_campus,
              );

              const days = day
                .split('|')
                .map((value) => value.trim().toUpperCase());
              const ranges = timeStr.split('|').map((value) => value.trim());
              for (const [index, scheduledDay] of days.entries()) {
                const range = ranges[index] || ranges[0];
                const [startRaw, endRaw] = range.includes('–')
                  ? range.split('–')
                  : range.includes('-')
                    ? range.split('-')
                    : [range, ''];

                const shiftStart = parseSqlTime(startRaw, '08:00:00');
                const shiftEnd = parseSqlTime(endRaw, '11:00:00');

                let calculatedHours = 3.0;
                if (shiftStart && shiftEnd) {
                  const [sh, sm] = shiftStart.split(':').map(Number);
                  const [eh, em] = shiftEnd.split(':').map(Number);
                  const diff = eh * 60 + (em || 0) - (sh * 60 + (sm || 0));
                  if (diff > 0) calculatedHours = diff / 60;
                } else if (unitVal > 0) {
                  calculatedHours = Number(unitVal);
                }

                const heldDates = dates.filter((date) => {
                  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
                  return (
                    ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][
                      weekday
                    ] === scheduledDay.slice(0, 3)
                  );
                });
                for (const classDate of dates.length ? heldDates : [null]) {
                  if (classDate) unmatchedDates.delete(classDate);
                  await client.query(
                    `
                  INSERT INTO report_entries (
                    report_id, course, code, program, year, section, units, day,
                    shift_hours, shift_start, shift_end, campus, class_date, topics, description
                  ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
                    $12, $15::date, $13, $14
                  )
                  `,
                    [
                      reportId,
                      courseTitle,
                      code,
                      sectionInfo.program,
                      sectionInfo.year,
                      sectionInfo.section,
                      unitVal,
                      scheduledDay,
                      calculatedHours,
                      shiftStart,
                      shiftEnd,
                      campusVal,
                      courseTopics,
                      courseTasks,
                      classDate,
                    ],
                  );
                }
              }
            }
            if (unmatchedDates.size > 0) {
              throw new BadRequestException(
                `${courseTitle}: add a schedule row for the class held on ${[...unmatchedDates].join(', ')} or correct the held date.`,
              );
            }
          }
        }
      }

      await client.query('COMMIT');
      return SuccessHandler(
        'Accomplishment report submitted successfully',
        201,
        {
          id: reportId || reference,
          reference,
          type,
          period,
          units,
          status: 'Pending',
          stage: stage.label || stage.role_name,
          stage_role: stage.role_name || stage.label,
          stage_key: stage.stage_key || stage.key,
          approval_stage: stage.stage_key || stage.key,
          stage_order: stage.stage_order,
          currentStage: stage.label || stage.role_name,
          submitted: formatDisplayDate(new Date()),
          event,
          record: recordPayload,
        },
      );
    } catch (error) {
      await client.query('ROLLBACK');
      console.error(
        '[ProfessorSubmissionsService] Error recording accomplishment report:',
        error,
      );
      if (error instanceof HttpException) {
        throw error;
      }
      if (
        error?.code === '23505' &&
        [
          'idx_accomplishment_reports_active_half_period',
          'uq_ar_user_period_active',
        ].includes(error?.constraint)
      ) {
        throw new ConflictException(
          'An AR for this period was already submitted.',
        );
      }
      return ErrorHandler(
        error instanceof Error
          ? error.message
          : 'Failed to record accomplishment report',
        500,
      );
    } finally {
      client.release();
    }
  }

  async createSubmission(user: UserSession | undefined, data: any) {
    return this.createAccomplishmentReport(user, data);
  }

  async createDtrSubmission(user: UserSession | undefined, data: any) {
    if (!user?.id) {
      return ErrorHandler('Authenticated professor is required', 401);
    }

    const periodStart = String(data.periodStart || '');
    const periodEnd = String(data.periodEnd || '');
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(periodStart) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)
    ) {
      return ErrorHandler('DTR period must use YYYY-MM-DD dates', 400);
    }

    const start = new Date(`${periodStart}T00:00:00Z`);
    const end = new Date(`${periodEnd}T00:00:00Z`);
    if (
      isNaN(start.getTime()) ||
      isNaN(end.getTime()) ||
      start.getUTCMonth() !== end.getUTCMonth() ||
      start.getUTCFullYear() !== end.getUTCFullYear() ||
      !(
        (start.getUTCDate() === 1 && end.getUTCDate() === 15) ||
        (start.getUTCDate() === 16 &&
          end.getUTCDate() ===
            new Date(
              Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0),
            ).getUTCDate())
      )
    ) {
      return ErrorHandler(
        'DTR submissions must use the first or second half of the month',
        400,
      );
    }

    const professor = await this.client.query(
      'SELECT id, firstname, lastname FROM user_professors WHERE id = $1 LIMIT 1',
      [user.id],
    );
    if (professor.rows.length === 0) {
      return ErrorHandler('Professor account was not found', 404);
    }

    const client = await this.client.connect();
    try {
      await client.query('BEGIN');
      const params = [user.id, periodStart, periodEnd];
      const dtr = await client.query(
        `SELECT id, shift_date::text AS day FROM dtr
          WHERE professor_id = $1 AND shift_date BETWEEN $2::date AND $3::date`,
        params,
      );
      const punches = await client.query(
        `WITH punches AS (
           SELECT id, punch_time, lower(replace(punch_state_display, ' ', '')) AS state
             FROM attendance_transactions t
            WHERE EXISTS (SELECT 1 FROM user_id_biometrics b
                           WHERE b.professor_id = $1 AND b.biometrics_emp_id = t.emp)
              AND punch_time >= $2::date AND punch_time < $3::date + 1
         ), ordered AS (
           SELECT *, lag(state) OVER day_window AS prior_state,
                  lag(punch_time) OVER day_window AS prior_time
             FROM punches
           WINDOW day_window AS (PARTITION BY punch_time::date ORDER BY punch_time, id)
         )
         SELECT punch_time::date::text AS shift_date,
                min(punch_time::time) FILTER (WHERE state IN ('checkin','timein','in','breakin','overtimein')) AS time_in,
                max(punch_time::time) FILTER (WHERE state IN ('checkout','timeout','out','breakout','overtimeout')) AS time_out,
                sum(CASE WHEN state IN ('checkout','timeout','out','breakout','overtimeout')
                          AND prior_state IN ('checkin','timein','in','breakin','overtimein')
                         THEN extract(epoch FROM punch_time - prior_time) / 3600 ELSE 0 END) AS total_hours
           FROM ordered GROUP BY punch_time::date ORDER BY punch_time::date`,
        params,
      );
      const loggedDays = new Set(dtr.rows.map((row) => row.day));
      const punchDays = punches.rows.filter(
        (row) => !loggedDays.has(row.shift_date),
      );
      if (!dtr.rows.length && !punchDays.length) {
        await client.query('ROLLBACK');
        return ErrorHandler('No DTR records exist for this period', 400);
      }

      const name =
        `${professor.rows[0].firstname || ''}${professor.rows[0].lastname || ''}`.replace(
          /\s+/g,
          '',
        );
      const exportFile = data.record?.exportFile;
      const attachmentName =
        exportFile?.name || `DTR_${name || 'Faculty'}_Logged.xlsx`;
      const dtrStagesRes = await client.query(
        `SELECT id, stage_key, label, role_name, stage_order, document_type, color, description, is_final
           FROM approval_stages
          WHERE is_active = TRUE AND (document_type = 'DTR' OR document_type = 'ALL')
          ORDER BY stage_order ASC`,
      );
      const activeDtrStages =
        dtrStagesRes.rows.length > 0
          ? dtrStagesRes.rows
          : [
              {
                stage_key: 'DTR-AP-STG-1',
                label: 'Checker',
                role_name: 'Checker',
                stage_order: 1,
                color: '#3a7d4e',
                is_final: false,
              },
              {
                stage_key: 'DTR-AP-STG-2',
                label: 'Secretary',
                role_name: 'Secretary',
                stage_order: 2,
                color: '#3f8ecc',
                is_final: false,
              },
              {
                stage_key: 'DTR-AP-STG-3',
                label: 'HR',
                role_name: 'HR',
                stage_order: 3,
                color: '#8a63c4',
                is_final: false,
              },
              {
                stage_key: 'DTR-AP-STG-4',
                label: 'Accounting',
                role_name: 'Accounting',
                stage_order: 4,
                color: '#d99a2b',
                is_final: true,
              },
            ];
      const initialDtrStage = activeDtrStages[0];

      const isRevision = data.is_revision === true;
      const values = [
        ...params,
        initialDtrStage.stage_key,
        initialDtrStage.label,
        attachmentName,
        JSON.stringify(activeDtrStages),
        JSON.stringify(punchDays),
        JSON.stringify(exportFile ?? null),
      ];
      const writeSubmission = isRevision
        ? `UPDATE dtr_submissions SET
             approval_stage = $4, current_stage = $5, status = 'pending',
             remarks = 'Resubmitted for verification.', attachment_name = $6,
             workflow_snapshot = $7::jsonb, punch_days = $8::jsonb, export_file = $9::jsonb,
             submitted_at = NOW(), updated_at = NOW()
           WHERE professor_id = $1 AND period_start = $2::date AND period_end = $3::date
             AND id::text = $10 AND status IN ('disapproved', 'rejected')`
        : `INSERT INTO dtr_submissions (
           professor_id, period_start, period_end, approval_stage, current_stage, status,
           remarks, attachment_name, workflow_snapshot, punch_days, export_file, submitted_at, updated_at
         ) VALUES ($1, $2::date, $3::date, $4, $5, 'pending',
           'Submitted for initial verification.', $6, $7::jsonb, $8::jsonb, $9::jsonb, NOW(), NOW())
         ON CONFLICT (professor_id, period_start, period_end) DO NOTHING`;
      if (isRevision) values.push(String(data.id ?? '').replace(/^dtr-/i, ''));
      const result = await client.query(
        `${writeSubmission}
         RETURNING id, period_start, period_end, approval_stage, status,
                   remarks, attachment_name, submitted_at`,
        values,
      );
      const submission = result.rows[0];
      if (!submission) {
        throw new ConflictException(
          isRevision
            ? 'This DTR is no longer available for correction. Refresh History.'
            : 'A DTR for this half-month was already submitted.',
        );
      }

      await client.query(
        'DELETE FROM dtr_submission_entries WHERE submission_id = $1',
        [submission.id],
      );
      for (const row of dtr.rows) {
        await client.query(
          `INSERT INTO dtr_submission_entries (submission_id, dtr_id)
           VALUES ($1, $2)`,
          [submission.id, row.id],
        );
      }

      await client.query('COMMIT');
      return SuccessHandler('DTR submitted for review', 201, {
        ...submission,
        entryCount: dtr.rows.length + punchDays.length,
        type: 'DTR',
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getSubmissions(
    user?: UserSession,
    emailQuery?: string,
  ): Promise<HistoryRecord[]> {
    try {
      const prof = await this.resolveProfessor(user, emailQuery);

      // Fetch audit logs directly using AuditService (same source as aris-web audit logs)
      const auditResult = await this.auditService.list({
        type: 'All',
      });
      const allAuditLogs =
        (auditResult as any)?.data?.logs || (auditResult as any)?.logs || [];

      // Map audit logs to HistoryRecord shape
      const mappedAuditRecords: HistoryRecord[] = allAuditLogs.map(
        (log: any) => {
          const stage = log.stage || 'Checker';
          let status: 'Pending' | 'Approved' | 'Rejected' | 'Disapproved' =
            'Pending';
          if (log.result === 'Approved') status = 'Approved';
          else if (log.result === 'Rejected') status = 'Rejected';
          else if (log.result === 'Disapproved') status = 'Disapproved';

          const units = log.target?.includes('·')
            ? log.target.split('·')[1].trim()
            : log.record?.tables?.length
              ? `${log.record.tables.length} courses`
              : log.type === 'DTR'
                ? '22 days'
                : '3 courses';
          const period =
            log.record?.period ||
            (log.target?.includes('·')
              ? log.target.split('·')[0].trim()
              : 'Current Cycle');
          const submitted =
            log.record?.reviewedAt || log.time || formatDisplayDate(new Date());

          return {
            id: log.id || log.record?.reference,
            type: log.type,
            period,
            units,
            submitted,
            status,
            stage,
            currentStage: stage,
            event: log.action
              ? `${log.action} · ${log.target}`
              : log.target || `${log.type} submitted`,
            record: log.record,
          };
        },
      );

      // Scope to this professor if user/email is provided
      const profEmail = (prof?.email || emailQuery || user?.email || '')
        .toLowerCase()
        .trim();
      const profName = prof
        ? `${prof.firstname} ${prof.lastname}`.toLowerCase().trim()
        : ((user as any)?.name || '').toLowerCase().trim();
      const profEmpId = (prof?.employee_id || '').toLowerCase().trim();

      const scoped = mappedAuditRecords.filter((r) => {
        const rec = r.record;
        if (!rec) return false;
        const recEmail = (rec.email || '').toLowerCase().trim();
        const recEmpId = (rec.facultyNumber || '').toLowerCase().trim();
        const recName = (rec.facultyName || '').toLowerCase().trim();

        if (profEmail && recEmail && recEmail === profEmail) return true;
        if (profEmpId && recEmpId && recEmpId === profEmpId) return true;
        if (
          profName &&
          recName &&
          (recName.includes(profName) || profName.includes(recName))
        )
          return true;
        return false;
      });

      return user || emailQuery ? scoped : mappedAuditRecords;
    } catch (error) {
      console.error(
        '[ProfessorSubmissionsService] getSubmissions error:',
        error,
      );
      return [];
    }
  }

  async getActiveArPeriods(user: UserSession): Promise<string[]> {
    const { rows } = await this.client.query<{ period_start: string }>(
      `SELECT DISTINCT period_start::text AS period_start
         FROM accomplishment_reports
        WHERE user_id = $1
          AND lower(submission_status) NOT IN ('rejected', 'returned', 'disapproved', 'declined')`,
      [user.id],
    );
    return rows.map((row) => row.period_start);
  }

  async getAccomplishmentReports(
    user?: UserSession,
    emailQuery?: string,
  ): Promise<any[]> {
    try {
      const prof = await this.resolveProfessor(user, emailQuery);
      const profId = prof?.id || user?.id || null;
      const employeeId = prof?.employee_id || null;
      const profEmail = (prof?.email || emailQuery || user?.email || '')
        .toLowerCase()
        .trim();

      // 1. Query accomplishment_reports table directly
      let dbReports: any[] = [];
      try {
        let query = `
          SELECT ar.*,
                 up.firstname,
                 up.lastname,
                 up.email AS professor_email
            FROM accomplishment_reports ar
            LEFT JOIN user_professors up ON ar.user_id = up.id
        `;
        const params: unknown[] = [];
        const conds: string[] = [];

        if (profId) {
          params.push(profId);
          conds.push(`ar.user_id = $${params.length}`);
        }
        if (employeeId) {
          params.push(employeeId);
          conds.push(
            `(ar.employee_id = $${params.length} OR ar.faculty_no = $${params.length})`,
          );
        }
        if (profEmail) {
          params.push(profEmail);
          conds.push(`LOWER(up.email) = LOWER($${params.length})`);
        }

        if (conds.length > 0) {
          query += ` WHERE (${conds.join(' OR ')}) `;
        }

        query += ` ORDER BY ar.submitted_at DESC NULLS LAST, ar.created_at DESC`;
        const res = await this.client.query(query, params);
        dbReports = res.rows.map((row: any) => {
          const payload = row.submission_payload || {};
          const period = payload.period || row.remarks || 'Current Cycle';
          return {
            id: row.id,
            type: 'AR',
            period,
            units:
              row.submission_units || `${payload.tables?.length || 1} courses`,
            submitted:
              row.submitted_at ||
              row.created_at ||
              formatDisplayDate(new Date()),
            created_at: row.created_at,
            submitted_at: row.submitted_at,
            status: row.submission_status
              ? row.submission_status.charAt(0).toUpperCase() +
                row.submission_status.slice(1).toLowerCase()
              : 'Pending',
            stage: row.current_stage || 'Checker',
            currentStage: row.current_stage || 'Checker',
            event: row.submission_event || `AR submitted · ${period}`,
            record: {
              ...payload,
              id: row.id,
              period,
              reference:
                row.submission_reference || payload.reference || row.id,
              created_at: row.created_at,
              submitted_at: row.submitted_at,
            },
          };
        });
      } catch (dbErr) {
        console.warn(
          '[ProfessorSubmissionsService] Error fetching accomplishment_reports table:',
          dbErr,
        );
      }

      // 2. Query audit logs for AR submissions
      const submissions = await this.getSubmissions(user, emailQuery);
      const arSubmissions = submissions.filter((s) => s.type === 'AR');

      // 3. Deduplicate and merge by reference or id
      const seen = new Set<string>();
      const combined: any[] = [];

      for (const item of dbReports) {
        const key = item.record?.reference || item.id;
        if (key && !seen.has(key)) {
          seen.add(key);
          combined.push(item);
        }
      }

      for (const item of arSubmissions) {
        const key = item.record?.reference || item.id;
        if (key && !seen.has(key)) {
          seen.add(key);
          combined.push(item);
        }
      }

      return combined.length > 0 ? combined : dbReports;
    } catch (error) {
      console.error(
        '[ProfessorSubmissionsService] getAccomplishmentReports error:',
        error,
      );
      return [];
    }
  }

  async getLatestSubmission(
    user?: UserSession,
    emailQuery?: string,
  ): Promise<LatestSubmission | null> {
    const list = await this.getSubmissions(user, emailQuery);
    if (list.length > 0) {
      const top = list[0];
      const stage =
        top.currentStage ||
        top.stage ||
        (top.status === 'Approved' ? 'Accounting' : 'Checker');
      return {
        type: top.type,
        period: top.period,
        units: top.units,
        reference: top.record?.reference || top.id,
        filed: top.submitted,
        status: top.status,
        currentStage: stage,
        currentSince: top.record?.reviewedAt || top.submitted,
      };
    }
    return null;
  }

  async getDashboardOverview(user?: UserSession, emailQuery?: string) {
    const list = await this.getSubmissions(user, emailQuery);
    const recent = list.slice(0, 4).map((r) => ({
      type: r.type,
      label: `${r.period} · ${r.units}`,
      time: r.submitted,
      status: r.status,
    }));

    return {
      trend: [
        { m: 'May', v: 4 },
        { m: 'Jun', v: 6 },
        { m: 'Jul', v: 5 },
        { m: 'Aug', v: 8 },
        { m: 'Sep', v: list.length },
      ],
      recent,
    };
  }

  async getProfessorCourses(user?: UserSession, emailQuery?: string) {
    try {
      const prof = await this.resolveProfessor(user, emailQuery);
      if (!prof) {
        return SuccessHandler(
          'Professor courses fetched successfully',
          200,
          [],
        );
      }

      const query = `
        SELECT
               c.id,
               c.code,
               c.title,
               c.units,
               c.department_name,
               c.description,
               c.is_active,
               COALESCE(allocation_data.allocations, '[]'::json) AS allocations
          FROM curriculum_courses c
          LEFT JOIN LATERAL (
            SELECT JSON_AGG(
                     JSON_BUILD_OBJECT(
                       'id', pa.id,
                       'program_code', p.code,
                       'program_name', p.name,
                       'year_level', pa.year_level,
                       'section', pa.section,
                       'course_units', pa.course_units,
                       'class_type', pa.class_type,
                       'room', pa.room,
                       'academic_year', pa.academic_year,
                       'semester', pa.semester,
                       'schedules', COALESCE(
                         schedule_data.schedules,
                         legacy_schedule_data.schedules,
                         '[]'::json
                       )
                     )
                     ORDER BY pa.academic_year DESC, pa.semester,
                              p.code, pa.year_level, pa.section
                   ) AS allocations
              FROM professor_allocations pa
              JOIN programs p ON p.id = pa.program_id
              LEFT JOIN LATERAL (
                SELECT JSON_AGG(
                         JSON_BUILD_OBJECT(
                           'day_of_week', schedule.day_of_week,
                           'start_time', TO_CHAR(schedule.start_time, 'HH24:MI'),
                           'end_time', TO_CHAR(schedule.end_time, 'HH24:MI'),
                           'hours', schedule.hours,
                           'sequence_number', schedule.schedule_order
                         ) ORDER BY schedule.schedule_order
                       ) AS schedules
                  FROM allocation_schedules schedule
                 WHERE schedule.allocation_id = pa.id
              ) schedule_data ON TRUE
              LEFT JOIN LATERAL (
                SELECT JSON_AGG(
                         JSON_BUILD_OBJECT(
                           'day_of_week', legacy.day_of_week,
                           'start_time', TO_CHAR(pa.start_time, 'HH24:MI'),
                           'end_time', TO_CHAR(
                             pa.start_time + (duration.hours * INTERVAL '1 hour'),
                             'HH24:MI'
                           ),
                           'hours', duration.hours,
                           'sequence_number', legacy.ordinality
                         ) ORDER BY legacy.ordinality
                       ) AS schedules
                  FROM UNNEST(pa.day_of_week) WITH ORDINALITY
                    AS legacy(day_of_week, ordinality)
                  CROSS JOIN LATERAL (
                    SELECT CASE
                             WHEN c.units <= ${ALLOCATION_CONFIG.maxSessionHours}
                               THEN c.units
                             WHEN legacy.ordinality = 1
                               THEN ${ALLOCATION_CONFIG.maxSessionHours}
                             ELSE c.units - ${ALLOCATION_CONFIG.maxSessionHours}
                           END AS hours
                  ) duration
                 WHERE pa.start_time IS NOT NULL
                   AND legacy.ordinality <= ${ALLOCATION_CONFIG.maxDays}
                   AND c.units BETWEEN 1 AND
                       ${ALLOCATION_CONFIG.maxDays * ALLOCATION_CONFIG.maxSessionHours}
              ) legacy_schedule_data ON TRUE
             WHERE pa.professor_id = $1
               AND pa.course_id = c.id
          ) allocation_data ON TRUE
         WHERE c.is_active = true
           AND EXISTS (
             SELECT 1
               FROM professor_allocations pa
              WHERE pa.professor_id = $1
                AND pa.course_id = c.id
           )
         ORDER BY c.code ASC
      `;

      const result = await this.client.query(query, [prof.id]);

      return SuccessHandler(
        'Professor courses fetched successfully',
        200,
        result.rows,
      );
    } catch (error) {
      console.error(
        '[ProfessorSubmissionsService] getProfessorCourses error:',
        error,
      );
      return ErrorHandler(
        error instanceof Error ? error.message : 'Failed to fetch courses',
        500,
      );
    }
  }
}
