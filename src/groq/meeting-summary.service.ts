import { BadRequestException, Injectable } from '@nestjs/common';
import { GroqClient } from './groq.client';

export interface AiMeetingTranscriptLine {
  t?: string;
  who?: string;
  text?: string;
}

export type AiSummaryLength = 'brief' | 'standard' | 'detailed';
export type AiSummaryLanguage = 'english' | 'bilingual';

export interface AiMeetingSummaryOptions {
  length?: AiSummaryLength;
  language?: AiSummaryLanguage;
  includeActionItems?: boolean;
  includeDecisions?: boolean;
  includeSpeakers?: boolean;
}

export interface AiMeetingSummaryRequest {
  course?: string;
  date?: string;
  name?: string;
  transcript?: AiMeetingTranscriptLine[];
  options?: AiMeetingSummaryOptions;
}

export interface AiMeetingSummaryResponse {
  question: string;
  response: string;
  model: string;
}

@Injectable()
export class MeetingSummaryService {
  constructor(private readonly groqClient: GroqClient) {}

  async summarizeMeeting(
    payload: AiMeetingSummaryRequest,
  ): Promise<AiMeetingSummaryResponse> {
    const lines = Array.isArray(payload?.transcript) ? payload.transcript : [];
    const transcriptText = lines
      .map((l) => {
        const t = typeof l?.t === 'string' ? l.t.trim() : '';
        const who = typeof l?.who === 'string' ? l.who.trim() : 'Speaker';
        const text = typeof l?.text === 'string' ? l.text.trim() : '';
        return text ? `${t ? `[${t}] ` : ''}${who}: ${text}` : '';
      })
      .filter(Boolean)
      .join('\n');

    if (!transcriptText) {
      throw new BadRequestException(
        'Provide a non-empty meeting transcript to summarize.',
      );
    }

    const course =
      typeof payload?.course === 'string' && payload.course.trim()
        ? payload.course.trim()
        : 'Unknown course';
    const date =
      typeof payload?.date === 'string' && payload.date.trim()
        ? payload.date.trim()
        : 'Unknown date';
    const name =
      typeof payload?.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : '';

    const rawOpts = payload?.options ?? {};
    const length: AiSummaryLength =
      rawOpts.length === 'brief' || rawOpts.length === 'detailed'
        ? rawOpts.length
        : 'standard';
    const language: AiSummaryLanguage =
      rawOpts.language === 'bilingual' ? 'bilingual' : 'english';
    const includeActionItems = rawOpts.includeActionItems !== false;
    const includeDecisions = rawOpts.includeDecisions !== false;
    const includeSpeakers = rawOpts.includeSpeakers !== false;

    const sections: string[] = [
      length === 'brief'
        ? '1. A brief overview (1-2 sentences)'
        : length === 'detailed'
          ? '1. A thorough overview (3-5 sentences)'
          : '1. A concise overview (2-3 sentences)',
      length === 'brief'
        ? '2. Top 3 key discussion points (bullet list)'
        : '2. Key discussion points (bullet list)',
    ];
    if (includeDecisions) {
      sections.push(`${sections.length + 1}. Decisions made`);
    }
    if (includeActionItems) {
      sections.push(
        `${sections.length + 1}. Action items with owners and due dates if mentioned`,
      );
    }

    const languageNote =
      language === 'bilingual'
        ? 'Preserve clear English/Taglish phrasing where natural.'
        : 'Write the summary in clear English.';
    const speakerNote = includeSpeakers
      ? 'Reference speaker names where helpful.'
      : 'Focus on topics and outcomes without listing individual speaker names.';

    const question =
      `You are an academic assistant. Summarize the following meeting transcript ` +
      `from course "${course}"${name ? ` (${name})` : ''} held on ${date}.\n\n` +
      `${languageNote} ${speakerNote}\n\n` +
      `Provide:\n` +
      `${sections.join('\n')}\n\n` +
      `Transcript:\n${transcriptText.slice(0, 30_000)}`;

    const { model, content } = await this.groqClient.chatCompletion({
      systemPrompt:
        'You are an academic assistant that writes clear, structured meeting summaries.',
      userContent: question,
      temperature: 0.2,
      errorContext: 'AI summary',
    });

    return {
      question,
      response: content,
      model,
    };
  }
}
