import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

import {
  CAREER_LOCALES,
  CAREER_POSITIONS,
  type CareerLocale,
  type CareerPosition,
} from '../dto/create-career-application.dto';

export type CareerApplicationDocument = CareerApplication & Document;

/** How long an application is kept before MongoDB deletes it. */
export const CAREER_APPLICATION_RETENTION_SECONDS = 365 * 24 * 60 * 60;

/**
 * A job application. Personal data, so it holds only what the form collects -
 * no IP address, no user agent - and expires after a year (TTL below).
 */
@Schema({ timestamps: true, collection: 'career_applications' })
export class CareerApplication {
  @Prop({ type: String, required: true, trim: true })
  name!: string;

  @Prop({ type: String, required: true, trim: true, lowercase: true })
  email!: string;

  @Prop({ type: String, trim: true, default: '' })
  phone!: string;

  @Prop({ type: String, required: true, enum: CAREER_POSITIONS })
  position!: CareerPosition;

  @Prop({ type: String, trim: true, default: '' })
  profileUrl!: string;

  @Prop({ type: String, required: true, trim: true })
  letter!: string;

  @Prop({ type: String, enum: CAREER_LOCALES, default: 'en' })
  locale!: CareerLocale;

  /** Hiring workflow state; every application starts unread. */
  @Prop({ type: String, enum: ['new', 'reviewed', 'archived'], default: 'new' })
  status!: 'new' | 'reviewed' | 'archived';

  createdAt?: Date;
  updatedAt?: Date;
}

export const CareerApplicationSchema = SchemaFactory.createForClass(CareerApplication);
// Retention, and the newest-first listing: MongoDB walks this index in either
// direction, so a separate { createdAt: -1 } would only duplicate it. The
// collection holds nothing but applications, so the TTL needs no
// partialFilterExpression to scope it.
CareerApplicationSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: CAREER_APPLICATION_RETENTION_SECONDS, name: 'career_application_ttl' },
);
