/**
 * The broadcast body was an interface the ValidationPipe could not see, so any
 * channel ('email', 'sms') and any length reached the fan-out to every active
 * user. plainToInstance + validate stands in for the global pipe.
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AdminBroadcastDto } from './notification-broadcast.dto';

const VALID = {
  title: 'Ramadan hours',
  body: 'Partners close later this month.',
  targetSegment: 'consumers',
  channel: 'push',
};

const invalidProperties = async (body: Record<string, unknown>): Promise<string[]> => {
  const errors = await validate(plainToInstance(AdminBroadcastDto, { ...VALID, ...body }));
  return errors.map(error => error.property);
};

describe('AdminBroadcastDto', () => {
  it.each(['push', 'in_app', 'both'])('accepts the %s channel', async channel => {
    expect(await invalidProperties({ channel })).toEqual([]);
  });

  it.each(['email', 'sms', ''])('rejects the %p channel', async channel => {
    expect(await invalidProperties({ channel })).toEqual(['channel']);
  });

  it.each(['admins', ''])('rejects the %p segment', async targetSegment => {
    expect(await invalidProperties({ targetSegment })).toEqual(['targetSegment']);
  });

  it.each([
    ['an empty title', { title: '' }, 'title'],
    ['a title over 200 characters', { title: 'x'.repeat(201) }, 'title'],
    ['an empty body', { body: '' }, 'body'],
    ['a body over 2000 characters', { body: 'x'.repeat(2001) }, 'body'],
  ])('rejects %s', async (_label, body, property) => {
    expect(await invalidProperties(body)).toEqual([property]);
  });
});
