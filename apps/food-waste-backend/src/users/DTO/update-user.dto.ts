import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUrl } from 'class-validator';

import type { UpdateUserInput } from '@foodwaste/shared';

import { UserRole, UserStatus } from '../schemas/user.schema';

import { CreateUserDto } from './create-user.dto';

/**
 * Admin user update (`PATCH /users/:id`, `@Roles(ADMIN)`). It may set any
 * role and the account-state fields, exactly as before; those three are
 * declared here rather than inherited because the public sign-up DTO no longer
 * carries them. Self-service uses UpdateProfileDto, which omits them.
 */
export class UpdateUserDto
  extends PartialType(OmitType(CreateUserDto, ['password', 'email', 'role'] as const))
  implements UpdateUserInput
{
  @ApiPropertyOptional({ enum: UserRole })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole | undefined;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  isEmailVerified?: boolean | undefined;

  @ApiPropertyOptional({ enum: UserStatus })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus | undefined;

  /**
   * Phone field accepted from the frontend/shared UpdateProfileRequest type.
   * The controller remaps this to `phoneNumber` (the schema field) before
   * calling the service, so both names are valid at the API boundary.
   * Empty strings are converted to undefined and skipped.
   */
  @ApiPropertyOptional({ type: String, description: 'Saved as phoneNumber; blank is ignored.' })
  @IsOptional()
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  phone?: string | undefined;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  avatar?: string | undefined;

  /**
   * Profile image URL
   * Can be a Supabase Storage URL or any valid image URL
   */
  @ApiPropertyOptional({ type: String, format: 'uri' })
  @IsOptional()
  @IsString()
  @IsUrl({}, { message: 'profileImage must be a valid URL' })
  profileImage?: string | undefined;

  @IsOptional()
  address?:
    | {
        street: string;
        city: string;
        postalCode: string;
        country: string;
        coordinates?:
          | {
              type: string;
              coordinates: [number, number];
            }
          | undefined;
      }
    | undefined;
}

/**
 * Self-service profile update (`PATCH /users/profile`). A user may not change
 * their own role or account state: refresh re-reads the role from the database,
 * so a self-written role became a real privilege at the next token refresh.
 * Clients send only names, phone and address here.
 */
export class UpdateProfileDto extends OmitType(UpdateUserDto, [
  'role',
  'status',
  'isEmailVerified',
] as const) {}
