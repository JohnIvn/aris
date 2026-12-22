import { Module } from '@nestjs/common';
import { FacultyLoadService } from './faculty_load.service';
import { FacultyLoadController } from './faculty_load.controller';
import { DatabaseService } from '../database/database.service';

@Module({
  imports: [DatabaseService],
  controllers: [FacultyLoadController],
  providers: [FacultyLoadService],
})
export class FacultyLoadModule {}
