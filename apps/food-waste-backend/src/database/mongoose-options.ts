import type { ConfigService } from '@nestjs/config';
import type { MongooseModuleFactoryOptions } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import { LOCAL_DATABASE_URL } from './local-database-url';
import { mongoPoolOptions } from './mongo-pool-options';
import { appMongoPoolStats, type MongoPoolStats } from './mongo-pool-stats';

/**
 * The app's MongoDB connection options (AppModule's `MongooseModule` factory).
 *
 * Its own module so the wiring can be tested without booting the app: the
 * pool settings come from `mongoPoolOptions`, and the pool count is attached
 * before the client connects (see `mongoose-options.spec.ts`).
 */
export function mongooseModuleOptions(
  configService: ConfigService,
  poolStats: MongoPoolStats = appMongoPoolStats,
): MongooseModuleFactoryOptions {
  return {
    uri: configService.get<string>('DATABASE_URL') ?? LOCAL_DATABASE_URL,
    ...mongoPoolOptions(configService),
    socketTimeoutMS:
      Number.parseInt(configService.get('MONGO_SOCKET_TIMEOUT_MS', '45000'), 10) || 45000,
    connectTimeoutMS:
      Number.parseInt(configService.get('MONGO_CONNECT_TIMEOUT_MS', '30000'), 10) || 30000,
    serverSelectionTimeoutMS:
      Number.parseInt(configService.get('MONGO_SERVER_SELECTION_TIMEOUT_MS', '30000'), 10) || 30000,
    heartbeatFrequencyMS:
      Number.parseInt(configService.get('MONGO_HEARTBEAT_FREQUENCY_MS', '10000'), 10) || 10000,
    retryWrites: true,
    retryReads: true,
    compressors: ['zstd', 'snappy', 'zlib'],
    readConcern: { level: 'majority' },
    writeConcern: {
      w: configService.get('NODE_ENV') === 'production' ? 'majority' : 1,
      j: configService.get('NODE_ENV') === 'production',
    },
    bufferCommands: false,
    autoIndex: configService.get('NODE_ENV') !== 'production',
    monitorCommands: configService.get('NODE_ENV') === 'development',
    // Before the client connects, so the pool count sees every connection.
    onConnectionCreate: (connection: Connection) => {
      poolStats.attach(connection.getClient());
    },
    connectionFactory: (connection: Connection) => {
      connection.set('versionKey', false);
      return connection;
    },
  };
}
