/**
 * The request rules for driver reports and failed deliveries. The global
 * ValidationPipe runs with transform: true, which is what plainToInstance
 * stands in for here: JSON numbers sent as strings are read as numbers.
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  DRIVER_REPORT_ADMIN_NOTE_MAX,
  DRIVER_REPORT_NOTE_MAX,
  DRIVER_REPORT_REASONS,
  MAX_ACCURACY_METERS,
} from '../../constants/driver-report.constants';
import { FailDeliveryDto } from '../driver-cash.dto';
import {
  CreateDriverReportDto,
  DriverReportListQueryDto,
  ReviewDriverReportDto,
} from '../driver-report.dto';

type Dto = new () => object;

const failedProperties = async <T extends Dto>(cls: T, body: Record<string, unknown>) => {
  const dto = plainToInstance(cls, body);
  const errors = await validate(dto);
  return { dto: dto as InstanceType<T>, failed: errors.map(e => e.property) };
};

const UUID_V4 = '3b241101-e2bb-4255-8caf-4136c566a962';
const validReport = {
  clientReportId: UUID_V4,
  reason: 'CUSTOMER_UNREACHABLE',
  lat: 36.8065,
  lng: 10.1815,
};

const report = async (overrides: Record<string, unknown>) => {
  const result = await failedProperties(CreateDriverReportDto, { ...validReport, ...overrides });
  return result;
};

describe('CreateDriverReportDto', () => {
  it('accepts a report with a reason and a position', async () => {
    const { failed } = await report({});

    expect(failed).toEqual([]);
  });

  it.each(DRIVER_REPORT_REASONS.filter(reason => reason !== 'OTHER'))(
    'accepts %s without a note',
    async reason => {
      const { failed } = await report({ reason });

      expect(failed).toEqual([]);
    },
  );

  it('refuses a reason outside the list', async () => {
    const { failed } = await report({ reason: 'CUSTOMER_RUDE' });

    expect(failed).toEqual(['reason']);
  });

  describe('clientReportId', () => {
    it.each([
      ['missing', undefined],
      ['not a uuid', 'report-1'],
      ['a uuid v1', 'a8098c1a-f86e-11da-bd1a-00112444be1e'],
    ])('refuses one that is %s', async (_label, clientReportId) => {
      const { failed } = await report({ clientReportId });

      expect(failed).toEqual(['clientReportId']);
    });
  });

  describe('note', () => {
    it('is required for OTHER, which says nothing by itself', async () => {
      const { failed } = await report({ reason: 'OTHER' });

      expect(failed).toEqual(['note']);
    });

    it('refuses an empty note for OTHER', async () => {
      const { failed } = await report({ reason: 'OTHER', note: '' });

      expect(failed).toEqual(['note']);
    });

    it('accepts OTHER with the driver’s own words', async () => {
      const { failed } = await report({ reason: 'OTHER', note: 'Gate locked' });

      expect(failed).toEqual([]);
    });

    it('is checked when sent with another reason: "" is refused, not ignored', async () => {
      const { failed } = await report({ note: '' });

      expect(failed).toEqual(['note']);
    });

    it('accepts exactly the maximum length and refuses one more', async () => {
      const atMax = await report({ note: 'a'.repeat(DRIVER_REPORT_NOTE_MAX) });
      const overMax = await report({ note: 'a'.repeat(DRIVER_REPORT_NOTE_MAX + 1) });

      expect(atMax.failed).toEqual([]);
      expect(overMax.failed).toEqual(['note']);
    });
  });

  describe('position', () => {
    it('is required: a report says where the driver was', async () => {
      const { failed } = await report({ lat: undefined, lng: undefined });

      expect(failed).toEqual(['lat', 'lng']);
    });

    it.each([
      ['lat', 90.0001],
      ['lat', -90.0001],
      ['lng', 180.0001],
      ['lng', -180.0001],
    ])('refuses %s %d, off the globe', async (field, value) => {
      const { failed } = await report({ [field]: value });

      expect(failed).toEqual([field]);
    });

    it('accepts the edges of the globe', async () => {
      const { failed } = await report({ lat: -90, lng: 180 });

      expect(failed).toEqual([]);
    });

    it('reads coordinates sent as strings as numbers', async () => {
      const { dto, failed } = await report({ lat: '36.8', lng: '10.18' });

      expect(failed).toEqual([]);
      expect(dto.lat).toBe(36.8);
      expect(dto.lng).toBe(10.18);
    });
  });

  describe('accuracyMeters', () => {
    it.each([0, MAX_ACCURACY_METERS])('accepts %d', async accuracyMeters => {
      const { failed } = await report({ accuracyMeters });

      expect(failed).toEqual([]);
    });

    it.each([-1, MAX_ACCURACY_METERS + 1, 'NaN', 'Infinity'])(
      'refuses %s',
      async accuracyMeters => {
        const { failed } = await report({ accuracyMeters });

        expect(failed).toEqual(['accuracyMeters']);
      },
    );
  });
});

describe('FailDeliveryDto position', () => {
  const fail = async (body: Record<string, unknown>) => {
    const result = await failedProperties(FailDeliveryDto, {
      reason: 'CUSTOMER_UNREACHABLE',
      recovery: 'RECOVERABLE_PENDING',
      ...body,
    });
    return result;
  };

  it('accepts neither coordinate: an app from before reports sends none', async () => {
    const { failed } = await fail({});

    expect(failed).toEqual([]);
  });

  it('accepts both coordinates', async () => {
    const { failed } = await fail({ lat: 36.8, lng: 10.18 });

    expect(failed).toEqual([]);
  });

  it('refuses lat without lng', async () => {
    const { failed } = await fail({ lat: 36.8 });

    expect(failed).toEqual(['lng']);
  });

  it('refuses lng without lat', async () => {
    const { failed } = await fail({ lng: 10.18 });

    expect(failed).toEqual(['lat']);
  });

  it('refuses a coordinate off the globe', async () => {
    const { failed } = await fail({ lat: 91, lng: 10.18 });

    expect(failed).toEqual(['lat']);
  });
});

describe('DriverReportListQueryDto', () => {
  const query = async (body: Record<string, unknown>) => {
    const result = await failedProperties(DriverReportListQueryDto, body);
    return result;
  };

  it('defaults to the first page of 20', async () => {
    const { dto, failed } = await query({});

    expect(failed).toEqual([]);
    expect(dto.page).toBe(1);
    expect(dto.limit).toBe(20);
  });

  it('reads the query string as numbers and filters', async () => {
    const { dto, failed } = await query({
      page: '3',
      limit: '100',
      reviewStatus: 'OPEN',
      kind: 'FAILURE',
    });

    expect(failed).toEqual([]);
    expect(dto.page).toBe(3);
    expect(dto.limit).toBe(100);
  });

  it.each([
    ['page', '0'],
    ['page', '1.5'],
    ['limit', '0'],
    ['limit', '101'],
    ['reviewStatus', 'CLOSED'],
    ['kind', 'CANCEL'],
  ])('refuses %s=%s', async (field, value) => {
    const { failed } = await query({ [field]: value });

    expect(failed).toEqual([field]);
  });
});

describe('ReviewDriverReportDto', () => {
  const review = async (body: Record<string, unknown>) => {
    const result = await failedProperties(ReviewDriverReportDto, body);
    return result;
  };

  it('only ever marks a report reviewed', async () => {
    expect((await review({ reviewStatus: 'REVIEWED' })).failed).toEqual([]);
    expect((await review({ reviewStatus: 'OPEN' })).failed).toEqual(['reviewStatus']);
  });

  it('accepts an admin note up to its maximum and refuses one more', async () => {
    const atMax = await review({
      reviewStatus: 'REVIEWED',
      adminNote: 'a'.repeat(DRIVER_REPORT_ADMIN_NOTE_MAX),
    });
    const overMax = await review({
      reviewStatus: 'REVIEWED',
      adminNote: 'a'.repeat(DRIVER_REPORT_ADMIN_NOTE_MAX + 1),
    });

    expect(atMax.failed).toEqual([]);
    expect(overMax.failed).toEqual(['adminNote']);
  });
});
