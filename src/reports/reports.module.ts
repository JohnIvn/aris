import { Module } from '@nestjs/common';
import { ReportsService } from './reports.service';
import { ReportsController } from './reports.controller';
import { ReportsBucketService } from './reports-bucket.service';

@Module({
  controllers: [ReportsController],
  providers: [ReportsService, ReportsBucketService],
})
export class ReportsModule {}
