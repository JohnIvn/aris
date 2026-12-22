import {
  IsUUID,
  IsString,
  IsArray,
  IsEnum,
  IsBoolean,
  IsOptional,
  IsNotEmpty,
  IsInt,
  Min,
  ValidateNested,
  ArrayNotEmpty,
  ArrayMaxSize,
} from 'class-validator';
import { Type } from 'class-transformer';

export class FacultyLoadEntryDto {
  @IsString()
  @IsNotEmpty()
  subject_code!: string;

  @IsString()
  @IsNotEmpty()
  description!: string;

  @IsInt()
  @Min(1)
  units!: number;

  @IsString()
  @IsNotEmpty()
  year_section!: string;

  @IsString()
  @IsNotEmpty()
  course!: string;

  @IsArray()
  @IsString({ each: true })
  days!: string[];

  @IsArray()
  @IsString({ each: true })
  times!: string[];

  @IsOptional()
  @IsString()
  room?: string;

  @IsOptional()
  @IsString()
  college?: string;

  @IsOptional()
  @IsString()
  campus?: string;

  @IsEnum(['F2f', 'Online'])
  mode!: string;
}

export class UploadFacultyLoad {
  @IsUUID()
  professor_id!: string;

  @IsString()
  @IsNotEmpty()
  academic_year!: string;

  @IsString()
  @IsNotEmpty()
  semester!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FacultyLoadEntryDto)
  schedules!: FacultyLoadEntryDto[];

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}
export class UploadFacultyLoadDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => FacultyLoadEntryDto)
  rows!: FacultyLoadEntryDto[];

  @IsBoolean()
  deactivatePrevious!: boolean;
}
