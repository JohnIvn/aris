import { Module } from '@nestjs/common';
import { FacultyLoadService } from './faculty_load.service';
import { FacultyLoadController } from './faculty_load.controller';

@Module({
  controllers: [FacultyLoadController],
  providers: [FacultyLoadService],
})
export class FacultyLoadModule {}
