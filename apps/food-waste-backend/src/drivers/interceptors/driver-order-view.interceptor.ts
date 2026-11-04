import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { map, type Observable } from 'rxjs';

import { toDriverView } from '../utils/driver-order-view';

/**
 * The one place every DriversController response goes through
 * (`@UseInterceptors` on the controller): no order reaches a driver with its
 * pickup code or QR code, and a route added later cannot send them by
 * forgetting a strip.
 */
@Injectable()
export class DriverOrderViewInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(map(body => toDriverView(body)));
  }
}
