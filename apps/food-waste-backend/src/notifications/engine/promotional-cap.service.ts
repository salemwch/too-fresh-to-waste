import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../schemas/notification-preference.schema';

/**
 * At most `maxPromotionalPerDay` promotional pushes per person per Tunis day,
 * counted on the preference document (`promotionalDay`, `promotionalCount`).
 * A place is taken just before the dispatch and given back when the send
 * ends without being sent, so a cap skip never costs the person a later push.
 */
@Injectable()
export class PromotionalCapService {
  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreferenceDocument>,
  ) {}

  /**
   * Takes one place of `day`, in one atomic update: a new day starts at one,
   * the same day counts up while below `max`. False when the day is full or
   * the person has no preference document (no consent either: never reached).
   */
  async reserve(userId: Types.ObjectId, day: string, max: number): Promise<boolean> {
    const result = await this.preferencesModel
      .updateOne(
        {
          userId,
          $expr: {
            $or: [
              { $ne: ['$promotionalDay', day] },
              { $lt: [{ $ifNull: ['$promotionalCount', 0] }, max] },
            ],
          },
        },
        [
          {
            $set: {
              promotionalCount: {
                $cond: [
                  { $eq: ['$promotionalDay', day] },
                  { $add: [{ $ifNull: ['$promotionalCount', 0] }, 1] },
                  1,
                ],
              },
              promotionalDay: day,
            },
          },
        ],
      )
      .exec();
    return result.modifiedCount === 1;
  }

  /** Gives one place of `day` back; never below zero, never another day's. */
  async release(userId: Types.ObjectId, day: string): Promise<void> {
    await this.preferencesModel
      .updateOne(
        { userId, promotionalDay: day, promotionalCount: { $gt: 0 } },
        { $inc: { promotionalCount: -1 } },
      )
      .exec();
  }
}
