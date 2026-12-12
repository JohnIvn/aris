import { Module } from '@nestjs/common';
import { ProfessorsModule } from '../professors/professors.module';
import { DatabaseManagementController } from './database-management.controller';
import { DatabaseManagementService } from './database-management.service';

@Module({
  imports: [ProfessorsModule],
  controllers: [DatabaseManagementController],
  providers: [DatabaseManagementService],
})
export class DatabaseManagementModule {}
