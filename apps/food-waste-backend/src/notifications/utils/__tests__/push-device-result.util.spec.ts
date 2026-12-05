/**
 * What one device's answer means. Codes are firebase-admin 14.5.1's
 * MessagingClientErrorCode values. Anything without a messaging/ code (a
 * socket hang up, app/network-timeout) is ambiguous: the request may have
 * reached FCM and been delivered, so the engine never sends it again.
 */
import { FirebaseMessagingError } from 'firebase-admin/messaging';

import { NotificationFailure } from '../../notifications.constants';
import {
  classifyFcmError,
  type DeviceDispatchResult,
  hashToken,
  legacyResultOf,
} from '../push-device-result.util';

const fcm = (code: string) => Object.assign(new Error(code), { code });

/**
 * The error `getMessaging().send` really rejects with, made by the SDK's own
 * factory: the one its request handler calls on an FCM error response
 * (messaging-errors-internal.js). Its `code` is a getter on the prototype over
 * `errorInfo.code`, not an own property as on the hand-built `fcm()` errors
 * above. The factory is internal, so it is not in the typings.
 */
const sdkError = (serverErrorCode: string): unknown =>
  (
    FirebaseMessagingError as unknown as {
      fromServerError: (code: string) => FirebaseMessagingError;
    }
  ).fromServerError(serverErrorCode);

describe('classifyFcmError', () => {
  it.each([
    'messaging/registration-token-not-registered',
    'messaging/invalid-registration-token',
    'messaging/mismatched-credential',
    // A web browser's Installation ID (FID) FCM no longer knows (firebase-admin
    // maps FCM's UNREGISTERED for a `fid` message to this code).
    'messaging/installation-id-not-registered',
  ])('%s is a dead token', code => {
    expect(classifyFcmError(fcm(code))).toBe('invalid');
  });

  it.each([
    'messaging/server-unavailable',
    'messaging/internal-error',
    'messaging/message-rate-exceeded',
    'messaging/device-message-rate-exceeded',
  ])('%s is transient', code => {
    expect(classifyFcmError(fcm(code))).toBe('transient');
  });

  it.each(['messaging/invalid-argument', 'messaging/invalid-payload', 'messaging/unknown-error'])(
    '%s is an answered error',
    code => {
      expect(classifyFcmError(fcm(code))).toBe('error');
    },
  );

  it.each([
    ['UNREGISTERED', 'invalid'],
    ['UNREGISTERED_FID', 'invalid'],
    ['INVALID_ARGUMENT', 'error'],
    ['UNAVAILABLE', 'transient'],
    ['QUOTA_EXCEEDED', 'transient'],
  ])('the SDK error for FCM status %s is %s', (status, expected) => {
    expect(classifyFcmError(sdkError(status))).toBe(expected);
  });

  it.each([
    ['a plain Error', new Error('socket hang up')],
    ['a network timeout', fcm('app/network-timeout')],
    ['nothing at all', undefined],
    ['null', null],
    ['a string', 'boom'],
  ])('%s is ambiguous', (_c, error) => {
    expect(classifyFcmError(error)).toBe('ambiguous');
  });
});

describe('hashToken', () => {
  it('is the sha256 hex of the token, never the token itself', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('legacyResultOf', () => {
  const device = (
    result: DeviceDispatchResult['result'],
    extra: Partial<DeviceDispatchResult> = {},
  ) => ({ tokenHash: 'h', result, ...extra }) as DeviceDispatchResult;

  it('no device is the permanent NO_DEVICE_TOKENS failure, as before', () => {
    expect(legacyResultOf([])).toEqual({
      success: false,
      error: NotificationFailure.NO_DEVICE_TOKENS,
    });
  });

  it('one accepted device is a success with its message id, whatever the others did', () => {
    expect(
      legacyResultOf([
        device('invalid', { errorMessage: 'gone' }),
        device('accepted', { fcmMessageId: 'm2' }),
      ]),
    ).toEqual({ success: true, messageId: 'm2', deliveryStatus: 'sent' });
  });

  it('no accepted device is a failure with the first error, so the legacy retry still runs', () => {
    expect(
      legacyResultOf([
        device('transient', { errorMessage: 'unavailable' }),
        device('ambiguous', { errorMessage: 'hang up' }),
      ]),
    ).toEqual({ success: false, error: 'unavailable' });
  });

  it('an accepted device with no message id is a success without a messageId key', () => {
    expect(legacyResultOf([device('accepted')])).toStrictEqual({
      success: true,
      deliveryStatus: 'sent',
    });
  });

  it('no accepted device: the first device that has an error message names the failure', () => {
    expect(
      legacyResultOf([device('transient'), device('ambiguous', { errorMessage: 'hang up' })]),
    ).toEqual({ success: false, error: 'hang up' });
  });

  it('no accepted device and no error message is a failure with a generic one', () => {
    expect(legacyResultOf([device('transient'), device('ambiguous')])).toEqual({
      success: false,
      error: 'Push notification failed',
    });
  });
});
