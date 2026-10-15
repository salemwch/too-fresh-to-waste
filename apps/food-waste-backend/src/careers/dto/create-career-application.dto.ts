import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  Allow,
  Equals,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

/** The roles listed on the careers page, plus an open application. */
export const CAREER_POSITIONS = ['backend', 'growth', 'brand', 'frontend', 'open'] as const;
export type CareerPosition = (typeof CAREER_POSITIONS)[number];

export const CAREER_LOCALES = ['en', 'fr', 'ar'] as const;
export type CareerLocale = (typeof CAREER_LOCALES)[number];

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** One line: runs of whitespace, line breaks included, become one space. */
const singleLine = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value;

/**
 * A job application from the public careers page
 * (.claude/work/careers-applications.md holds the contract both sides build to).
 */
export class CreateCareerApplicationDto {
  @ApiProperty({ example: 'Amira Ben Salah', minLength: 2, maxLength: 120 })
  // The name ends up in the notification's subject header.
  @Transform(singleLine)
  @IsString()
  @Length(2, 120)
  name!: string;

  @ApiProperty({ example: 'amira@example.com', maxLength: 254 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({ example: '+216 20 123 456', maxLength: 30 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  @Matches(/^[\d\s+()-]+$/, { message: 'phone may contain digits, spaces and + - ( ) only' })
  phone?: string;

  @ApiProperty({ enum: CAREER_POSITIONS })
  @IsIn(CAREER_POSITIONS)
  position!: CareerPosition;

  @ApiPropertyOptional({ example: 'https://www.linkedin.com/in/amira', maxLength: 300 })
  @IsOptional()
  @Transform(trim)
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(300)
  profileUrl?: string;

  @ApiProperty({ minLength: 50, maxLength: 4000 })
  @Transform(trim)
  @IsString()
  @Length(50, 4000)
  letter!: string;

  @ApiProperty({ description: 'Consent to processing the application. Must be true.' })
  @Equals(true)
  consent!: true;

  @ApiPropertyOptional({ enum: CAREER_LOCALES, default: 'en' })
  @IsOptional()
  @IsIn(CAREER_LOCALES)
  locale?: CareerLocale;

  /**
   * Honeypot. Hidden from people, filled by naive bots. A filled one is
   * accepted with the normal success response and then dropped, so a bot
   * learns nothing from the result. `@Allow` and nothing else: any type or
   * length check here would answer a bot with a 400 naming this field, which
   * is exactly what it must not learn. It is never stored; the body size
   * limit bounds it.
   */
  @ApiPropertyOptional({ type: String, description: 'Leave empty.' })
  @Allow()
  website?: unknown;
}
