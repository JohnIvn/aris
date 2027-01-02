import { Injectable, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DatabaseService } from '../database/database.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';
import { ListAuditDto } from './dto/audit.dto';
import { resolveItemStages } from '../approvals/approvals.service';

export interface AuditRecordTable {
  title: string;
  meta?: string;
  columns: string[];
  rows: (string | number)[][];
}

export interface AuditRecordPayload {
  period: string;
  periodStart?: string;
  reference: string;
  facultyName: string;
  facultyNumber: string;
  college: string;
  tables: AuditRecordTable[];
  topics?: string;
  tasks?: string;
  notes?: string;
  attachment?: string;
  attachmentFiles?: { name: string; storedIndex: number }[];
  templateFields?: Record<string, string>;
  fieldOverrides?: Record<string, string>;
  updatedAt?: string;
  exportFile?: {
    name?: string;
    mimetype?: string;
    content?: string;
  };
  reviewer: string;
  reviewedAt: string;
  remark: string;
  email?: string;
  userId?: string;
}

export interface AuditLogItem {
  id: string;
  actor: string;
  init: string;
  type: 'AR' | 'DTR';
  action: string;
  target: string;
  time: string;
  result: 'Approved' | 'Pending' | 'Rejected';
  stage?: string;
  stage_role?: string;
  stage_key?: string;
  approval_stage?: string;
  stage_order?: number;
  payroll_availability?: boolean;
  payroll_received?: boolean;
  stages?: any[];
  isPastFlow?: boolean;
  currentStageIndex?: number;
  record: AuditRecordPayload;
}

const AR_COLUMNS = [
  'Code',
  'Program, Year & Section',
  'Units',
  'Days',
  'Time',
  'Campus',
];

const DTR_COLUMNS = ['Date', 'Time In', 'Time Out', 'Hours'];

