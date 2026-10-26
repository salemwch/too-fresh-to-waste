/**
 * Event Bus Interface
 *
 * The publish side of the in-process event bus (EventEmitter2).
 *
 * @see EventBusService
 */
export interface IEventBus {
  /**
   * Publish an event to the event bus
   *
   * @param eventName - Event name (e.g., 'admin.user.suspended')
   * @param payload - Event payload
   * @returns Promise that resolves when event is published
   */
  emit(eventName: string, payload: object): Promise<void>;
}
