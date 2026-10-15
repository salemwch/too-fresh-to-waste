/**
 * The careers application contract (.claude/work/careers-applications.md),
 * rule by rule: what the endpoint accepts and what it turns away with a 400.
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateCareerApplicationDto } from '../dto/create-career-application.dto';

const valid = {
  name: 'Amira Ben Salah',
  email: 'amira@example.com',
  position: 'brand',
  letter: 'I run community programmes and want to bring that to fighting food waste here.',
  consent: true,
};

async function errorsFor(body: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(CreateCareerApplicationDto, body);
  const errors = await validate(dto);
  return errors.map(e => e.property);
}

describe('CreateCareerApplicationDto', () => {
  it('accepts a complete, valid application', async () => {
    expect(await errorsFor(valid)).toEqual([]);
  });

  it('accepts every optional field when well formed', async () => {
    expect(
      await errorsFor({
        ...valid,
        phone: '+216 (20) 123-456',
        profileUrl: 'https://www.linkedin.com/in/amira',
        locale: 'ar',
        website: '',
      }),
    ).toEqual([]);
  });

  it('trims the name and lower-cases the email before storing', () => {
    const dto = plainToInstance(CreateCareerApplicationDto, {
      ...valid,
      name: '  Amira  ',
      email: '  Amira@Example.COM ',
    });

    expect(dto.name).toBe('Amira');
    expect(dto.email).toBe('amira@example.com');
  });

  it('keeps the name on one line, since it becomes part of an email subject header', () => {
    const dto = plainToInstance(CreateCareerApplicationDto, {
      ...valid,
      name: ' Amira\r\nBcc: x@example.com\t Ben  Salah ',
    });

    expect(dto.name).toBe('Amira Bcc: x@example.com Ben Salah');
    expect(dto.name).not.toMatch(/[\r\n\t]/);
  });

  it.each([
    ['name', { name: 'A' }],
    ['name', { name: '   ' }],
    ['name', { name: 'x'.repeat(121) }],
    ['email', { email: 'not-an-email' }],
    ['phone', { phone: '20 12 abc' }],
    ['phone', { phone: '1'.repeat(31) }],
    ['position', { position: 'ceo' }],
    ['profileUrl', { profileUrl: 'http://example.com/me' }],
    ['profileUrl', { profileUrl: 'javascript:alert(1)' }],
    ['letter', { letter: 'Too short.' }],
    ['letter', { letter: 'x'.repeat(4001) }],
    ['consent', { consent: false }],
    ['consent', { consent: 'true' }],
    ['locale', { locale: 'de' }],
  ])('rejects a bad %s (%j)', async (field, override) => {
    expect(await errorsFor({ ...valid, ...override })).toContain(field);
  });

  it.each([
    ['a long string', 'x'.repeat(5000)],
    ['a number', 42],
    ['an object', { url: 'http://spam.example' }],
  ])('never rejects the honeypot, whatever a bot puts in it (%s)', async (_kind, website) => {
    // A 400 naming `website` would tell a bot which field is the trap.
    expect(await errorsFor({ ...valid, website })).toEqual([]);
  });

  it('counts the letter in characters as validator.js does, so emoji are one each', async () => {
    // 50 emoji are 100 UTF-16 units; the web form counts them the same way.
    expect(await errorsFor({ ...valid, letter: '🍞'.repeat(50) })).toEqual([]);
    expect(await errorsFor({ ...valid, letter: '🍞'.repeat(49) })).toContain('letter');
  });

  it.each(['name', 'email', 'position', 'letter', 'consent'])('requires %s', async field => {
    const body: Record<string, unknown> = { ...valid };
    delete body[field];

    expect(await errorsFor(body)).toContain(field);
  });
});
