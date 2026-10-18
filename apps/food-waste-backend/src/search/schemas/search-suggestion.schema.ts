import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type SearchSuggestionDocument = SearchSuggestion & Document;

export enum SuggestionType {
  QUERY = 'query',
  CATEGORY = 'category',
  ESTABLISHMENT = 'establishment',
  CUISINE = 'cuisine',
  DIETARY = 'dietary',
  LOCATION = 'location',
}

export enum SuggestionSource {
  USER_HISTORY = 'user_history',
  POPULAR_SEARCHES = 'popular_searches',
  AUTOCOMPLETE = 'autocomplete',
  TRENDING = 'trending',
  SEMANTIC = 'semantic',
  LOCATION_BASED = 'location_based',
}

@Schema({ timestamps: true })
export class SearchSuggestion {
  @Prop({ required: true, trim: true, maxlength: 200 })
  text!: string;

  @Prop({ required: true, type: String, enum: SuggestionType })
  type!: SuggestionType;

  @Prop({ required: true, type: String, enum: SuggestionSource })
  source!: SuggestionSource;

  @Prop({ type: Number, default: 0, min: 0 })
  frequency!: number;

  @Prop({ type: Number, default: 0, min: 0, max: 1 })
  relevanceScore!: number;

  @Prop({ type: [String], default: [] })
  aliases!: string[]; // Alternative terms that should trigger this suggestion

  @Prop({ type: [String], default: [] })
  relatedSuggestions!: string[];

  @Prop({ type: Object })
  metadata?: {
    categoryId?: string;
    establishmentId?: string;
    location?: {
      coordinates: [number, number];
      name: string;
    };
    seasonal?: boolean;
    trending?: {
      score: number;
      period: string;
    };
  };

  @Prop({ type: Date })
  lastUsed?: Date;

  @Prop({ type: Boolean, default: true })
  isActive!: boolean;

  @Prop({ type: Number, default: 0 })
  clickThroughRate!: number;

  @Prop({ type: Number, default: 0 })
  conversionRate!: number;

  @Prop({ type: Date })
  expiresAt?: Date; // For trending suggestions

  createdAt?: Date;
  updatedAt?: Date;
}

export const SearchSuggestionSchema = SchemaFactory.createForClass(SearchSuggestion);

// Indexes — 6 targeted (trimmed from 9)
// Unread since 2026-10-18: the suggestion text stage uses the shared word search
// (RegexSecurityUtil), not $text. Kept for this release only, because the
// version still serving during a deploy (and a rollback) does use $text.
// Drop it with a migration in a later release (expand/contract, CLAUDE.md).
SearchSuggestionSchema.index({ text: 'text' });
SearchSuggestionSchema.index({ text: 1, type: 1 });
SearchSuggestionSchema.index({ type: 1, frequency: -1 });
SearchSuggestionSchema.index({ aliases: 1 });
SearchSuggestionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
SearchSuggestionSchema.index({ 'metadata.location.coordinates': '2dsphere' });
