/**
 * JSON carries the reactivation date as a string. Without the transform the
 * service received a string and failed on reactivationDate.getTime() after the
 * suspension was already saved. The global ValidationPipe runs with
 * transform: true, which is what plainToInstance stands in for here.
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { EstablishmentStatus } from '../../establishments/schemas/establishment.schema';

import { UpdateEstablishmentStatusDto } from './establishment-management.dto';

const build = async (body: Record<string, unknown>) => {
  const dto = plainToInstance(UpdateEstablishmentStatusDto, {
    status: EstablishmentStatus.SUSPENDED,
    reason: 'Hygiene inspection',
    ...body,
  });
  const errors = await validate(dto);
  return { dto, errors: errors.map(e => e.property) };
};

describe('UpdateEstablishmentStatusDto.reactivationDate', () => {
  it('turns the ISO string JSON delivers into a Date', async () => {
    const { dto, errors } = await build({ reactivationDate: '2026-12-31T23:59:59.000Z' });

    expect(errors).toEqual([]);
    expect(dto.reactivationDate).toBeInstanceOf(Date);
    expect(dto.reactivationDate?.toISOString()).toBe('2026-12-31T23:59:59.000Z');
  });

  it('rejects a value that is not a date', async () => {
    const { errors } = await build({ reactivationDate: 'next tuesday' });

    expect(errors).toContain('reactivationDate');
  });

  it('is optional: a suspension with no date is valid', async () => {
    const { dto, errors } = await build({});

    expect(errors).toEqual([]);
    expect(dto.reactivationDate).toBeUndefined();
  });
});