function formatTime(date: Date | string | null): string {
  if (!date) return '—';
  const d = new Date(date);
  if (isNaN(d.getTime())) return String(date);
  return d.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function formatDate(date: Date | string | null): string {
  if (!date) return '—';
  const d = new Date(date);
  if (isNaN(d.getTime())) return String(date);
  return d.toLocaleDateString('en-US', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

type StageDecisionLog = {
  stage: string;
  action: string;
  actorName: string;
  createdAt: Date;
};

function enrichStagesWithDecisions(
  stages: any[],
  decisions: StageDecisionLog[] | undefined,
  submittedAt?: Date | string | null,
) {
  if (!decisions || decisions.length === 0) return stages;
  const cutoffMs = submittedAt ? new Date(submittedAt).getTime() : 0;
  const validDecisions =
    cutoffMs && !isNaN(cutoffMs)
      ? decisions.filter((d) => d.createdAt.getTime() >= cutoffMs - 5000)
      : decisions;

  return stages.map((stg) => {
    const labelLower = String(stg.label || '')
      .trim()
      .toLowerCase();
    const roleLower = String(stg.role_name || '')
      .trim()
      .toLowerCase();
    const match = validDecisions
      .filter((d) => {
        const s = d.stage.trim().toLowerCase();
        return s === labelLower || (roleLower && s === roleLower);
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];

    if (!match) return stg;
    return {
      ...stg,
      decided_at: `${formatDate(match.createdAt)} · ${formatTime(match.createdAt)}`,
      decided_at_iso: match.createdAt.toISOString(),
      decided_by: match.actorName,
      decision_action: match.action,
    };
  });
}

function getInitials(name: string): string {
  if (!name) return 'PR';
  const parts = name
    .replace(/^(Dr\.|Prof\.|Mr\.|Ms\.|Mrs\.)\s*/i, '')
    .trim()
    .split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return (parts[0]?.slice(0, 2) || 'PR').toUpperCase();
}

@Injectable()
export class AuditService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get client() {
    return this.databaseService.getClient();
  }

  // --- LIST AUDIT LOGS ---
  async list(filters: ListAuditDto) {
    try {
      // 1. Fetch active approval stages for the current approval flow
      const stagesRes = await this.client.query(`
        SELECT id, stage_key, label, role_name, stage_order, document_type, color, is_final, is_active
          FROM approval_stages
         WHERE deleted_at IS NULL
           AND is_active = TRUE
         ORDER BY stage_order ASC, document_type ASC
      `);

      // 2. Fetch accomplishment reports with joined faculty data
      const arRes = await this.client.query(`
        SELECT
          ar.id,
          ar.user_id,
          ar.employee_id,
          ar.faculty_no,
          ar.period_start,
          ar.period_end,
          to_char(ar.period_start, 'FMMonth YYYY') || CASE WHEN extract(day from ar.period_start) > 15 THEN ' II' ELSE ' I' END AS period_label,
          ar.approval_stage,
          COALESCE(ast.label, ar.approval_stage) AS stage_label,
          COALESCE(ast.stage_order, 1) AS stage_order,
          ar.remarks,
          ar.submission_status,
          ar.submission_reference,
          ar.submission_event,
          ar.submission_notes,
          ar.submission_topics,
          ar.submission_payload,
          ar.reviewed_by,
          ar.reviewed_at,
          ar.current_stage,
          ar.current_since,
          ar.workflow_snapshot,
          ar.payroll_availability,
          ar.payroll_received,
          ar.payroll_received_date,
          ar.created_at,
          ar.updated_at,
          COALESCE(NULLIF(TRIM(up.firstname || ' ' || up.lastname), ''), NULLIF(TRIM(us.firstname || ' ' || us.lastname), ''), 'Faculty ' || COALESCE(ar.faculty_no, ar.employee_id, '')) AS faculty_name,
          COALESCE(up.department, us.department, '') AS department,
          COALESCE(up.position, us.position, '') AS faculty_rank,
          COALESCE(up.email, us.email, '') AS email,
          COALESCE(NULLIF(TRIM(rev_staff.firstname || ' ' || rev_staff.lastname), ''), NULLIF(TRIM(rev_prof.firstname || ' ' || rev_prof.lastname), ''), ast.label) AS reviewer_name
        FROM accomplishment_reports ar
        LEFT JOIN approval_stages ast ON ast.stage_key = ar.approval_stage
        LEFT JOIN user_professors up ON up.id = ar.user_id OR up.employee_id = ar.employee_id
        LEFT JOIN user_staffs us ON us.id = ar.user_id OR us.employee_id = ar.employee_id
        LEFT JOIN user_staffs rev_staff ON rev_staff.id = ar.reviewed_by
        LEFT JOIN user_professors rev_prof ON rev_prof.id = ar.reviewed_by
        ORDER BY ar.updated_at DESC, ar.created_at DESC
      `);

      // 3. Fetch report entries for all reports
      const entriesRes = await this.client.query(`
        SELECT
          re.id,
          re.report_id,
          re.course,
          re.code,
          re.program,
          re.year,
          re.section,
          re.units,
          re.day,
          re.shift_hours,
          re.shift_start,
          re.shift_end,
          re.campus,
          re.class_date,
          re.topics,
          re.description
        FROM report_entries re
        ORDER BY re.class_date ASC
      `);

      const entriesByReport = new Map<string, any[]>();
      entriesRes.rows.forEach((entry) => {
        const list = entriesByReport.get(entry.report_id) || [];
        list.push(entry);
        entriesByReport.set(entry.report_id, list);
      });

      // 4. Fetch submitted DTR documents and their linked daily entries
      const dtrRes = await this.client.query(`
        SELECT
          ds.id AS submission_id,
          ds.period_start, ds.period_start::text AS period_start_key,
          ds.period_end,
          ds.approval_stage,
          COALESCE(
            ast.label,
            CASE ds.approval_stage
              WHEN 'DTR-AP-STG-1' THEN 'Checker'
              WHEN 'DTR-AP-STG-2' THEN 'Secretary'
              WHEN 'DTR-AP-STG-3' THEN 'HR'
              WHEN 'DTR-AP-STG-4' THEN 'Accounting'
              ELSE ds.approval_stage
            END
          ) AS stage_label,
          COALESCE(ast.stage_order, 1) AS stage_order,
          ds.status AS submission_status,
          ds.remarks,
          ds.workflow_snapshot,
          ds.attachment_name,
          ds.export_file,
          ds.submitted_at,
          ds.created_at AS submission_created_at,
          ds.updated_at AS submission_updated_at,
          d.id,
          d.professor_id,
          d.time_in,
          d.time_out,
          d.total_hours,
          d.shift_date,
          d.created_at,
          d.updated_at,
          COALESCE(NULLIF(TRIM(up.firstname || ' ' || up.lastname), ''), 'Faculty') AS faculty_name,
          up.employee_id,
          COALESCE(up.department, '') AS department,
          COALESCE(up.email, '') AS email
        FROM dtr_submissions ds
        JOIN dtr_submission_days d ON d.submission_id = ds.id
        LEFT JOIN approval_stages ast ON ast.stage_key = ds.approval_stage
        LEFT JOIN user_professors up ON up.id = d.professor_id
        ORDER BY ds.updated_at DESC, d.shift_date DESC
      `);

      const auditLogs: AuditLogItem[] = [];

      // 5. Fetch per-stage approval/disapproval decision timestamps from user_logs
      const decisionLogsRes = await this.client.query<{
        action_type: string;
        created_at: Date;
        metadata: any;
        actor_name: string | null;
      }>(`
        SELECT
          ul.action_type,
          ul.created_at,
          ul.metadata,
          COALESCE(
            NULLIF(TRIM(us.firstname || ' ' || us.lastname), ''),
            NULLIF(TRIM(ua.firstname || ' ' || ua.lastname), ''),
            NULLIF(TRIM(ul.role), ''),
            'Reviewer'
          ) AS actor_name
        FROM user_logs ul
        LEFT JOIN user_staffs us ON us.id = ul.user_id
        LEFT JOIN user_admins ua ON ua.id = ul.user_id
        WHERE ul.action_type IN ('update_report', 'update_dtr_submission')
          AND ul.action_status = 'success'
        ORDER BY ul.created_at ASC
      `);

      const arDecisions = new Map<string, StageDecisionLog[]>();
      const dtrDecisions = new Map<string, StageDecisionLog[]>();
      for (const row of decisionLogsRes.rows) {
        const meta =
          typeof row.metadata === 'string'
            ? (() => {
                try {
                  return JSON.parse(row.metadata);
                } catch {
                  return {};
                }
              })()
            : row.metadata || {};
        const stage = String(meta.stage || '').trim();
        if (!stage) continue;
        const entry: StageDecisionLog = {
          stage,
          action: String(meta.action || ''),
          actorName: row.actor_name || 'Reviewer',
          createdAt: new Date(row.created_at),
        };
        if (row.action_type === 'update_report' && meta.report_id) {
          const key = String(meta.report_id);
          const list = arDecisions.get(key) || [];
          list.push(entry);
          arDecisions.set(key, list);
        } else if (row.action_type === 'update_dtr_submission' && meta.id) {
          const key = String(meta.id);
          const list = dtrDecisions.get(key) || [];
          list.push(entry);
          dtrDecisions.set(key, list);
        }
      }

      // --- PROCESS ACCOMPLISHMENT REPORTS ---
      for (const ar of arRes.rows) {
        const entries = entriesByReport.get(ar.id) || [];
        const entryCount = entries.length;

        let tables: AuditRecordTable[] = [];
        let payload: any = null;
        if (ar.submission_payload) {
          try {
            payload =
              typeof ar.submission_payload === 'string'
                ? JSON.parse(ar.submission_payload)
                : ar.submission_payload;
            if (Array.isArray(payload?.tables) && payload.tables.length > 0) {
              tables = payload.tables;
            }
          } catch {
            /* empty */
          }
        }

        if (tables.length === 0) {
          const courseGroups = new Map<string, any[]>();
          entries.forEach((e) => {
            const key = `${e.course || e.code || 'Course'}`.trim();
            if (!courseGroups.has(key)) courseGroups.set(key, []);
            courseGroups.get(key)!.push(e);
          });

          courseGroups.forEach((groupEntries, key) => {
            const startDate = groupEntries[0]?.class_date
              ? formatDate(groupEntries[0].class_date)
              : '';
            const endDate = groupEntries[groupEntries.length - 1]?.class_date
              ? formatDate(groupEntries[groupEntries.length - 1].class_date)
              : '';
            const meta =
              startDate && endDate
                ? `${startDate} – ${endDate}`
                : `${groupEntries.length} sessions`;

            const rows = groupEntries.map((e) => {
              const progYearSec =
                [
                  e.program,
                  e.year && e.section
                    ? `${e.year}${e.section}`
                    : e.section || (e.year ? String(e.year) : ''),
                ]
                  .filter(Boolean)
                  .join(' ') || '—';

              const startTime = e.shift_start
                ? String(e.shift_start).slice(0, 5)
                : '';
              const endTime = e.shift_end
                ? String(e.shift_end).slice(0, 5)
                : '';
              const timeDisplay =
                startTime && endTime
                  ? `${startTime}–${endTime}`
                  : startTime || endTime || '—';

              return [
                e.code || '—',
                progYearSec,
                e.units !== null && e.units !== undefined ? e.units : '—',
                e.day || '—',
                timeDisplay,
                e.campus ? String(e.campus).toUpperCase() : '—',
              ];
            });

            tables.push({
              title: key,
              meta,
              columns: AR_COLUMNS,
              rows,
            });
          });
        }

        const topics =
          Array.from(
            new Set(entries.map((e) => e.topics).filter(Boolean)),
          ).join('\n') ||
          ar.submission_topics ||
          payload?.topics ||
          '';
        const tasks =
          Array.from(
            new Set(entries.map((e) => e.description).filter(Boolean)),
          ).join('\n') ||
          payload?.tasks ||
          '';

        const periodStr = ar.period_label;
        const refStr =
          ar.submission_reference ||
          `AR-${ar.faculty_no || '000'}-${ar.id.slice(0, 8).toUpperCase()}`;

        const { stages: rawArStages, isPastFlow: arIsPastFlow } =
          resolveItemStages(ar.workflow_snapshot, 'AR');
        const arStages = enrichStagesWithDecisions(
          rawArStages,
          arDecisions.get(ar.id),
          ar.submitted_at,
        );
        let currentStageIndex = arStages.findIndex(
          (s) => s.stage_key === ar.approval_stage,
        );
        if (currentStageIndex === -1 && ar.current_stage) {
          currentStageIndex = arStages.findIndex(
            (s) => s.label.toLowerCase() === ar.current_stage.toLowerCase(),
          );
        }
        if (currentStageIndex === -1 && ar.approval_stage) {
          currentStageIndex = arStages.findIndex(
            (s) =>
              s.label.toLowerCase() === ar.approval_stage.toLowerCase() ||
              s.role_name?.toLowerCase() === ar.approval_stage.toLowerCase(),
          );
        }
        if (currentStageIndex === -1) currentStageIndex = 0;

        const currentStageObj = arStages[currentStageIndex] || arStages[0];
        const stageLabel =
          currentStageObj?.label || ar.stage_label || 'Checker';
        const stageRole =
          currentStageObj?.role_name || currentStageObj?.label || 'Checker';
        const isFinalStage = Boolean(
          currentStageObj?.is_final ||
          currentStageIndex === arStages.length - 1,
        );

        // Determine result and action
        let result: 'Approved' | 'Rejected' | 'Pending' = 'Pending';
        let action = `AR in ${stageLabel} review`;

        const isDisapproved = [
          'declined',
          'disapproved',
          'rejected',
          'returned',
        ].includes(ar.submission_status?.toLowerCase());

        if (isDisapproved) {
          result = 'Rejected';
          action = 'AR rejected · Returned for correction';
        } else if (
          isFinalStage &&
          (ar.payroll_availability ||
            ar.payroll_received ||
            ar.submission_status === 'approved')
        ) {
          result = 'Approved';
          action = ar.payroll_received
            ? 'AR approved · Payroll received'
            : ar.payroll_availability
              ? 'AR approved · Payroll released'
              : `AR approved at final stage (${stageLabel})`;
        } else if (isFinalStage) {
          result = 'Pending';
          action = `AR in ${stageLabel} validation`;
        } else {
          result = 'Pending';
          action = `AR in ${stageLabel} review`;
        }

        const target = `${periodStr} · ${entryCount} outputs`;
        const reviewer =
          ar.reviewer_name ||
          ar.reviewed_by ||
          (stageRole ? `${stageRole} Reviewer` : 'Reviewer');

        const remarkText =
          ar.remarks ||
          `Current Stage: ${stageLabel} (${ar.approval_stage}) · ${
            result === 'Approved'
              ? 'Payroll availability verified'
              : 'Awaiting subsequent endorsement'
          }`;

        auditLogs.push({
          id: ar.id,
          actor: ar.faculty_name,
          init: getInitials(ar.faculty_name),
          type: 'AR',
          action,
          target,
          time: formatTime(ar.updated_at || ar.created_at),
          result,
          stage: stageLabel,
          stage_role: stageRole,
          stage_key: currentStageObj?.stage_key || ar.approval_stage,
          approval_stage: ar.approval_stage,
          stage_order: currentStageObj?.stage_order || ar.stage_order,
          payroll_availability: ar.payroll_availability,
          payroll_received: ar.payroll_received,
          stages: arStages,
          isPastFlow: arIsPastFlow,
          currentStageIndex,
          record: {
            period: periodStr,
            reference: refStr,
            facultyName: ar.faculty_name,
            facultyNumber: ar.faculty_no || '—',
            college: ar.department || '—',
            email: ar.email,
            userId: ar.user_id,
            tables,
            topics: topics || '—',
            tasks: tasks || '—',
            notes: ar.submission_notes || undefined,
            updatedAt: ar.updated_at,
            templateFields: payload?.templateFields,
            fieldOverrides: payload?.fieldOverrides,
            attachmentFiles: (payload?.attachmentFiles?.length
              ? payload.attachmentFiles
              : payload?.attachmentFile
                ? [payload.attachmentFile]
                : []
            ).map((file: { name: string }, storedIndex: number) => ({
              name: file.name,
              storedIndex,
            })),
            attachment: payload?.attachment || ar.attachment_name || undefined,
            exportFile: payload?.exportFile || undefined,
            reviewer,
            reviewedAt: `${formatDate(ar.updated_at || ar.created_at)} · ${formatTime(ar.updated_at || ar.created_at)}`,
            remark: remarkText,
          },
        });
      }

      // --- PROCESS DTR SUBMISSION DOCUMENTS ---
      const dtrBySubmission = new Map<string, any[]>();
      dtrRes.rows.forEach((row) => {
        const key = row.submission_id;
        const list = dtrBySubmission.get(key) || [];
        list.push(row);
        dtrBySubmission.set(key, list);
      });

      dtrBySubmission.forEach((logs, submissionId) => {
        if (!logs.length) return;
        const first = logs[0];
        const daysLogged = logs.length;
        const totalHours = logs
          .reduce((acc, r) => acc + (Number(r.total_hours) || 0), 0)
          .toFixed(1);

        const startDate = formatDate(first.period_start);
        const endDate = formatDate(first.period_end);
        const periodStr = `${startDate} – ${endDate}`;

        const rows = logs
          .slice(0, 15)
          .map((l) => [
            formatDate(l.shift_date),
            formatTime(l.time_in ? `1970-01-01T${l.time_in}` : null),
            formatTime(l.time_out ? `1970-01-01T${l.time_out}` : null),
            Number(l.total_hours) || 0,
          ]);

        const tables: AuditRecordTable[] = [
          {
            title: `DTR Log Summary — ${periodStr}`,
            meta: `${daysLogged} days logged · ${totalHours} hours`,
            columns: DTR_COLUMNS,
            rows,
          },
        ];

        const { stages: rawDtrStages, isPastFlow: dtrIsPastFlow } =
          resolveItemStages(first.workflow_snapshot, 'DTR');
        const dtrStages = enrichStagesWithDecisions(
          rawDtrStages,
          dtrDecisions.get(submissionId),
          first.submitted_at,
        );
        let currentStageIndex = dtrStages.findIndex(
          (s) => s.stage_key === first.approval_stage,
        );
        if (currentStageIndex === -1 && first.dtr_current_stage) {
          currentStageIndex = dtrStages.findIndex(
            (s) =>
              s.label.toLowerCase() === first.dtr_current_stage.toLowerCase(),
          );
        }
        if (currentStageIndex === -1 && first.approval_stage) {
          currentStageIndex = dtrStages.findIndex(
            (s) =>
              s.label.toLowerCase() === first.approval_stage.toLowerCase() ||
              s.role_name?.toLowerCase() === first.approval_stage.toLowerCase(),
          );
        }
        if (currentStageIndex === -1) currentStageIndex = 0;

        const currentStageObj = dtrStages[currentStageIndex] || dtrStages[0];
        const stageLabel =
          currentStageObj?.label || first.stage_label || 'Checker';
        const stageRole =
          currentStageObj?.role_name || currentStageObj?.label || 'Checker';
        const isFinalStage = Boolean(
          currentStageObj?.is_final ||
          currentStageIndex === dtrStages.length - 1,
        );

        const submissionStatus = String(
          first.submission_status || '',
        ).toLowerCase();
        let result: 'Approved' | 'Rejected' | 'Pending' = 'Pending';
        let action = `DTR in ${stageLabel} review`;

        if (
          submissionStatus === 'declined' ||
          submissionStatus === 'rejected' ||
          submissionStatus === 'disapproved'
        ) {
          result = 'Rejected';
          action = 'DTR rejected · Returned for correction';
        } else if (
          submissionStatus === 'approved' ||
          (isFinalStage && submissionStatus !== 'pending')
        ) {
          result = 'Approved';
          action = `DTR approved · ${stageLabel} validation complete`;
        } else if (isFinalStage) {
          result = 'Pending';
          action = `DTR in ${stageLabel} validation`;
        } else {
          result = 'Pending';
          action = `DTR in ${stageLabel} review`;
        }

        const target = `${periodStr} · ${daysLogged} days logged`;
        const refStr = `DTR-${first.employee_id || 'P000'}-${submissionId.slice(0, 8).toUpperCase()}`;

        auditLogs.push({
          id: `dtr-${submissionId}`,
          actor: first.faculty_name,
          init: getInitials(first.faculty_name),
          type: 'DTR',
          action,
          target,
          time: formatTime(first.updated_at || first.created_at),
          result,
          stage: stageLabel,
          stage_role: stageRole,
          stage_key: currentStageObj?.stage_key || first.approval_stage,
          approval_stage: first.approval_stage,
          stage_order: currentStageObj?.stage_order || currentStageIndex + 1,
          stages: dtrStages,
          isPastFlow: dtrIsPastFlow,
          currentStageIndex,
          record: {
            period: periodStr,
            reference: refStr,
            periodStart: first.period_start_key,
            facultyName: first.faculty_name,
            facultyNumber: first.employee_id || '—',
            college: first.department || '—',
            email: first.email,
            userId: first.professor_id,
            tables,
            attachment: first.attachment_name || undefined,
            exportFile: first.export_file || undefined,
            reviewer: first.stage_label || 'Reviewer',
            reviewedAt: `${formatDate(first.submitted_at || first.submission_updated_at || first.submission_created_at)} · ${formatTime(first.submitted_at || first.submission_updated_at || first.submission_created_at)}`,
            remark: first.remarks || 'Submitted for review.',
          },
        });
      });

      // --- FILTERING ---
      let filtered = auditLogs;

      if (filters.result && filters.result !== 'All') {
        const targetRes = filters.result.toLowerCase();
        filtered = filtered.filter((l) => l.result.toLowerCase() === targetRes);
      }

      if (filters.type && filters.type !== 'All') {
        const targetType = filters.type.toUpperCase();
        filtered = filtered.filter((l) => l.type.toUpperCase() === targetType);
      }

      if (filters.stage && filters.stage !== 'All') {
        const targetStage = filters.stage.toLowerCase();
        filtered = filtered.filter(
          (l) => l.stage && l.stage.toLowerCase() === targetStage,
        );
      }

      if (filters.search?.trim()) {
        const q = filters.search.trim().toLowerCase();
        filtered = filtered.filter(
          (l) =>
            l.actor.toLowerCase().includes(q) ||
            l.action.toLowerCase().includes(q) ||
            l.target.toLowerCase().includes(q) ||
            l.record.reference.toLowerCase().includes(q) ||
            (l.record.college && l.record.college.toLowerCase().includes(q)) ||
            (l.record.email && l.record.email.toLowerCase().includes(q)),
        );
      }

      if (filters.email?.trim()) {
        const targetEmail = filters.email.trim().toLowerCase();
        filtered = filtered.filter(
          (l) =>
            (l.record.email && l.record.email.toLowerCase() === targetEmail) ||
            (l.record.facultyNumber &&
              l.record.facultyNumber.toLowerCase() === targetEmail) ||
            l.actor.toLowerCase().includes(targetEmail),
        );
      }

      // Compute stats
      const stats = {
        total: auditLogs.length,
        submitted: auditLogs.filter((l) => l.result === 'Pending').length,
        pending: auditLogs.filter((l) => l.result === 'Pending').length,
        approved: auditLogs.filter((l) => l.result === 'Approved').length,
        rejected: auditLogs.filter((l) => l.result === 'Rejected').length,
        flagged: 0,
        missing: 0,
      };

      return SuccessHandler('Audit logs fetched successfully', 200, {
        logs: filtered,
        stats,
        stages: stagesRes.rows,
      });
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500)
        : ErrorHandler('Failed to fetch audit logs', 500);
    }
  }

  // --- GET STAGES ---
  async getStages() {
    try {
      const result = await this.client.query(`
        SELECT
          ast.id,
          ast.stage_key,
          ast.label,
          ast.role_name,
          ast.stage_order,
          ast.document_type,
          ast.color,
          ast.description,
          ast.is_final,
          ast.is_active,
          (SELECT COUNT(*)::int FROM accomplishment_reports ar WHERE ar.approval_stage = ast.stage_key) AS report_count
        FROM approval_stages ast
        WHERE ast.deleted_at IS NULL
          AND ast.is_active = TRUE
        ORDER BY ast.document_type ASC, ast.stage_order ASC
      `);
      return SuccessHandler(
        'Approval stages fetched successfully',
        200,
        result.rows,
      );
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500)
        : ErrorHandler('Server Error', 500);
    }
  }

  // --- GET STATS ---
  async getStats() {
    try {
      const [arCounts, dtrCount, stagesCount] = await Promise.all([
        this.client.query(`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE approval_stage = 'AR-AP-STG-4')::int AS approved,
            COUNT(*) FILTER (WHERE approval_stage = 'AR-AP-STG-1')::int AS pending,
            COUNT(*) FILTER (WHERE remarks ILIKE '%reject%' OR remarks ILIKE '%flag%')::int AS rejected
          FROM accomplishment_reports
        `),
        this.client.query('SELECT COUNT(*)::int AS count FROM dtr'),
        this.client.query(
          'SELECT COUNT(*)::int AS count FROM approval_stages WHERE is_active = TRUE',
        ),
      ]);

      return SuccessHandler('Audit statistics fetched successfully', 200, {
        reports: arCounts.rows[0] ?? {
          total: 0,
          approved: 0,
          pending: 0,
          rejected: 0,
        },
        dtr_entries: dtrCount.rows[0]?.count ?? 0,
        active_stages: stagesCount.rows[0]?.count ?? 0,
      });
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500)
        : ErrorHandler('Server Error', 500);
    }
  }

  async remove(id: string) {
    const isDtr = id.startsWith('dtr-');
    const submissionId = isDtr ? id.slice(4) : id;
    if (!isUUID(submissionId))
      throw new NotFoundException('Audit log not found');

    const table = isDtr ? 'dtr_submissions' : 'accomplishment_reports';
    const result = await this.client.query(
      `DELETE FROM ${table} WHERE id = $1`,
      [submissionId],
    );
    if (!result.rowCount) throw new NotFoundException('Audit log not found');
    return SuccessHandler('Submission deleted', 200);
  }

  // --- GET SINGLE AUDIT LOG BY ID ---
  async getById(id: string) {
    try {
      const arRes = await this.client.query(
        `
        SELECT
          ar.*,
          COALESCE(ast.label, ar.approval_stage) AS stage_label,
          ast.stage_order,
          COALESCE(up.firstname || ' ' || up.lastname, us.firstname || ' ' || us.lastname) AS faculty_name,
          COALESCE(up.department, us.department) AS department,
          COALESCE(up.email, us.email) AS email
        FROM accomplishment_reports ar
        LEFT JOIN approval_stages ast ON ast.stage_key = ar.approval_stage
        LEFT JOIN user_professors up ON up.id = ar.user_id OR up.employee_id = ar.employee_id
        LEFT JOIN user_staffs us ON us.id = ar.user_id OR us.employee_id = ar.employee_id
        WHERE ar.id = $1
      `,
        [id],
      );

      if (arRes.rows.length === 0) {
        return ErrorHandler('Audit record not found', 404);
      }

      const ar = arRes.rows[0];
      const entriesRes = await this.client.query(
        `SELECT * FROM report_entries WHERE report_id = $1 ORDER BY class_date ASC`,
        [id],
      );

      return SuccessHandler('Audit record found', 200, {
        report: ar,
        entries: entriesRes.rows,
      });
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500)
        : ErrorHandler('Server Error', 500);
    }
  }
}
