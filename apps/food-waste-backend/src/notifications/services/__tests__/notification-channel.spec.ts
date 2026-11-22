/**
 * The channel a notification is filed under (`Notification.channel`), which
 * the in-app list groups by. Every leaderboard trigger is filed under the
 * leaderboard channel; an unmapped trigger falls to ADMIN, so a trigger left
 * out of the map would silently land among the admin notices.
 *
 * `getChannelFromTrigger` is a pure lookup with no collaborators: called on
 * the prototype, so the service's dependencies do not have to be built.
 */
import { NotificationChannel, NotificationTrigger } from '../../types/notification.types';
import { NotificationService } from '../notification.service';

const channelOf = (trigger: string): NotificationChannel =>
  (
    NotificationService.prototype['getChannelFromTrigger'] as (t: string) => NotificationChannel
  ).call(undefined, trigger);

describe('the channel a notification is filed under', () => {
  it.each([
    NotificationTrigger.LEADERBOARD_UNDER_ATTACK,
    NotificationTrigger.LEADERBOARD_DETHRONED,
    NotificationTrigger.SEASON_PRIZE_WON,
    NotificationTrigger.SEASON_QUALIFY_REMINDER,
  ])('files %s under the leaderboard', trigger => {
    expect(channelOf(trigger)).toBe(NotificationChannel.LEADERBOARD);
  });

  it('files a social post decision under order updates, not admin', () => {
    expect(channelOf(NotificationTrigger.SOCIAL_POST_DECIDED)).toBe(
      NotificationChannel.ORDER_UPDATES,
    );
  });

  it.each([NotificationTrigger.ORDER_CANCELLED, NotificationTrigger.DRIVER_ORDER_CANCELLED])(
    'files %s under order updates, not admin',
    trigger => {
      expect(channelOf(trigger)).toBe(NotificationChannel.ORDER_UPDATES);
    },
  );

  it('files an unmapped trigger under admin', () => {
    expect(channelOf('not_a_trigger')).toBe(NotificationChannel.ADMIN);
  });
});
