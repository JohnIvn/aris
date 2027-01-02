import { BadRequestException, Injectable } from '@nestjs/common';
import { GroqClient } from './groq.client';

export interface AiMeetingTranscriptLine {
  t?: string;
  who?: string;
  text?: string;
}

export interface AiMeetingSummaryRequest {
  course?: string;
  date?: string;
  name?: string;
  transcript?: AiMeetingTranscriptLine[];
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

    const question =
      `You are an academic assistant. Summarize the following meeting transcript ` +
      `from course "${course}"${name ? ` (${name})` : ''} held on ${date}.\n\n` +
      `Provide:\n` +
      `1. A concise overview (2-3 sentences)\n` +
      `2. Key discussion points (bullet list)\n` +
      `3. Decisions made\n` +
      `4. Action items with owners and due dates if mentioned\n\n` +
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
