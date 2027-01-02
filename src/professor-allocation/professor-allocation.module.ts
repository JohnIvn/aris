import { Module } from '@nestjs/common';
import { ProfessorAllocationAdminGuard } from './professor-allocation-admin.guard';
import {
  AcademicTermsController,
  MyAllocationScheduleController,
  ProfessorAllocationController,
} from './professor-allocation.controller';
import { ProfessorAllocationService } from './professor-allocation.service';

@Module({
  controllers: [
    ProfessorAllocationController,
    MyAllocationScheduleController,
    AcademicTermsController,
  ],
  providers: [ProfessorAllocationService, ProfessorAllocationAdminGuard],
})
export class ProfessorAllocationModule {}
