import { HttpModule } from '@nestjs/axios';
import { Module, MiddlewareConsumer, NestModule, forwardRef } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';

import { CommonModule } from 'src/common/common.module';
import { EmailModule } from 'src/email/email.module';
import { EstablishmentsModule } from 'src/establishments/establishments.module';
import { UsersModule } from 'src/users/user.module';

import { AdminAuthController } from './admin-auth.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { JwtRefreshGuard } from './guards/jwt-refresh.guard';
import { ResourceOwnershipGuard } from './guards/resource-ownership.guard';
import { RolesGuard } from './guards/roles.guard';
import { TenantIsolationGuard } from './guards/tenant-isolation.guard';
import { PASSWORD_POLICY_SERVICE_TOKEN, TOKEN_SERVICE_TOKEN } from './interfaces';
import { AccountEmailsListener } from './listeners/account-emails.listener';
import { AdminUserEventsListener } from './listeners/admin-user-events.listener';
import { TenantContextMiddleware } from './middleware/tenant-context.middleware';
import { RefreshToken, RefreshTokenSchema } from './schemas/refresh-token.schema';
import { AdminNotificationService } from './services/admin-notification.service';
import { AuthSecurityService } from './services/auth-security.service';
import { CaptchaService } from './services/captcha.service';
import { CsrfService } from './services/csrf.service';
import { MfaChallengeService } from './services/mfa-challenge.service';
import { ReauthenticationService } from './services/reauthentication.service';
import { MfaService } from './services/mfa.service';
import { PasswordHistoryService } from './services/password-history.service';
import { PasswordPolicyService } from './services/password-policy.service';
import { SessionRevocationService } from './services/session-revocation.service';
import { GoogleAuthService } from './services/google-auth.service';
import { GoogleNonceService } from './services/google-nonce.service';
import { MerchantAccountService } from './services/merchant-account.service';
import { TokenService } from './services/token.service';
import { JwtRefreshStrategy } from './strategies/jwt-refresh.strategie';
import { JwtStrategy } from './strategies/jwt.strategie';
import { AuthCleanupTask } from './tasks/auth-cleanup.task';

import type { StringValue } from 'ms';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    PassportModule,
    EmailModule,
    CommonModule,
    // Merchant sign-up writes the establishment with the user (MerchantAccountService).
    EstablishmentsModule,
    HttpModule, // PRODUCTION-READY IMPROVEMENT: For CAPTCHA verification
    MongooseModule.forFeature([{ name: RefreshToken.name, schema: RefreshTokenSchema }]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => {
        const expiresIn = configService.get<string>('JWT_EXPIRES_IN') ?? '15m';
        return {
          secret: configService.get<string>('JWT_SECRET') ?? '',
          signOptions: {
            expiresIn: expiresIn as StringValue | number,
          },
        };
      },
      inject: [ConfigService],
    }),
  ],
  controllers: [AuthController, AdminAuthController],
  providers: [
    // Core Services
    AuthService,
    AuthSecurityService,
    CsrfService,
    // Ended sessions: TokenService records them, JwtStrategy refuses their access tokens.
    SessionRevocationService,

    // Enterprise pattern: Interface-based dependency injection
    {
      provide: PASSWORD_POLICY_SERVICE_TOKEN,
      useClass: PasswordPolicyService,
    },
    PasswordPolicyService, // Keep for backward compatibility

    {
      provide: TOKEN_SERVICE_TOKEN,
      useClass: TokenService,
    },
    TokenService, // Keep for backward compatibility

    PasswordHistoryService,
    MfaService,
    // The sign-in gate for two-step verification (password and Google).
    MfaChallengeService,
    ReauthenticationService,

    // PRODUCTION-READY IMPROVEMENT: Security Enhancement Services
    CaptchaService,
    AdminNotificationService,

    // Strategies
    JwtStrategy,
    JwtRefreshStrategy,

    // Guards
    JwtAuthGuard,
    JwtRefreshGuard,
    RolesGuard,
    ResourceOwnershipGuard,
    TenantIsolationGuard,

    // Middleware
    TenantContextMiddleware,

    // Google Sign-In
    GoogleAuthService,
    GoogleNonceService,

    // Merchant sign-up: user + PENDING establishment in one transaction
    MerchantAccountService,

    // Scheduled Tasks
    AuthCleanupTask,

    // Event Listeners
    AdminUserEventsListener,
    AccountEmailsListener,
  ],
  exports: [
    AuthService,
    PASSWORD_POLICY_SERVICE_TOKEN, // Export interface token
    PasswordPolicyService, // Export concrete class for backward compatibility
    TOKEN_SERVICE_TOKEN, // Export interface token
    TokenService, // Export concrete class for backward compatibility
    AuthSecurityService, // PRODUCTION-READY IMPROVEMENT: Export for use in other modules
    CaptchaService, // PRODUCTION-READY IMPROVEMENT: Export for use in other modules
    AdminNotificationService, // PRODUCTION-READY IMPROVEMENT: Export for use in other modules
    JwtAuthGuard,
    RolesGuard,
    ResourceOwnershipGuard,
    TenantIsolationGuard,
  ],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Apply tenant context middleware to all routes
    // Automatically injects tenant context for merchants
    consumer.apply(TenantContextMiddleware).forRoutes('*');
  }
}
