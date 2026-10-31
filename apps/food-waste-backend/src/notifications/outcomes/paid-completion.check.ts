import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { objectIdHexOf } from '../../common/utils/mongo.utils';
import {
  DriverDeliveryCash,
  DriverDeliveryCashDocument,
} from '../../drivers/schemas/driver-delivery-cash.schema';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import {
  type DoorCollectionFacts,
  isCompletedAndPaid,
  isOnlinePaymentOrder,
  type PaidCompletionFacts,
} from '../../orders/utils/completed-and-paid.util';

/**
 * Whether an order is, now, completed AND paid (`isCompletedAndPaid`), read
 * from the order itself rather than from the completion event: a refund or a
 * cancel that landed first leaves nothing to credit. A cash delivery also
 * reads what the driver collected at the door.
 */
@Injectable()
export class PaidCompletionCheck {
  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(DriverDeliveryCash.name)
    private readonly doorCashModel: Model<DriverDeliveryCashDocument>,
  ) {}

  async isCompletedAndPaid(orderId: string): Promise<boolean> {
    const hex = objectIdHexOf(orderId);
    if (hex === null) {
      return false;
    }
    const id = new Types.ObjectId(hex);
    const order = await this.orderModel
      .findById(id)
      .select('status paymentStatus paymentProvider deliveryMode paymentDetails.method')
      .lean<PaidCompletionFacts>()
      .exec();
    if (order === null) {
      return false;
    }
    const door =
      order.deliveryMode === 'delivery' && !isOnlinePaymentOrder(order)
        ? await this.doorCashModel
            .findOne({ orderId: id })
            .select('collectedCash shortfall')
            .lean<DoorCollectionFacts>()
            .exec()
        : null;
    return isCompletedAndPaid(order, door);
  }
}
