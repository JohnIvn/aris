import {
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export const ANNOUNCEMENT_CATEGORIES = [
  'AR / DTR',
  'System',
  'AI / ML',
  'General',
  'Urgent',
] as const;

export const ANNOUNCEMENT_AUDIENCES = [
  'Everyone',
  'HR',
  'Checker',
  'Accounting',
  'Secretary',
  'Professors',
] as const;

export const ANNOUNCEMENT_STATUSES = [
  'draft',
  'scheduled',
  'sent',
  'archived',
] as const;

export type AnnouncementCategory = (typeof ANNOUNCEMENT_CATEGORIES)[number];
export type AnnouncementAudience = (typeof ANNOUNCEMENT_AUDIENCES)[number];
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];

export class CreateAnnouncementDto {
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

  @IsIn(ANNOUNCEMENT_STATUSES)
  @IsOptional()
  status?: AnnouncementStatus;

  /** Start date/time. Future value => announcement is held as "scheduled". */
  @IsISO8601()
  @IsOptional()
  publishedAt?: string | null;

  @IsISO8601()
  @IsOptional()
  expiresAt?: string | null;
}

export class UpdateAnnouncementDto {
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

  @IsIn(ANNOUNCEMENT_STATUSES)
  @IsOptional()
  status?: AnnouncementStatus;

  @IsISO8601()
  @IsOptional()
  publishedAt?: string | null;

  @IsISO8601()
  @IsOptional()
  expiresAt?: string | null;
}

export class TogglePinAnnouncementDto {
  @IsBoolean()
  @IsOptional()
  isPinned?: boolean;
}

export class ListAnnouncementsDto {
  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  audience?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;
}
