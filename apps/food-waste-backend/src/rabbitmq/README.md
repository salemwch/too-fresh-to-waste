# RabbitMQ module

Registers the message broker connection, only when it is turned on. Off by
default: the module is then empty, nothing connects, and the app starts without
a broker.

## Rules

- `RabbitMQModule.forRoot()` connects only when `RABBITMQ_ENABLED` is `"true"`
  and `RABBITMQ_URL` is set (`config/env.validation.ts` requires the URL when
  enabled). The connection does not block startup (`wait: false`).
- It declares two durable topic exchanges: the events exchange and
  `foodwaste.dlx` (dead letters). Handlers are discovered from
  `@RabbitSubscribe` decorators across the app (`enableControllerDiscovery`).
- Which events go to the broker is decided by
  `common/services/event-bus/event-bus.service.ts`, not here: an event goes to
  RabbitMQ only when the broker is enabled and the event matches
  `RABBITMQ_ENABLED_EVENTS` (comma-separated glob patterns); everything else
  goes through EventEmitter2 in process. Turning `RABBITMQ_ENABLED` off is the
  rollback, with no code change.

## Configuration

| Variable                  | Default            |
| ------------------------- | ------------------ |
| `RABBITMQ_ENABLED`        | `false`            |
| `RABBITMQ_URL`            | none               |
| `RABBITMQ_EXCHANGE`       | `foodwaste.events` |
| `RABBITMQ_PREFETCH_COUNT` | `10`               |
| `RABBITMQ_ENABLED_EVENTS` | empty (no event)   |

Library:
[`@golevelup/nestjs-rabbitmq`](https://github.com/golevelup/nestjs/tree/master/packages/rabbitmq).
