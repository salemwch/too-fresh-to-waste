import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { UserRegisteredEvent } from '../../common/events';
import { EstablishmentsService } from '../establishments.service';

@Injectable()
export class UserRegistrationListener {
  private readonly logger = new Logger(UserRegistrationListener.name);

  constructor(private readonly establishmentsService: EstablishmentsService) {}

  @OnEvent('user.registered')
  async handleUserRegisteredLegacy(event: UserRegisteredEvent): Promise<void> {
    await this.processUserRegistration(event);
  }

  private async processUserRegistration(event: UserRegisteredEvent): Promise<void> {
    try {
      if (event.role !== 'merchant' || !event.businessInfo) {
        return;
      }

      await this.establishmentsService.createFromSignup(
        event.businessInfo,
        event.userId,
        event.email,
        event.phoneNumber,
      );

      this.logger.log(`Establishment created from signup event for merchant: ${event.userId}`);
    } catch (error) {
      this.logger.error(
        `Failed to create establishment from signup event for user ${event.userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
