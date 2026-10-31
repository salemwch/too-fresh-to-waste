import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../schemas/notification-preference.schema';

/** The sends holding a place of `day`: the stored list when it is that day's, else none. */
const heldOn = (day: string) => ({
  $cond: [
    { $and: [{ $eq: ['$promotionalDay', day] }, { $isArray: '$promotionalSends' }] },
    '$promotionalSends',
    [],
  ],
});

/** Whether `held` (an expression giving a day's places) has no place left under `max`. */
const isFull = (held: unknown, max: number) => ({ $gte: [{ $size: held }, max] });

/**
 * The preference documents whose `day` has no place left: what `reserve`
 * refuses, as a query filter. Wave planning reads it to leave out people a
 * send would end `cap_reached` for.
 */
export const capFullOn = (day: string, max: number): Record<string, unknown> => ({
  $expr: isFull(heldOn(day), max),
});

/**
 * At most `maxPromotionalPerDay` promotional pushes per person per Tunis day,
 * counted on the preference document as the ids of the sends that hold a
 * place (`promotionalDay`, `promotionalSends`). A place belongs to a send, not
 * to a worker: taking it again for the same send is a no-op, and giving it
 * back gives back only that send's place. So a worker that crashes after
 * taking it, or one that lost the row while another took it, can neither
 * count a send twice nor take away the place of the worker that owns it.
 */
@Injectable()
export class PromotionalCapService {
  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreferenceDocument>,
  ) {}

  /**
   * Whether `sendId` holds a place of `day` after this call, in one atomic
   * update: a send that already holds one keeps it; otherwise it takes one
   * while the day has fewer than `max`; a new day starts over. False when the
   * day is full or the person has no preference document (no consent either:
   * never reached).
   */
  async reserve(
    userId: Types.ObjectId,
    sendId: Types.ObjectId,
    day: string,
    max: number,
  ): Promise<boolean> {
    const doc = await this.preferencesModel
      .findOneAndUpdate(
        { userId },
        [
          {
            $set: {
              promotionalSends: {
                $let: {
                  vars: { held: heldOn(day) },
                  in: {
                    $cond: [
                      { $or: [{ $in: [sendId, '$$held'] }, isFull('$$held', max)] },
                      '$$held',
                      { $concatArrays: ['$$held', [sendId]] },
                    ],
                  },
                },
              },
              promotionalDay: day,
            },
          },
        ],
        { new: true },
      )
      .select('promotionalSends')
      .lean<{ promotionalSends?: unknown }>()
      .exec();
    const held = doc?.promotionalSends;
    return Array.isArray(held) && held.some(id => sendId.equals(id as Types.ObjectId));
  }

  /** Gives back the place `sendId` holds, if it holds one; any other send's place is untouched. */
  async release(userId: Types.ObjectId, sendId: Types.ObjectId): Promise<void> {
    await this.preferencesModel
      .updateOne({ userId, promotionalSends: sendId }, { $pull: { promotionalSends: sendId } })
      .exec();
  }
}
