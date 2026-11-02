import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { localeConfig } from '@/i18n/config';
import { notificationEngineService } from '@/services/notification-engine.service';
import {
  ENGINE_LOCALES,
  ENGINE_SETTINGS,
  engineMessages,
  engineStats,
  ok,
  refusal,
  renderEngine,
  settle,
  statCounts,
  statRates,
  statRow,
  type EngineTestLocale,
} from '@/test-support/notification-engine-fixtures';
import type { EngineCopy, EngineStats } from '@/types/notification-engine';

import { EnginePerformanceTab } from '../engine-performance-tab';
import { EngineRulesTab } from '../engine-rules-tab';
import { EngineWordingDialog } from '../engine-wording-dialog';

jest.mock('@/services/notification-engine.service', () => ({
  notificationEngineService: {
    getSettings: jest.fn(),
    saveSettings: jest.fn(),
    getHistory: jest.fn(),
    rollback: jest.fn(),
    getStats: jest.fn(),
    getCopy: jest.fn(),
    saveCopy: jest.fn(),
    previewExamples: jest.fn(),
    previewOffer: jest.fn(),
  },
}));

const service = notificationEngineService as jest.Mocked<typeof notificationEngineService>;

const COPY: EngineCopy = {
  version: 4,
  defaults: {
    en: {
      title: 'Back {emoji}',
      body: '{stock} at {shop}: {price}. {pickup}.',
      phrases: { stockScarce: 'Only {left} left' },
    },
    fr: {
      title: 'Retour {emoji}',
      body: '{stock} chez {shop} : {price}. {pickup}.',
      phrases: { stockScarce: 'Plus que {left}' },
    },
    ar: {
      title: 'رجع {emoji}',
      body: '{stock} في {shop}: {price}. {pickup}.',
      phrases: { stockScarce: 'بقي {left} فقط' },
    },
  },
  override: {},
  slots: [
    {
      slot: 'title',
      allowed: ['shop', 'price', 'stock', 'pickup', 'emoji'],
      required: [],
      urgency: false,
    },
    {
      slot: 'body',
      allowed: ['shop', 'price', 'stock', 'pickup', 'emoji'],
      required: ['shop', 'price', 'pickup'],
      urgency: false,
    },
  ],
  limits: { title: 50, body: 120, lead: 60 },
};

const FORM = (locale: string, body: string) => ({
  locale,
  slots: ['title', 'body'],
  title: 'Back 🥐',
  body,
  titleLength: 6,
  bodyLength: body.length,
  failures: [],
});

const counts = (sent: number) =>
  statCounts(sent, {
    opened: Math.round(sent * 0.3),
    attributedAfterOpen: 2,
    attributedWithoutOpen: 1,
    purchasedAfterOpen: 1,
    purchasedWithoutOpen: 1,
    skipped: { cap_reached: 12, quiet: 0 },
    failed: { no_device: 3 },
  });
const rates = statRates({ open: 0.3, attributed: 0.03, purchase: 0.02 });
const stats = (sent: number, rows: number): EngineStats =>
  engineStats(
    { counts: counts(sent), rates },
    rows === 0 ? [] : [statRow('2026-11-01', counts(sent))],
  );

const percent = (locale: EngineTestLocale, fraction: number) =>
  new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(fraction);

/** Matches an element whose own text is `text`, ignoring the kind of space (Intl puts U+202F before % in French). */
const byText = (text: string) => (_content: string, element: Element | null) =>
  element?.children.length === 0 &&
  element.textContent?.replace(/s/gu, '') === text.replace(/s/gu, '');

beforeEach(() => {
  jest.clearAllMocks();
  service.getSettings.mockResolvedValue(ok(ENGINE_SETTINGS));
  service.getCopy.mockResolvedValue(ok(COPY));
  service.getHistory.mockResolvedValue(ok({ versions: [ENGINE_SETTINGS] }));
  service.previewExamples.mockResolvedValue(
    ok({
      forms: [
        FORM('en', 'Only 3 left at Le Délice'),
        FORM('fr', 'Plus que 3'),
        FORM('ar', 'بقي 3'),
      ],
      violations: [],
    }),
  );
});

