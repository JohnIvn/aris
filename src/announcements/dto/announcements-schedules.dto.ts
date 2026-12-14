import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ANNOUNCEMENT_AUDIENCES,
  ANNOUNCEMENT_CATEGORIES,
  type AnnouncementAudience,
  type AnnouncementCategory,
} from './announcements.dto';

export const SCHEDULE_FREQUENCIES = [
  'once',
  'daily',
  'weekly',
  'monthly',
] as const;
export type ScheduleFrequency = (typeof SCHEDULE_FREQUENCIES)[number];

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class CreateAnnouncementScheduleDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  body!: string;

  @IsIn(ANNOUNCEMENT_CATEGORIES)
  category!: AnnouncementCategory;

  @IsIn(ANNOUNCEMENT_AUDIENCES)
  audience!: AnnouncementAudience;

  @IsBoolean()
  @IsOptional()
  isPinned?: boolean;

  @IsIn(SCHEDULE_FREQUENCIES)
  frequency!: ScheduleFrequency;

  @Matches(TIME_REGEX, { message: 'time must be in HH:mm format' })
  time!: string;

  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  @IsOptional()
  daysOfWeek?: number[];

  @IsInt()
  @Min(1)
  @Max(31)
  @IsOptional()
  dayOfMonth?: number | null;

  @Matches(DATE_REGEX, { message: 'startDate must be YYYY-MM-DD' })
  startDate!: string;

  @Matches(DATE_REGEX, { message: 'endDate must be YYYY-MM-DD' })
  @IsOptional()
  endDate?: string | null;

  @IsBoolean()
  @IsOptional()
  active?: boolean;
}

export class UpdateAnnouncementScheduleDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @IsOptional()
  title?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  @IsOptional()
  body?: string;

  @IsIn(ANNOUNCEMENT_CATEGORIES)
  @IsOptional()
  category?: AnnouncementCategory;

  @IsIn(ANNOUNCEMENT_AUDIENCES)
  @IsOptional()
  audience?: AnnouncementAudience;

  @IsBoolean()
  @IsOptional()
  isPinned?: boolean;

  @IsIn(SCHEDULE_FREQUENCIES)
  @IsOptional()
  frequency?: ScheduleFrequency;

  @Matches(TIME_REGEX, { message: 'time must be in HH:mm format' })
  @IsOptional()
  time?: string;

  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  @IsOptional()
  daysOfWeek?: number[];

  @IsInt()
  @Min(1)
  @Max(31)
  @IsOptional()
  dayOfMonth?: number | null;

  @Matches(DATE_REGEX, { message: 'startDate must be YYYY-MM-DD' })
  @IsOptional()
  startDate?: string;

  @Matches(DATE_REGEX, { message: 'endDate must be YYYY-MM-DD' })
  @IsOptional()
  endDate?: string | null;

  @IsBoolean()
  @IsOptional()
  active?: boolean;
}
