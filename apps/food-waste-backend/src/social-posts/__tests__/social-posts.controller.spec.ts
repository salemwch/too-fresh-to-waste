/**
 * The guards on the social post routes, read from the metadata Nest acts on
 * (not from the source text): sending a link is rate-limited per IP, and the
 * moderation routes are for admins and moderators only. The integration spec
 * stubs the rate limit (it sends more than its quota), so this is where its
 * presence is proven.
 */
import { UserRole } from '@foodwaste/shared';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { RateLimitGuard } from '../../common/validators/RateLimitGuard';
import { SocialPostsController, SocialPostsModerationController } from '../social-posts.controller';

const reflector = new Reflector();

const guardsOf = (target: object): unknown[] =>
  reflector.get<unknown[] | undefined>(GUARDS_METADATA, target as never) ?? [];

describe('social post route guards', () => {
  it('rate-limits sending a link, and only that route', () => {
    expect(guardsOf(SocialPostsController.prototype.submit)).toContain(RateLimitGuard);
    expect(guardsOf(SocialPostsController.prototype.getBox)).not.toContain(RateLimitGuard);
  });

  it('signs in and checks the role before any customer route, for customers only', () => {
    expect(guardsOf(SocialPostsController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(reflector.get(ROLES_KEY, SocialPostsController)).toEqual([UserRole.CONSUMER]);
  });

  it('lets only admins and moderators read the queue and decide', () => {
    expect(guardsOf(SocialPostsModerationController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(reflector.get(ROLES_KEY, SocialPostsModerationController)).toEqual([
      UserRole.ADMIN,
      UserRole.MODERATOR,
    ]);
  });
});