describe.each(ENGINE_LOCALES)('EngineRulesTab (%s)', locale => {
  const label = (field: keyof ReturnType<typeof engineMessages>['rules']['fields']) =>
    engineMessages(locale).rules.fields[field].label;

  it('shows the saved values and refuses an out-of-bounds number in words, without a request', async () => {
    renderEngine(locale, <EngineRulesTab />);
    const waves = await screen.findByLabelText(label('maxWaves'));
    expect(waves).toHaveValue(3);

    fireEvent.change(waves, { target: { value: '9' } });
    fireEvent.blur(waves);
    expect(
      await screen.findByText(
        engineMessages(locale).rules.errors.range.replace('{min}', '1').replace('{max}', '5'),
      ),
    ).toBeInTheDocument();
    expect(waves).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(screen.getByLabelText(engineMessages(locale).rules.save.reason), {
      target: { value: 'test' },
    });
    fireEvent.click(screen.getByRole('button', { name: /5/ }));
    await settle();
    expect(service.saveSettings).not.toHaveBeenCalled();
  });

  it('asks for a reason before saving a change', async () => {
    renderEngine(locale, <EngineRulesTab />);
    fireEvent.change(await screen.findByLabelText(label('maxWaves')), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /5/ }));
    expect(await screen.findByText(engineMessages(locale).rules.errors.reason)).toBeInTheDocument();
    await settle();
    expect(service.saveSettings).not.toHaveBeenCalled();
  });

  it('saves the whole draft on the version it was made on', async () => {
    service.saveSettings.mockResolvedValue(ok({ ...ENGINE_SETTINGS, version: 5 }));
    renderEngine(locale, <EngineRulesTab />);
    fireEvent.change(await screen.findByLabelText(label('maxWaves')), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(engineMessages(locale).rules.save.reason), {
      target: { value: ' fewer waves ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /5/ }));
    await waitFor(() =>
      expect(service.saveSettings).toHaveBeenCalledWith({
        baseVersion: 4,
        reason: 'fewer waves',
        settings: { ...ENGINE_SETTINGS.settings, maxWaves: 2 },
      }),
    );
  });

  it('drops the draft and says so when someone saved first (409)', async () => {
    service.saveSettings.mockRejectedValue(refusal(409, { code: 'CONFLICT', message: 'x' }));
    renderEngine(locale, <EngineRulesTab />);
    const waves = await screen.findByLabelText(label('maxWaves'));
    fireEvent.change(waves, { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(engineMessages(locale).rules.save.reason), {
      target: { value: 'r' },
    });
    fireEvent.click(screen.getByRole('button', { name: /5/ }));
    expect(await screen.findByText(engineMessages(locale).rules.staleVersion)).toBeInTheDocument();
    expect(screen.getByLabelText(label('maxWaves'))).toHaveValue(3);
  });

  it('shows the server refusal of quiet hours on the field, keeping the draft', async () => {
    service.saveSettings.mockRejectedValue(
      refusal(400, {
        code: 'VALIDATION_FAILED',
        message: 'm',
        errors: [
          {
            field: 'settings.quietHours',
            code: 'NOTIFICATION_QUIET_HOURS_TOO_SHORT',
            message: `${locale}: too short`,
          },
        ],
      }),
    );
    renderEngine(locale, <EngineRulesTab />);
    fireEvent.change(await screen.findByLabelText(label('maxWaves')), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(engineMessages(locale).rules.save.reason), {
      target: { value: 'r' },
    });
    fireEvent.click(screen.getByRole('button', { name: /5/ }));
    expect(await screen.findByText(`${locale}: too short`)).toBeInTheDocument();
    expect(screen.getByLabelText(label('maxWaves'))).toHaveValue(2);
  });

  it('says the settings could not be read, with a retry that reads again', async () => {
    service.getSettings.mockRejectedValueOnce(
      refusal(503, {
        code: 'NOTIFICATION_SETTINGS_UNAVAILABLE',
        message: `${locale}: unavailable`,
      }),
    );
    renderEngine(locale, <EngineRulesTab />);
    expect(await screen.findByText(`${locale}: unavailable`)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: engineMessages(locale).rules.loadError.retry }),
    );
    expect(await screen.findByLabelText(label('maxWaves'))).toHaveValue(3);
  });
});

