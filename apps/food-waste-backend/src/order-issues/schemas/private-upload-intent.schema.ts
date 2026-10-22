import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * A photo about to be stored in SUPABASE_PRIVATE_BUCKET. Written before the
 * upload and removed once the report that references the photo is stored, or
 * the photo is deleted again. A process that dies in between leaves the
 * intent behind, and the private-upload sweep deletes the photo no report
 * references (OrderIssuesPrivacyService.sweep). The bucket is never listed:
 * this collection is the list of what may be orphaned.
 */
@Schema({ timestamps: { createdAt: true, updatedAt: false }, collection: 'private_upload_intents' })
export class PrivateUploadIntent {
  /** The object's path in the private bucket. */
  @Prop({ type: String, required: true })
  path!: string;

  createdAt?: Date;
}

export const PrivateUploadIntentSchema = SchemaFactory.createForClass(PrivateUploadIntent);

// One intent per path, so a repeated write cannot hide a second object.
PrivateUploadIntentSchema.index({ path: 1 }, { unique: true });
// The sweep: intents older than the stale threshold, oldest first.
PrivateUploadIntentSchema.index({ createdAt: 1 });
