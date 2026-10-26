import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { AdminUserDeletedEvent } from '../../common/events/admin-user.events';
import { SocialPostsService } from '../social-posts.service';

/**
 * Account erasure deletes the customer's post links (SocialPostsService
 * `eraseForUser`): a link names their account on another platform. Only an
 * erasure (`hardDelete`: erased at once, or anonymised 30 days after closing),
 * not a closing, which an admin can still undo; the daily anonymisation task
 * emits the event again with `hardDelete` when it erases a closed account.
 * Never throws: the erasure itself stands, and the id is logged to re-run it.
 */
@Injectable()
export class SocialPostsAdminUserEventsListener {
  private readonly logger = new Logger('SocialPostsAdminUserEventsListener');

  constructor(private readonly socialPosts: SocialPostsService) {}

  @OnEvent('admin.user.deleted')
  async handleUserDeleted(event: AdminUserDeletedEvent): Promise<void> {
    if (!event.hardDelete) {
      return;
    }
    try {
      const erased = await this.socialPosts.eraseForUser(event.userId);
      this.logger.log(`Erased ${erased} social post link(s) of user ${event.userId}`);
    } catch (error) {
      this.logger.error(`Failed to erase social post links of deleted user ${event.userId}`, error);
    }
  }
}