describe.each(ENGINE_LOCALES)('EngineWordingDialog (%s)', locale => {
  it('shows a server violation on its slot in the editor’s words, and counts it on its language', async () => {
    service.previewExamples.mockResolvedValue(
      ok({
        forms: [FORM('en', 'x')],
        violations: [
          {
            field: 'copy.fr.body',
            code: 'NOTIFICATION_COPY_TOKEN_REQUIRED',
            params: { token: '{pickup}', slot: 'body', locale: 'fr' },
            message: 'The body wording in fr must include {pickup}.',
          },
        ],
      }),
    );
    renderEngine(locale, <EngineWordingDialog onClose={() => undefined} />);
    const frTab = await screen.findByRole('tab', { name: /Français/ });
    expect(await within(frTab).findByText('1')).toBeInTheDocument();
    fireEvent.mouseDown(frTab);
    fireEvent.click(frTab);
    const expected = engineMessages(
      locale,
    ).wording.violations.NOTIFICATION_COPY_TOKEN_REQUIRED.replace('{token}', '{pickup}');
    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(/The body wording in fr/)).not.toBeInTheDocument();
  });

  it('sends only the changed slots, on the version it was loaded on', async () => {
    // A slot changed in one language must be written in all three (the server refuses
    // NOTIFICATION_COPY_LOCALE_MISSING otherwise), so the draft changes the title in each.
    service.saveCopy.mockResolvedValue(ok({ ...COPY, version: 5 }));
    renderEngine(locale, <EngineWordingDialog onClose={() => undefined} />);
    const titles = {
      en: 'Your bag is back {emoji}',
      fr: 'Votre panier est là {emoji}',
      ar: 'سلتك عادت {emoji}',
    };
    for (const l of ['en', 'fr', 'ar'] as const) {
      const tab = await screen.findByRole('tab', { name: new RegExp(localeConfig[l].nativeName) });
      fireEvent.mouseDown(tab);
      fireEvent.click(tab);
      const title = await screen.findByLabelText(
        new RegExp(engineMessages(locale).wording.slots.title.label),
      );
      fireEvent.change(title, { target: { value: titles[l] } });
    }
    fireEvent.change(screen.getByLabelText(engineMessages(locale).wording.reason), {
      target: { value: 'warmer' },
    });
    fireEvent.click(screen.getByRole('button', { name: /5/ }));
    await waitFor(() =>
      expect(service.saveCopy).toHaveBeenCalledWith({
        baseVersion: 4,
        reason: 'warmer',
        copy: { en: { title: titles.en }, fr: { title: titles.fr }, ar: { title: titles.ar } },
      }),
    );
  });

  it('keeps the draft and shows each refusal when the save is refused', async () => {
    service.saveCopy.mockRejectedValue(
      refusal(400, {
        code: 'VALIDATION_FAILED',
        message: 'm',
        errors: [
          {
            field: 'copy.en.title',
            code: 'NOTIFICATION_COPY_EMOJI',
            message: 'server words',
            params: { slot: 'title', locale: 'en' },
          },
        ],
      }),
    );
    renderEngine(locale, <EngineWordingDialog onClose={() => undefined} />);
    const title = await screen.findByLabelText(
      new RegExp(engineMessages(locale).wording.slots.title.label),
    );
    fireEvent.change(title, { target: { value: 'Back 🥐🥐' } });
    fireEvent.change(screen.getByLabelText(engineMessages(locale).wording.reason), {
      target: { value: 'r' },
    });
    fireEvent.click(screen.getByRole('button', { name: /5/ }));
    expect(
      await screen.findByText(engineMessages(locale).wording.violations.NOTIFICATION_COPY_EMOJI),
    ).toBeInTheDocument();
    expect(title).toHaveValue('Back 🥐🥐');
  });

  it('checks an offer id before asking the server for it', async () => {
    renderEngine(locale, <EngineWordingDialog onClose={() => undefined} />);
    const offerTab = await screen.findByRole('tab', {
      name: engineMessages(locale).wording.preview.offer,
    });
    fireEvent.mouseDown(offerTab);
    fireEvent.click(offerTab);
    fireEvent.change(await screen.findByLabelText(engineMessages(locale).wording.preview.offerId), {
      target: { value: 'not-an-id' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: engineMessages(locale).wording.preview.show }),
    );
    expect(
      await screen.findByText(engineMessages(locale).wording.preview.offerInvalid),
    ).toBeInTheDocument();
    await settle();
    expect(service.previewOffer).not.toHaveBeenCalled();
  });
});

