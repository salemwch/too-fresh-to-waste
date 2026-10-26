import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { IEventBus } from './event-bus.interface';

/**
 * Event Bus Service
 *
 * Publishes domain events in-process on EventEmitter2, where `@OnEvent`
 * listeners receive them. The RabbitMQ transport it once routed to was
 * removed on 2026-10-26: it never ran in any environment.
 *
 * Limitations of an in-memory bus: an event is not persisted, so one emitted
 * just before a crash is lost, and it reaches only the process that emitted
 * it. Work that must not be lost has a MongoDB-backed sweep behind it (see
 * `.claude/rules/domain.md`, "Deadlines live in MongoDB").
 *
 * @example
 * constructor(private readonly eventBus: EventBusService) {}
 *
 * async suspendUser(userId: string) {
 *   await this.eventBus.emit('admin.user.suspended', { userId, timestamp: new Date() });
 * }
 */
@Injectable()
export class EventBusService implements IEventBus {
  private readonly logger = new Logger(EventBusService.name);

  constructor(private readonly eventEmitter: EventEmitter2) {}

  /**
   * Publish an event to the in-process listeners.
   *
   * @param eventName - Event name (e.g., 'admin.user.suspended')
   * @param payload - Event payload
   */
  async emit(eventName: string, payload: object): Promise<void> {
    await Promise.resolve(this.eventEmitter.emit(eventName, payload));
    this.logger.debug(`Published event to EventEmitter2: ${eventName}`);
  }
}
