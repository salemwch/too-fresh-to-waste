import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtSignOptions } from '@nestjs/jwt';

import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/user.module';

import { NotificationGateway } from './gateways/notification.gateway';
import { OfferGateway } from './gateways/offer.gateway';
import { OrderGateway } from './gateways/order.gateway';
import { WebSocketAuthGuard } from './guards/websocket-auth.guard';
import { SocketSessionService } from './socket-session.service';
import { WebSocketGateway } from './websocket.gateway';
import { WebSocketService } from './websocket.service';

@Module({
  imports: [
    // Sessions are decided against the account and its session
    // (SocketSessionService): UsersService and TokenService.
    UsersModule,
    AuthModule,
    JwtModule.registerAsync({
      useFactory: (configService: ConfigService) => {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('JWT_SECRET is required');
        }
        const expiresIn = configService.get<string>('JWT_EXPIRES_IN', '15m') as NonNullable<
          JwtSignOptions['expiresIn']
        >;
        return {
          secret,
          signOptions: {
            expiresIn,
          },
        };
      },
      inject: [ConfigService],
    }),
  ],
  providers: [
    WebSocketGateway,
    WebSocketService,
    SocketSessionService,
    WebSocketAuthGuard,
    NotificationGateway,
    OrderGateway,
    OfferGateway,
  ],
  exports: [WebSocketService, NotificationGateway, OrderGateway, OfferGateway],
})
export class WebSocketModule {}