describe.each(ENGINE_LOCALES)('EnginePerformanceTab (%s)', locale => {
  const perf = () => engineMessages(locale).performance;

  it('holds back the rates under 100 sent and says why', async () => {
    service.getStats.mockResolvedValue(ok(stats(99, 1)));
    renderEngine(locale, <EnginePerformanceTab />);
    expect(
      await screen.findByText(perf().notEnough.replace('{sent}', '99').replace('{min}', '100')),
    ).toBeInTheDocument();
    expect(screen.queryByText(byText(percent(locale, 0.3)))).not.toBeInTheDocument();
  });

  it('shows the rates from 100 sent', async () => {
    service.getStats.mockResolvedValue(ok(stats(100, 1)));
    renderEngine(locale, <EnginePerformanceTab />);
    expect(await screen.findByText(byText(percent(locale, 0.3)))).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(perf().notEnough.slice(0, 12)))).not.toBeInTheDocument();
  });

  it('names each skip and failure reason, and never prints a raw code', async () => {
    service.getStats.mockResolvedValue(ok(stats(120, 1)));
    renderEngine(locale, <EnginePerformanceTab />);
    expect(await screen.findByText(engineMessages(locale).reasons.cap_reached)).toBeInTheDocument();
    expect(screen.getByText(engineMessages(locale).reasons.no_device)).toBeInTheDocument();
    expect(screen.queryByText('cap_reached')).not.toBeInTheDocument();
  });

  it('tells an empty period from a failed read', async () => {
    service.getStats.mockResolvedValueOnce(ok(stats(0, 0)));
    const { unmount } = renderEngine(locale, <EnginePerformanceTab />);
    expect(await screen.findByText(perf().empty.title)).toBeInTheDocument();
    unmount();

    service.getStats.mockRejectedValueOnce(new Error('Network Error'));
    renderEngine(locale, <EnginePerformanceTab />);
    expect(await screen.findByText(perf().loadError.title)).toBeInTheDocument();
    expect(screen.queryByText(perf().empty.title)).not.toBeInTheDocument();
  });

  it('asks for the last 30 Tunis days by default and 7 on request', async () => {
    service.getStats.mockResolvedValue(ok(stats(0, 0)));
    renderEngine(locale, <EnginePerformanceTab />);
    await waitFor(() => expect(service.getStats).toHaveBeenCalledTimes(1));
    const [from30, to30] = service.getStats.mock.calls[0] ?? [];
    expect((Date.parse(`${to30}T00:00:00Z`) - Date.parse(`${from30}T00:00:00Z`)) / 86_400_000).toBe(
      29,
    );
    const seven = screen.getByRole('tab', { name: perf().range.replace('{days}', '7') });
    fireEvent.mouseDown(seven);
    fireEvent.click(seven);
    await waitFor(() => expect(service.getStats).toHaveBeenCalledTimes(2));
    const [from7, to7] = service.getStats.mock.calls[1] ?? [];
    expect((Date.parse(`${to7}T00:00:00Z`) - Date.parse(`${from7}T00:00:00Z`)) / 86_400_000).toBe(
      6,
    );
  });
});
