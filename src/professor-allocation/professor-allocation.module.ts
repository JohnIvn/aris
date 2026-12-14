import { Module } from '@nestjs/common';
import { ProfessorAllocationAdminGuard } from './professor-allocation-admin.guard';
import {
  MyAllocationScheduleController,
  ProfessorAllocationController,
} from './professor-allocation.controller';
import { ProfessorAllocationService } from './professor-allocation.service';

@Module({
  controllers: [ProfessorAllocationController, MyAllocationScheduleController],
  providers: [ProfessorAllocationService, ProfessorAllocationAdminGuard],
})
export class ProfessorAllocationModule {}
