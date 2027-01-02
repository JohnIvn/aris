import { Module } from '@nestjs/common';
import { GroqClient } from './groq.client';
import { ReportReviewService } from './report-review.service';
import { MeetingSummaryService } from './meeting-summary.service';

@Module({
  providers: [GroqClient, ReportReviewService, MeetingSummaryService],
  exports: [GroqClient, ReportReviewService, MeetingSummaryService],
})
export class GroqModule {}
