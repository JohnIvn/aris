import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { GroqClient } from './groq.client';

export type AiIssueType = 'typo' | 'grammar' | 'inconsistency';
export type AiIssueSeverity = 'error' | 'warning';
export type AiIssueField =
  'topics' | 'tasks' | 'datesHeld' | 'notes' | 'rows' | 'general';
export type AiReviewTone = 'formal' | 'concise' | 'detailed';

export interface AiReviewOptions {
  checkTypos?: boolean;
  checkGrammar?: boolean;
  checkConsistency?: boolean;
  tone?: AiReviewTone;
  ignoredWords?: string[];
}

export interface AiReviewCourseRowInput {
  section?: string;
  days?: string;
  time?: string;
  campus?: string;
}

export interface AiReviewCourseInput {
  id: string;
  code: string;
  title: string;
  units?: string | number;
  datesHeld?: string;
  topics?: string;
  tasks?: string;
  rows?: AiReviewCourseRowInput[];
}

export interface AiReviewFacultyPlanAllocation {
  section?: string;
  units?: number;
  classType?: string;
  room?: string | null;
  schedules?: Array<{
    day?: string;
    startTime?: string;
    endTime?: string;
  }>;
}

export interface AiReviewFacultyPlanCourse {
  code: string;
  title: string;
  units?: number;
  allocations?: AiReviewFacultyPlanAllocation[];
}

export interface AiReviewRequest {
  period?: string;
  college?: string;
  notes?: string;
  courses?: AiReviewCourseInput[];
  facultyPlan?: AiReviewFacultyPlanCourse[];
  options?: AiReviewOptions;
}

export interface AiReviewIssue {
  type: AiIssueType;
  severity: AiIssueSeverity;
  courseId: string | null;
  field: AiIssueField;
  original: string;
  suggestion: string;
  reason: string;
}

export interface AiReviewResponse {
  model: string;
  summary: string;
  issues: AiReviewIssue[];
}

function buildSystemPrompt(options: Required<AiReviewOptions>): string {
  const checks: string[] = [];
  if (options.checkTypos) {
    checks.push(
      '1. "typo": Spelling errors or obvious typographical mistakes in topics, tasks, or notes.',
    );
  }
  if (options.checkGrammar) {
    checks.push(
      '2. "grammar": Grammatical errors, broken phrasing, or tense mistakes (Accomplishment Reports describe completed work, so future tense like "will discuss" when reporting past classes should be flagged).',
    );
  }
  if (options.checkConsistency) {
    checks.push(
      '3. "inconsistency": Logical or data inconsistencies, such as:\n' +
        '   - Dates in "datesHeld" that fall outside the stated "period" or conflict with the scheduled "days" in "rows" or the professor\'s official "facultyPlan" schedules.\n' +
        '   - Courses, sections, units, days, or times that conflict with the professor\'s official "facultyPlan" (if provided).\n' +
        '   - Topics or tasks that clearly contradict the course code/title or say "no class / holiday" while dates/hours are still listed.\n' +
        '   - Duplicate or contradictory statements across courses or notes.',
    );
  }

  const toneInstruction =
    options.tone === 'concise'
      ? 'Write suggestions and reasons in a crisp, concise bullet-ready style.'
      : options.tone === 'detailed'
        ? 'Write clear, thorough academic suggestions and helpful explanations in reasons.'
        : 'Write suggestions in a polished, formal academic tone.';

  const ignoredLine =
    options.ignoredWords.length > 0
      ? `- Do NOT flag any of these user-ignored terms as typos: ${options.ignoredWords.join(', ')}.\n`
      : '';

  return `You are an academic report proofreader and consistency checker for a university Accomplishment Report (AR) system.
Analyze the provided Accomplishment Report JSON and detect ONLY the following enabled categories:
${checks.join('\n')}

Rules:
- Do NOT flag valid university acronyms, course codes (e.g., BSIT, BSCS, CS, IT, AR, DTR, CONGRESS), or Filipino/local proper nouns as typos.
${ignoredLine}- ${toneInstruction}
- Return ONLY valid JSON matching this exact structure:
{
  "summary": "One concise sentence summarizing the review.",
  "issues": [
    {
      "type": "typo" | "grammar" | "inconsistency",
      "severity": "error" | "warning",
      "courseId": "string matching course.id, or null if it applies to notes/general",
      "field": "topics" | "tasks" | "datesHeld" | "notes" | "rows" | "general",
      "original": "exact text snippet with the problem",
      "suggestion": "corrected text (for typo/grammar) or short corrective action (for inconsistency)",
      "reason": "brief explanation"
    }
  ]
}
If there are no issues, return {"summary": "No typos, grammatical errors, or inconsistencies detected.", "issues": []}.`;
}

const VALID_TYPES = new Set<AiIssueType>(['typo', 'grammar', 'inconsistency']);
const VALID_FIELDS = new Set<AiIssueField>([
  'topics',
  'tasks',
  'datesHeld',
  'notes',
  'rows',
  'general',
]);

@Injectable()
export class ReportReviewService {
  private readonly logger = new Logger(ReportReviewService.name);

  constructor(private readonly groqClient: GroqClient) {}

