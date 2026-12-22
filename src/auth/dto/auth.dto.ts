import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Matches,
  MinLength,
} from 'class-validator';
import {
  ACCOUNT_PROVIDER,
  USER_ROLES,
  type UserRoles,
  type AccountProvider,
} from '../../lib/data/types';

export class SignInDto {
  @IsString()
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;
}

export class ForgotPasswordDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEmail(
    {},
    { message: 'Enter a valid email address, such as name@example.com.' },
  )
  email!: string;
}

export class ResetPasswordDto extends ForgotPasswordDto {
  @Matches(/^[0-9]{6}$/, { message: 'Enter the six-digit reset code.' })
  code!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class SignUpDto {
  @IsString()
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @IsOptional()
  employee_id?: string;

  @IsString()
  @IsOptional()
  avatar_url?: string;

  @IsString()
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;
  @IsString()
  confirm_password!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(20)
  username!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(60)
  firstname!: string;

  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(60)
  middlename?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(60)
  lastname!: string;

  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(60)
  gender?: string;

  @IsDateString()
  @IsOptional()
  birthday?: string;

  @IsNumber()
  @IsOptional()
  age?: number;

  @IsEnum(USER_ROLES)
  @IsString()
  @IsOptional()
  role?: UserRoles;

  @IsEnum(ACCOUNT_PROVIDER)
  @IsString()
  @IsOptional()
  provider?: AccountProvider;
}
