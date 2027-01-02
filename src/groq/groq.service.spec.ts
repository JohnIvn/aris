import {
  BadGatewayException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GroqClient } from './groq.client';
import { ReportReviewService } from './report-review.service';
import { MeetingSummaryService } from './meeting-summary.service';

describe('Groq services', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env = { ...originalEnv, GROQ_API_KEY: 'test-groq-key' };
  });

  afterEach(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('throws ServiceUnavailableException when GROQ_API_KEY is missing', async () => {
    delete process.env.GROQ_API_KEY;
    const service = new ReportReviewService(new GroqClient());

    await expect(
      service.reviewAccomplishmentReport({ notes: 'Test note' }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('throws BadRequestException when both courses and notes are empty', async () => {
    const service = new ReportReviewService(new GroqClient());

    await expect(
      service.reviewAccomplishmentReport({ courses: [], notes: '   ' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('parses structured typo, grammar, and inconsistency issues from Groq', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'Found 2 issues in the report.',
                  issues: [
                    {
                      type: 'typo',
                      severity: 'error',
                      courseId: 'course-1',
                      field: 'topics',
                      original: 'Discused algorithmn',
                      suggestion: 'Discussed algorithms',
                      reason: 'Spelling mistakes.',
                    },
                    {
                      type: 'inconsistency',
                      severity: 'warning',
                      courseId: 'course-1',
                      field: 'datesHeld',
                      original: 'May 1',
                      suggestion: 'Verify date matches the April 2026 period.',
                      reason: 'Date falls outside the selected period.',
                    },
                  ],
                }),
              },
            },
          ],
        }),
    });
    global.fetch = fetchMock;

    const service = new ReportReviewService(new GroqClient());
    const result = await service.reviewAccomplishmentReport({
      period: 'April 2026 (I)',
      courses: [
        {
          id: 'course-1',
          code: 'CS 101',
          title: 'Intro to Computing',
          datesHeld: 'May 1',
          topics: 'Discused algorithmn',
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toMatchObject({
      type: 'typo',
      courseId: 'course-1',
      field: 'topics',
      suggestion: 'Discussed algorithms',
    });
    expect(result.issues[1].type).toBe('inconsistency');
  });

  it('throws BadGatewayException when Groq returns an error status', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: () => Promise.resolve('rate limited'),
    });

    const service = new ReportReviewService(new GroqClient());
    await expect(
      service.reviewAccomplishmentReport({ notes: 'Checked assignments.' }),
    ).rejects.toThrow(BadGatewayException);
  });

  it('summarizes a meeting transcript using Groq', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          choices: [
            {
              message: {
                content: '1. Overview\nClass covered recursion.',
              },
            },
          ],
        }),
    });

    const service = new MeetingSummaryService(new GroqClient());
    const result = await service.summarizeMeeting({
      course: 'CS 101',
      date: '2027-01-02',
      transcript: [
        { t: '10:00', who: 'Prof', text: 'Today we cover recursion.' },
      ],
    });

    expect(result.response).toContain('Class covered recursion');
    expect(result.question).toContain('CS 101');
  });

  it('throws BadRequestException when meeting transcript is empty', async () => {
    const service = new MeetingSummaryService(new GroqClient());
    await expect(
      service.summarizeMeeting({ course: 'CS 101', transcript: [] }),
    ).rejects.toThrow(BadRequestException);
  });
});
