import { Module } from '@nestjs/common';
import { MeetingsService } from './meetings.service';
import {
  MeetingsController,
  ProfessorSummariesController,
} from './meetings.controller';
import { GroqModule } from '../groq/groq.module';

@Module({
  imports: [GroqModule],
  controllers: [MeetingsController, ProfessorSummariesController],
  providers: [MeetingsService],
})
export class MeetingsModule {}
