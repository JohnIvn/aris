import { Module } from '@nestjs/common';
import { ReportsService } from './reports.service';
import { ReportsController } from './reports.controller';
import { ReportsBucketService } from './reports-bucket.service';
import { ReportsDocumentPreviewService } from './reports-document-preview.service';
import { GroqModule } from '../groq/groq.module';

@Module({
  imports: [GroqModule],
  controllers: [ReportsController],
  providers: [
    ReportsService,
    ReportsBucketService,
    ReportsDocumentPreviewService,
  ],
})
export class ReportsModule {}
