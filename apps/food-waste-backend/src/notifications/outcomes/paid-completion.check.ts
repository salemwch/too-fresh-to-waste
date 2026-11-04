import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { objectIdHexOf } from '../../common/utils/mongo.utils';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import {
  isCompletedAndPaid,
  type PaidCompletionFacts,
} from '../../orders/utils/completed-and-paid.util';

/**
 * Whether an order is, now, completed AND paid (`isCompletedAndPaid`), read
 * from the order itself rather than from the completion event: a refund or a
 * cancel that landed first leaves nothing to credit.
 */
@Injectable()
export class PaidCompletionCheck {
  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
  ) {}

  async isCompletedAndPaid(orderId: string): Promise<boolean> {
    const hex = objectIdHexOf(orderId);
    if (hex === null) {
      return false;
    }
    const order = await this.orderModel
      .findById(new Types.ObjectId(hex))
      .select('status paymentStatus deliveryMode')
      .lean<PaidCompletionFacts>()
      .exec();
    return order !== null && isCompletedAndPaid(order);
  }
}
