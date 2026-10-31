/**
 * The device token drives an `updateMany` across every account (a token
 * belongs to whoever registered it last), so an empty or oversized one must
 * never reach it. plainToInstance + validate stands in for the global pipe
 * (the same stand-in as admin/dto/notification-broadcast.dto.spec.ts).
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AddDeviceTokenDto } from '../dto/notification-preference.dto';

const invalidProperties = async (body: Record<string, unknown>): Promise<string[]> => {
  const errors = await validate(plainToInstance(AddDeviceTokenDto, body));
  return errors.map(error => error.property);
};

describe('AddDeviceTokenDto.deviceToken', () => {
  it.each([
    ['a typical token', 'fcm-token:APA91b'],
    ['one character', 'x'],
    ['exactly 4096 characters', 'x'.repeat(4096)],
  ])('accepts %s', async (_label, deviceToken) => {
    expect(await invalidProperties({ deviceToken })).toEqual([]);
  });

  it.each([
    ['empty', ''],
    ['4097 characters', 'x'.repeat(4097)],
    ['missing', undefined],
    ['a number', 12345],
  ])('refuses a token that is %s', async (_label, deviceToken) => {
    expect(await invalidProperties({ deviceToken })).toEqual(['deviceToken']);
  });
});

describe('AddDeviceTokenDto.offersChannel', () => {
  it.each(['enabled', 'disabled', 'unknown', 'unsupported', undefined])(
    'accepts %j',
    async offersChannel => {
      const body = {
        deviceToken: 'tok',
        ...(offersChannel !== undefined ? { offersChannel } : {}),
      };
      expect(await invalidProperties(body)).toEqual([]);
    },
  );

  it.each(['off', 'DISABLED', '', 0])('refuses %j', async offersChannel => {
    expect(await invalidProperties({ deviceToken: 'tok', offersChannel })).toEqual([
      'offersChannel',
    ]);
  });
});

describe('AddDeviceTokenDto.osPermission', () => {
  it.each(['granted', 'denied', 'unknown', undefined])('accepts %j', async osPermission => {
    const body = { deviceToken: 'tok', ...(osPermission !== undefined ? { osPermission } : {}) };
    expect(await invalidProperties(body)).toEqual([]);
  });

  it.each(['maybe', 'GRANTED', 1])('refuses %j', async osPermission => {
    expect(await invalidProperties({ deviceToken: 'tok', osPermission })).toEqual(['osPermission']);
  });
});
