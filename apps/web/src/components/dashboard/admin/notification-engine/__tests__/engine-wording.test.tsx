import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { adminKeys } from '@/hooks/use-admin';
import { NOTIFICATION_RENDER_RULES } from '@foodwaste/shared';
import { notificationEngineService } from '@/services/notification-engine.service';
import {
  commonMessages,
  deferred,
  ENGINE_LOCALES,
  engineMessages,
  ok,
  refusal,
  renderEngine,
  settle,
  type EngineTestLocale,
} from '@/test-support/notification-engine-fixtures';
import type { CopyPreviewForm, EngineCopy } from '@/types/notification-engine';

import { unsavedChanges } from '@/lib/unsaved-changes';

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
    en: { title: 'Back {emoji}', body: '{stock} at {shop}: {price}. {pickup}.' },
    fr: { title: 'Retour {emoji}', body: '{stock} chez {shop} : {price}. {pickup}.' },
    ar: { title: 'رجع {emoji}', body: '{stock} في {shop}: {price}. {pickup}.' },
  },
  override: {},
  slots: [
    { slot: 'title', allowed: ['shop', 'emoji'], required: [], urgency: false },
    { slot: 'body', allowed: ['shop', 'price', 'pickup'], required: ['shop'], urgency: false },
  ],
  limits: { title: 50, body: 120, lead: 60 },
};

/** A wording with a stored title override in every language. */
const STORED = {
  en: { title: 'Hi {emoji}' },
  fr: { title: 'Salut {emoji}' },
  ar: { title: 'أهلا {emoji}' },
};
const COPY_STORED: EngineCopy = { ...COPY, override: STORED };

const form = (locale: string, title: string, failures: string[] = []): CopyPreviewForm => ({
  locale,
  slots: ['title', 'body'],
  title,
  body: `${title} body`,
  titleLength: title.length,
  bodyLength: title.length + 5,
  failures,
});
const EXAMPLES = { forms: [form('en', 'Example en'), form('fr', 'Example fr')], violations: [] };
const OFFER_ID = '6721f0aa11bb22cc33dd44ee';
const offer = (extra: Record<string, unknown> = {}) => ({
  forms: [form('en', 'Offer en'), form('fr', 'Offer fr'), form('ar', 'Offer ar')],
  violations: [],
  sendableNow: true,
  reason: null,
  ...extra,
});

