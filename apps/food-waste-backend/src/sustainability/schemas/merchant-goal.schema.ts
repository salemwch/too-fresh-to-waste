import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type MerchantGoalDocument = MerchantGoal & Document;

/** The monthly target a merchant has before setting one: stored on the first save, read until then. */
export const DEFAULT_MONTHLY_BAG_TARGET = 300;

@Schema({ timestamps: true })
export class MerchantGoal {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  merchantId!: Types.ObjectId;

  /** Monthly bag-saving target set by the merchant. */
  @Prop({ required: true, default: DEFAULT_MONTHLY_BAG_TARGET, min: 10, max: 10_000 })
  targetBagsPerMonth!: number;
}

export const MerchantGoalSchema = SchemaFactory.createForClass(MerchantGoal);
MerchantGoalSchema.index({ merchantId: 1 }, { unique: true });