  async reviewAccomplishmentReport(
    payload: AiReviewRequest,
  ): Promise<AiReviewResponse> {
    const courses = Array.isArray(payload?.courses) ? payload.courses : [];
    const notes =
      typeof payload?.notes === 'string' ? payload.notes.trim() : '';

    if (courses.length === 0 && !notes) {
      throw new BadRequestException(
        'Provide at least one course entry or notes to review.',
      );
    }

    const rawOpts = payload?.options ?? {};
    const normalizedOptions: Required<AiReviewOptions> = {
      checkTypos: rawOpts.checkTypos !== false,
      checkGrammar: rawOpts.checkGrammar !== false,
      checkConsistency: rawOpts.checkConsistency !== false,
      tone:
        rawOpts.tone === 'concise' || rawOpts.tone === 'detailed'
          ? rawOpts.tone
          : 'formal',
      ignoredWords: Array.isArray(rawOpts.ignoredWords)
        ? rawOpts.ignoredWords
            .map((w) => (typeof w === 'string' ? w.trim() : ''))
            .filter(Boolean)
            .slice(0, 50)
        : [],
    };

    if (
      !normalizedOptions.checkTypos &&
      !normalizedOptions.checkGrammar &&
      !normalizedOptions.checkConsistency
    ) {
      return {
        model: 'disabled',
        summary: 'All AI review checks are turned off in your preferences.',
        issues: [],
      };
    }

    const sanitizedPayload = {
      period: typeof payload?.period === 'string' ? payload.period.trim() : '',
      college:
        typeof payload?.college === 'string' ? payload.college.trim() : '',
      notes,
      courses: courses.slice(0, 30).map((course) => ({
        id: String(course.id ?? ''),
        code: String(course.code ?? '').trim(),
        title: String(course.title ?? '').trim(),
        units: course.units ?? '',
        datesHeld: String(course.datesHeld ?? '').trim(),
        topics: String(course.topics ?? '').trim(),
        tasks: String(course.tasks ?? '').trim(),
        rows: Array.isArray(course.rows)
          ? course.rows.slice(0, 20).map((row) => ({
              section: String(row.section ?? '').trim(),
              days: String(row.days ?? '').trim(),
              time: String(row.time ?? '').trim(),
              campus: String(row.campus ?? '').trim(),
            }))
          : [],
      })),
      facultyPlan: Array.isArray(payload?.facultyPlan)
        ? payload.facultyPlan.slice(0, 30).map((plan) => ({
            code: String(plan.code ?? '').trim(),
            title: String(plan.title ?? '').trim(),
            units: plan.units,
            allocations: Array.isArray(plan.allocations)
              ? plan.allocations.slice(0, 20).map((alloc) => ({
                  section: String(alloc.section ?? '').trim(),
                  units: alloc.units,
                  classType: alloc.classType
                    ? String(alloc.classType).trim()
                    : undefined,
                  room: alloc.room ?? undefined,
                  schedules: Array.isArray(alloc.schedules)
                    ? alloc.schedules.slice(0, 10).map((s) => ({
                        day: String(s.day ?? '').trim(),
                        startTime: String(s.startTime ?? '').trim(),
                        endTime: String(s.endTime ?? '').trim(),
                      }))
                    : [],
                }))
              : [],
          }))
        : [],
    };

    const { model, content } = await this.groqClient.chatCompletion({
      systemPrompt: buildSystemPrompt(normalizedOptions),
      userContent: JSON.stringify(sanitizedPayload),
      temperature: 0,
      jsonObject: true,
      errorContext: 'AI review',
    });

    return this.parseResponse(model, content);
  }

  private parseResponse(model: string, rawContent: string): AiReviewResponse {
    let parsed: { summary?: unknown; issues?: unknown };
    try {
      parsed = JSON.parse(rawContent) as {
        summary?: unknown;
        issues?: unknown;
      };
    } catch {
      this.logger.warn('Groq returned non-JSON content.');
      throw new BadGatewayException('AI review returned invalid JSON.');
    }

    const summary =
      typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : 'AI review completed.';

    const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : [];
    const issues: AiReviewIssue[] = rawIssues
      .map((item): AiReviewIssue | null => {
        if (!item || typeof item !== 'object') return null;
        const record = item as Record<string, unknown>;
        const type = VALID_TYPES.has(record.type as AiIssueType)
          ? (record.type as AiIssueType)
          : 'grammar';
        const severity: AiIssueSeverity =
          record.severity === 'error' ? 'error' : 'warning';
        const field = VALID_FIELDS.has(record.field as AiIssueField)
          ? (record.field as AiIssueField)
          : 'general';
        const original =
          typeof record.original === 'string' ? record.original.trim() : '';
        const suggestion =
          typeof record.suggestion === 'string' ? record.suggestion.trim() : '';
        const reason =
          typeof record.reason === 'string' ? record.reason.trim() : '';

        if (!reason && !original) return null;

        return {
          type,
          severity,
          courseId:
            typeof record.courseId === 'string' && record.courseId.trim()
              ? record.courseId.trim()
              : null,
          field,
          original,
          suggestion,
          reason,
        };
      })
      .filter((issue): issue is AiReviewIssue => issue !== null);

    return { model, summary, issues };
  }
}