// The phone preview builds `failures.${rule}` at runtime from this list: each needs its label.
describe.each(ENGINE_LOCALES)('preview failure labels (%s)', locale => {
  it.each([...NOTIFICATION_RENDER_RULES, 'other'])('%s has a label', rule => {
    const labels: Record<string, unknown> = engineMessages(locale).wording.preview.failures;
    expect(typeof labels[rule]).toBe('string');
    expect(String(labels[rule]).trim()).not.toBe('');
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  service.getCopy.mockResolvedValue(ok(COPY));
  service.previewExamples.mockResolvedValue(ok(EXAMPLES));
  service.previewOffer.mockResolvedValue(ok(offer()));
});

describe.each(ENGINE_LOCALES)('EngineWordingDialog (%s)', locale => {
  const w = () => engineMessages(locale as EngineTestLocale).wording;
  const open = (onClose: () => void = () => undefined) =>
    renderEngine(locale, <EngineWordingDialog onClose={onClose} />);
  const titleField = () => screen.findByLabelText(new RegExp(w().slots.title.label));
  const reasonField = () => screen.getByLabelText(w().reason);
  const saveButton = () =>
    screen.getByRole('button', { name: new RegExp(w().save.split('{version}')[0] ?? '') });
  const phone = () => screen.queryByRole('group', { name: w().preview.phone });
  const pick = (name: string) => {
    const tab = screen.getByRole('tab', { name });
    fireEvent.mouseDown(tab);
    fireEvent.click(tab);
  };
  const showOffer = async (id = OFFER_ID) => {
    pick(w().preview.offer);
    fireEvent.change(await screen.findByLabelText(w().preview.offerId), { target: { value: id } });
    fireEvent.click(screen.getByRole('button', { name: w().preview.show }));
  };

  describe('draft and save', () => {
    it('saves on the version the draft was started from, even when a newer one arrives mid-edit (409, not an overwrite)', async () => {
      service.saveCopy.mockRejectedValue(refusal(409, { code: 'CONFLICT', message: 'x' }));
      const { client } = open();
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      // A colleague's save lands through a refetch while this draft is open.
      act(() => client.setQueryData(adminKeys.engineCopy(), { ...COPY, version: 5 }));
      await settle(); // the cache notifies its observers on the next tick
      fireEvent.change(reasonField(), { target: { value: 'r' } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(service.saveCopy).toHaveBeenCalled());
      expect(service.saveCopy.mock.calls[0]?.[0].baseVersion).toBe(4);
    });

    it('sends the changed slots trimmed, closes and says so on success', async () => {
      service.saveCopy.mockResolvedValue(ok({ ...COPY, version: 5 }));
      const onClose = jest.fn();
      open(onClose);
      fireEvent.change(await titleField(), { target: { value: '  Mine {emoji} ' } });
      fireEvent.change(reasonField(), { target: { value: ' warmer ' } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(service.saveCopy).toHaveBeenCalledWith({
        baseVersion: 4,
        reason: 'warmer',
        copy: { en: { title: 'Mine {emoji}' } },
      });
      expect(await screen.findByText(w().saved.replace('{version}', '5'))).toBeInTheDocument();
    });

    it('a change of surrounding spaces alone is no change: nothing to save', async () => {
      service.getCopy.mockResolvedValue(ok(COPY_STORED));
      open();
      const title = await titleField();
      expect(title).toHaveValue('Hi {emoji}');
      fireEvent.change(title, { target: { value: ' Hi {emoji}  ' } });
      expect(saveButton()).toBeDisabled();
    });

    it('cannot be closed while the save is in flight, and the texts are read-only until it answers', async () => {
      const pending = deferred<never>();
      service.saveCopy.mockReturnValue(pending.promise);
      const onClose = jest.fn();
      open(onClose);
      const title = await titleField();
      fireEvent.change(title, { target: { value: 'Mine {emoji}' } });
      fireEvent.change(reasonField(), { target: { value: 'r' } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(service.saveCopy).toHaveBeenCalled());

      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      fireEvent.click(screen.getByRole('button', { name: w().cancel }));
      expect(onClose).not.toHaveBeenCalled();
      expect(title).toHaveAttribute('readonly');
      expect(reasonField()).toHaveAttribute('readonly');

      await act(async () => pending.resolve(ok({ ...COPY, version: 5 })));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('closes on Escape when no save is in flight', async () => {
      const onClose = jest.fn();
      open(onClose);
      await titleField();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows its close button disabled while the save is in flight', async () => {
      const pending = deferred<never>();
      service.saveCopy.mockReturnValue(pending.promise);
      open();
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      fireEvent.change(reasonField(), { target: { value: 'r' } });
      const close = screen.getByRole('button', { name: commonMessages(locale).close });
      expect(close).toBeEnabled();
      fireEvent.click(saveButton());
      await waitFor(() => expect(close).toBeDisabled());
      await act(async () => pending.resolve(ok({ ...COPY, version: 5 })));
    });

    it('drops the draft and loads the newer wording when someone saved first (409)', async () => {
      service.saveCopy.mockRejectedValue(refusal(409, { code: 'CONFLICT', message: 'x' }));
      service.getCopy
        .mockResolvedValueOnce(ok(COPY))
        .mockResolvedValue(ok({ ...COPY_STORED, version: 5 }));
      const onClose = jest.fn();
      open(onClose);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      fireEvent.change(reasonField(), { target: { value: 'r' } });
      fireEvent.click(saveButton());
      expect(await screen.findByText(w().staleVersion)).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByLabelText(new RegExp(w().slots.title.label))).toHaveValue('Hi {emoji}'),
      );
      expect(onClose).not.toHaveBeenCalled();
    });

    it('a slot reset to its default is no longer sent, and an untouched draft has nothing to save', async () => {
      open();
      const title = await titleField();
      fireEvent.change(title, { target: { value: 'Mine {emoji}' } });
      expect(saveButton()).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: w().reset }));
      expect(title).toHaveValue('Back {emoji}');
      expect(saveButton()).toBeDisabled();
    });
  });

  describe('unsaved changes (DESIGN.md §15.6)', () => {
    const leave = () => commonMessages(locale).unsavedChanges;
    const question = () =>
      screen.queryByText(leave().discardTitle.replace('{what}', w().unsavedWhat));
    const keep = () => screen.getByRole('button', { name: leave().stay });
    const escape = () =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    it.each([
      ['Escape', escape],
      ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: w().cancel }))],
      [
        'the close button',
        () => fireEvent.click(screen.getByRole('button', { name: commonMessages(locale).close })),
      ],
    ])(
      '%s with a changed text asks before discarding, and the safe answer has focus',
      async (_, how) => {
        const onClose = jest.fn();
        open(onClose);
        fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
        how();
        expect(question()).toBeInTheDocument();
        expect(keep()).toHaveFocus();
        expect(onClose).not.toHaveBeenCalled();
      },
    );

    it('"Keep editing" goes back to the draft as it was', async () => {
      const onClose = jest.fn();
      open(onClose);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      escape();
      fireEvent.click(keep());
      expect(question()).not.toBeInTheDocument();
      expect(screen.getByLabelText(new RegExp(w().slots.title.label))).toHaveValue('Mine {emoji}');
      expect(reasonField()).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('Escape on the question answers it: keep editing, not close', async () => {
      const onClose = jest.fn();
      open(onClose);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      escape();
      expect(question()).toBeInTheDocument();
      escape();
      expect(question()).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('"Discard changes" closes without saving', async () => {
      const onClose = jest.fn();
      open(onClose);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      escape();
      fireEvent.click(screen.getByRole('button', { name: leave().discard }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(service.saveCopy).not.toHaveBeenCalled();
    });

    it.each([
      ['typed back to the text it shows', 'Back {emoji}'],
      ['changed by spaces only', '  Back {emoji} '],
    ])(
      'a slot %s is not an unsaved change: it closes at once, with nothing to save',
      async (_, text) => {
        const onClose = jest.fn();
        open(onClose);
        const title = await titleField();
        fireEvent.change(title, { target: { value: 'Mine {emoji}' } });
        fireEvent.change(title, { target: { value: text } });
        expect(saveButton()).toBeDisabled();
        escape();
        expect(question()).not.toBeInTheDocument();
        expect(onClose).toHaveBeenCalledTimes(1);
      },
    );

    it('the question goes away when the change is undone while it is asked', async () => {
      const onClose = jest.fn();
      open(onClose);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      escape();
      expect(question()).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: w().reset }));
      await waitFor(() => expect(question()).not.toBeInTheDocument());
      expect(reasonField()).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('when another tab comes up under it (Back / Forward), a changed wording asks; an unchanged one closes', async () => {
      const onClose = jest.fn();
      const { rerender } = renderEngine(locale, <EngineWordingDialog onClose={onClose} active />);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      rerender(<EngineWordingDialog onClose={onClose} active={false} />);
      expect(
        await screen.findByText(leave().discardTitle.replace('{what}', w().unsavedWhat)),
      ).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();

      const clean = jest.fn();
      const second = renderEngine(locale, <EngineWordingDialog onClose={clean} active />);
      await waitFor(() =>
        expect(screen.getAllByLabelText(new RegExp(w().slots.title.label))).toHaveLength(2),
      );
      second.rerender(<EngineWordingDialog onClose={clean} active={false} />);
      await waitFor(() => expect(clean).toHaveBeenCalledTimes(1));
    });

    it('"Keep editing" under another tab keeps the dialog and its draft until the admin closes it', async () => {
      const onClose = jest.fn();
      const { rerender } = renderEngine(locale, <EngineWordingDialog onClose={onClose} active />);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      rerender(<EngineWordingDialog onClose={onClose} active={false} />);
      fireEvent.click(await screen.findByRole('button', { name: leave().stay }));
      expect(question()).not.toBeInTheDocument();
      expect(screen.getByLabelText(new RegExp(w().slots.title.label))).toHaveValue('Mine {emoji}');
      expect(onClose).not.toHaveBeenCalled();
    });

    it('while changed, it holds the page: a link, sign-out or language switch elsewhere asks first', async () => {
      open();
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      const go = jest.fn();
      act(() => unsavedChanges.leave(go, '/en/admin/users'));
      expect(
        await screen.findByText(leave().leaveTitle.replace('{what}', w().unsavedWhat)),
      ).toBeInTheDocument();
      expect(go).not.toHaveBeenCalled();
      act(() => unsavedChanges.cancel());

      fireEvent.click(screen.getByRole('button', { name: w().reset }));
      act(() => unsavedChanges.leave(go, '/en/admin/users'));
      expect(go).toHaveBeenCalledTimes(1);
    });

    it('a navigation asked while the save is in flight goes ahead once it is saved', async () => {
      const pending = deferred<never>();
      service.saveCopy.mockReturnValue(pending.promise);
      const onClose = jest.fn();
      open(onClose);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      fireEvent.change(reasonField(), { target: { value: 'r' } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(service.saveCopy).toHaveBeenCalled());
      const go = jest.fn();
      act(() => unsavedChanges.leave(go, '/en/admin/users'));
      expect(go).not.toHaveBeenCalled();

      await act(async () => pending.resolve(ok({ ...COPY, version: 5 })));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(go).toHaveBeenCalledTimes(1);
    });

    it('a navigation asked while the save is in flight still waits when the save is refused', async () => {
      const pending = deferred<never>();
      service.saveCopy.mockReturnValue(pending.promise);
      const onClose = jest.fn();
      open(onClose);
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      fireEvent.change(reasonField(), { target: { value: 'r' } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(service.saveCopy).toHaveBeenCalled());
      const go = jest.fn();
      act(() => unsavedChanges.leave(go, '/en/admin/users'));

      await act(async () => pending.reject(refusal(500, { code: 'INTERNAL', message: 'x' })));
      await settle();
      expect(go).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      act(() => unsavedChanges.cancel());
    });

    it('resetting a stored override that holds the default text is a change: saving removes it', async () => {
      service.getCopy.mockResolvedValue(
        ok({
          ...COPY,
          override: {
            en: { title: 'Back {emoji}' },
            fr: { title: 'Retour {emoji}' },
            ar: { title: 'رجع {emoji}' },
          },
        }),
      );
      open();
      await titleField();
      expect(saveButton()).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: w().reset }));
      expect(saveButton()).toBeEnabled();
    });
  });

  describe('loading and errors', () => {
    it('shows no editor while the wording loads', async () => {
      const pending = deferred<never>();
      service.getCopy.mockReturnValue(pending.promise);
      open();
      expect(await screen.findByText(w().title)).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(screen.queryByText(w().loadError.title)).not.toBeInTheDocument();
      expect(service.previewExamples).not.toHaveBeenCalled();
    });

    it('says the wording could not be read, with a retry that reads again', async () => {
      service.getCopy.mockRejectedValueOnce(new Error('Network Error'));
      open();
      expect(await screen.findByText(w().loadError.title)).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: w().loadError.retry }));
      expect(await titleField()).toHaveValue('Back {emoji}');
    });

    it('keeps the editor when a later refresh fails, and says it could not check for a newer one', async () => {
      const { client } = open();
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      service.getCopy.mockRejectedValue(new Error('Network Error'));
      await act(() =>
        client.refetchQueries({ queryKey: adminKeys.engineCopy() }).catch(() => undefined),
      );
      await settle();
      expect(screen.queryByText(w().loadError.title)).not.toBeInTheDocument();
      expect(screen.getByLabelText(new RegExp(w().slots.title.label))).toHaveValue('Mine {emoji}');
      expect(screen.getByText(w().refreshError.title)).toBeInTheDocument();
    });
  });

  describe('preview', () => {
    it('renders the stored wording first, never the empty draft', async () => {
      service.getCopy.mockResolvedValue(ok(COPY_STORED));
      open();
      await waitFor(() => expect(service.previewExamples).toHaveBeenCalled());
      await settle();
      for (const [draft] of service.previewExamples.mock.calls) {
        expect(draft).toEqual(STORED);
      }
    });

    it('sends the edited draft once typing stops', async () => {
      open();
      fireEvent.change(await titleField(), { target: { value: 'Mine {emoji}' } });
      await waitFor(() =>
        expect(service.previewExamples).toHaveBeenLastCalledWith(
          { en: { title: 'Mine {emoji}' } },
          expect.any(AbortSignal),
        ),
      );
    });

    it('says all examples fit only with no failing example and no wording problem', async () => {
      service.previewExamples.mockResolvedValue(
        ok({
          ...EXAMPLES,
          violations: [
            {
              field: 'copy.en.title',
              code: 'NOTIFICATION_COPY_FREE_WORD',
              params: { word: 'free' },
              message: 'm',
            },
          ],
        }),
      );
      open();
      expect(await screen.findByText(w().preview.examplesWording)).toBeInTheDocument();
      expect(
        screen.queryByText(w().preview.examplesOk.replace('{total}', '2')),
      ).not.toBeInTheDocument();
    });

    it('shows what a failing example breaks under it, even behind a wording problem', async () => {
      service.previewExamples.mockResolvedValue(
        ok({
          // The failing example is the shorter one: the phone shows it over the longest.
          forms: [
            form('en', 'A longer example en'),
            form('en', 'Failing', ['too_long', 'too_long']),
            form('fr', 'Example fr'),
          ],
          violations: [
            {
              field: 'copy.en.title',
              code: 'NOTIFICATION_COPY_FREE_WORD',
              params: { word: 'free' },
              message: 'm',
            },
          ],
        }),
      );
      open();
      const shade = await waitFor(() => {
        const found = phone();
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      expect(within(shade).getByText('Failing')).toBeInTheDocument();
      expect(within(shade).getAllByText(w().preview.failures.too_long)).toHaveLength(1);
      expect(
        screen.getByText(
          w().preview.examplesFailing.replace('{failing}', '1').replace('{total}', '3'),
        ),
      ).toBeInTheDocument();
    });

    it('shows no example in "A real offer" before an id, nor while that offer loads', async () => {
      const pending = deferred<never>();
      service.previewOffer.mockReturnValue(pending.promise);
      open();
      await waitFor(() => expect(phone()).not.toBeNull());
      pick(w().preview.offer);
      expect(phone()).toBeNull();
      expect(screen.getByText(w().preview.offerEmpty)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText(w().preview.offerId), { target: { value: OFFER_ID } });
      fireEvent.click(screen.getByRole('button', { name: w().preview.show }));
      await waitFor(() => expect(service.previewOffer).toHaveBeenCalled());
      expect(phone()).toBeNull();
      expect(screen.queryByText('Example en')).not.toBeInTheDocument();
    });

    it('asks the offer route for a valid id with the draft, and clears that preview once the id is edited', async () => {
      open();
      await titleField();
      await showOffer(` ${OFFER_ID} `);
      await waitFor(() =>
        expect(service.previewOffer).toHaveBeenCalledWith(OFFER_ID, {}, expect.any(AbortSignal)),
      );
      expect(await screen.findByText('Offer en')).toBeInTheDocument();
      expect(screen.getByText(w().preview.sendableNow)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(w().preview.offerId), {
        target: { value: '6721f0aa11bb22cc33dd44e' },
      });
      expect(screen.queryByText('Offer en')).not.toBeInTheDocument();
      expect(screen.queryByText(w().preview.sendableNow)).not.toBeInTheDocument();
      expect(screen.getByText(w().preview.offerEmpty)).toBeInTheDocument();
    });

    it('names why the offer would not be sent now', async () => {
      service.previewOffer.mockResolvedValue(
        ok(offer({ sendableNow: false, reason: 'type_disabled' })),
      );
      open();
      await titleField();
      await showOffer();
      expect(await screen.findByText(w().preview.notSendable)).toBeInTheDocument();
      expect(
        screen.getByText(engineMessages(locale as EngineTestLocale).reasons.type_disabled),
      ).toBeInTheDocument();
    });

    it('shows what the offer push breaks, in each language where it fails', async () => {
      service.previewOffer.mockResolvedValue(
        ok(offer({ forms: [form('en', 'Offer en', ['lead_position']), form('fr', 'Offer fr')] })),
      );
      open();
      await titleField();
      await showOffer();
      expect(
        await screen.findByText(w().preview.failures.lead_position.replace('{lead}', '60')),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          w().preview.offerFailing.replace('{failing}', '1').replace('{total}', '2'),
        ),
      ).toBeInTheDocument();
    });

    it('says "no offer has this id" only for OFFER_NOT_FOUND', async () => {
      service.previewOffer.mockRejectedValue(
        refusal(404, { code: 'OFFER_NOT_FOUND', message: 'gone' }),
      );
      const { unmount } = open();
      await titleField();
      await showOffer();
      expect(await screen.findByText(w().preview.offerNotFound)).toBeInTheDocument();
      expect(screen.queryByText(w().preview.error)).not.toBeInTheDocument();
      unmount();

      service.previewOffer.mockRejectedValue(
        refusal(404, { code: 'NOT_FOUND', message: 'No route' }),
      );
      open();
      await titleField();
      await showOffer();
      expect(await screen.findByText(w().preview.error)).toBeInTheDocument();
      expect(screen.queryByText(w().preview.offerNotFound)).not.toBeInTheDocument();
    });
  });
});
