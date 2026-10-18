import type {
  ConnectionCheckedInEvent,
  ConnectionCheckedOutEvent,
  ConnectionClosedEvent,
  ConnectionReadyEvent,
  MongoClient,
} from 'mongodb';

/**
 * Our MongoDB connection pools, counted from the driver's public CMAP events.
 *
 * This replaces reading `client.topology.s.pool`, which driver 6 does not have
 * (each server owns its own pool), so the metrics job fell through to running
 * `serverStatus()` every 30 seconds and reported the server's connection count
 * rather than ours, and the pool health check always reported "unavailable".
 * Counting events sends no command and reads no private field.
 *
 * Connections are tracked by id, from `connectionReady` to `connectionClosed`.
 * Counting `connectionCreated` instead drifts upward for good: the driver
 * emits it when a connection starts opening, and if the pool is closed or
 * cleared (network error, primary step-down) before the handshake finishes,
 * it destroys that connection without emitting `connectionClosed`
 * (driver 6.20 `ConnectionPool.createConnection` and `close`).
 *
 * Attach it where the connection is created (`onConnectionCreate`), before the
 * client connects, or the connections opened before it are never counted.
 */
export interface MongoPoolSnapshot {
  /** Established connections across every server's pool. */
  total: number;
  /** Connections checked out for an operation right now. */
  inUse: number;
  /** Established connections waiting in a pool. */
  available: number;
  /**
   * The busiest single pool. `maxPoolSize` applies per server, so saturation
   * is this over `maxPoolSize`, not `inUse` over it.
   */
  maxInUsePerServer: number;
}

type ConnectionId = ConnectionReadyEvent['connectionId'];

interface PoolConnections {
  open: Set<ConnectionId>;
  inUse: Set<ConnectionId>;
}

export class MongoPoolStats {
  private readonly pools = new Map<string, PoolConnections>();
  private client: MongoClient | null = null;

  private readonly onReady = (event: ConnectionReadyEvent): void => {
    this.poolAt(event.address).open.add(event.connectionId);
  };
  private readonly onClosed = (event: ConnectionClosedEvent): void => {
    // A connection that never became ready was never counted: deleting it is
    // a no-op, which is what makes a failed open safe to ignore.
    const pool = this.poolAt(event.address);
    pool.open.delete(event.connectionId);
    pool.inUse.delete(event.connectionId);
  };
  private readonly onCheckedOut = (event: ConnectionCheckedOutEvent): void => {
    this.poolAt(event.address).inUse.add(event.connectionId);
  };
  private readonly onCheckedIn = (event: ConnectionCheckedInEvent): void => {
    this.poolAt(event.address).inUse.delete(event.connectionId);
  };

  /**
   * Counts `client`'s pools from now on. A different client replaces the one
   * before it: @nestjs/mongoose retries a failed first connect with a new
   * connection, and the count must follow the client that is actually used,
   * not stay on the dead one reporting zero.
   */
  attach(client: MongoClient): void {
    if (this.client === client) {
      return;
    }
    this.detach();
    this.client = client;
    client.on('connectionReady', this.onReady);
    client.on('connectionClosed', this.onClosed);
    client.on('connectionCheckedOut', this.onCheckedOut);
    client.on('connectionCheckedIn', this.onCheckedIn);
  }

  /** `null` until attached: there is nothing true to report before then. */
  snapshot(): MongoPoolSnapshot | null {
    if (!this.client) {
      return null;
    }

    let total = 0;
    let inUse = 0;
    let maxInUsePerServer = 0;
    for (const pool of this.pools.values()) {
      total += pool.open.size;
      inUse += pool.inUse.size;
      maxInUsePerServer = Math.max(maxInUsePerServer, pool.inUse.size);
    }

    return { total, inUse, available: Math.max(0, total - inUse), maxInUsePerServer };
  }

  private detach(): void {
    if (!this.client) {
      return;
    }
    this.client.off('connectionReady', this.onReady);
    this.client.off('connectionClosed', this.onClosed);
    this.client.off('connectionCheckedOut', this.onCheckedOut);
    this.client.off('connectionCheckedIn', this.onCheckedIn);
    this.client = null;
    this.pools.clear();
  }

  private poolAt(address: string): PoolConnections {
    let pool = this.pools.get(address);
    if (!pool) {
      pool = { open: new Set(), inUse: new Set() };
      this.pools.set(address, pool);
    }
    return pool;
  }
}

/**
 * The app's one instance, attached to the main connection in `AppModule`.
 * Consumers get it through DI (`MongoPoolStats` provider), so tests can give
 * them their own.
 */
export const appMongoPoolStats = new MongoPoolStats();
