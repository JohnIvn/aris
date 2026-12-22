import {
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { FacultyLoadService } from './faculty_load.service';
import { CurrentUser } from '../lib/decorators/cookie-decorator';
import { type UserSession } from '../lib/data/interfaces';
import {
  FacultyLoadEntryDto,
  UploadFacultyLoadDto,
} from './dto/upload-faculty.dto';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';

@Controller('faculty-load')
@UseGuards(JwtCookieGuard)
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class FacultyLoadController {
  constructor(private readonly facultyLoadService: FacultyLoadService) {}

  @Get()
  fetchProfessorFacultyLoad(@CurrentUser() user: UserSession) {
    return this.facultyLoadService.getActiveFacultyLoad(user);
  }

  @Post()
  uploadFacultyLoad(
    @CurrentUser() user: UserSession,
    @Body() body: UploadFacultyLoadDto,
  ) {
    return this.facultyLoadService.uploadFacultyLoad(user, body);
  }

  @Post('entry')
  addFacultyLoad(
    @CurrentUser() user: UserSession,
    @Body() body: FacultyLoadEntryDto,
  ) {
    return this.facultyLoadService.addFacultyLoad(user, body);
  }

  @Get('active')
  getActiveFacultyLoad(@CurrentUser() user: UserSession) {
    return this.facultyLoadService.getActiveFacultyLoad(user);
  }
}
