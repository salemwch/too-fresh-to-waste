import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ENGINE_NUMERIC_SETTINGS } from '@foodwaste/shared';

import { adminKeys } from '@/hooks/use-admin';
import { notificationEngineService } from '@/services/notification-engine.service';
import {
  commonMessages,
  deferred,
  ENGINE_COPY,
  ENGINE_LOCALES,
  ENGINE_SETTINGS,
  engineMessages,
  ok,
  refusal,
  renderEngine,
  settle,
} from '@/test-support/notification-engine-fixtures';

import { EngineRulesTab } from '../engine-rules-tab';

jest.mock('@/services/notification-engine.service', () => ({
  notificationEngineService: {
    getSettings: jest.fn(),
    saveSettings: jest.fn(),
    getHistory: jest.fn(),
    rollback: jest.fn(),
    getCopy: jest.fn(),
    saveCopy: jest.fn(),
    previewExamples: jest.fn(),
    previewOffer: jest.fn(),
  },
}));

const service = notificationEngineService as jest.Mocked<typeof notificationEngineService>;

beforeEach(() => {
  jest.clearAllMocks();
  service.getSettings.mockResolvedValue(ok(ENGINE_SETTINGS));
  service.getCopy.mockResolvedValue(ok(ENGINE_COPY));
  service.getHistory.mockResolvedValue(ok({ versions: [ENGINE_SETTINGS] }));
});

describe.each(ENGINE_LOCALES)('EngineRulesTab (%s)', locale => {
  const rules = () => engineMessages(locale).rules;
  const label = (field: keyof ReturnType<typeof rules>['fields']) => rules().fields[field].label;
  const waves = () => screen.findByLabelText(label('maxWaves'));
  const reason = () => screen.getByLabelText(rules().save.reason);
  const saveButton = () => screen.getByRole('button', { name: /5/ });
  const fill = async (value: string) => {
    fireEvent.change(await waves(), { target: { value } });
    fireEvent.change(reason(), { target: { value: 'r' } });
  };

  it('shows a skeleton and no field while the settings load', async () => {
    service.getSettings.mockReturnValue(new Promise(() => undefined) as never);
    const { container } = renderEngine(locale, <EngineRulesTab active />);
    await settle();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByLabelText(label('maxWaves'))).not.toBeInTheDocument();
  });

  it('offers every numeric setting of the shared table, with its saved value', async () => {
    renderEngine(locale, <EngineRulesTab active />);
    await waves();
    for (const field of ENGINE_NUMERIC_SETTINGS) {
      expect(screen.getByLabelText(label(field))).toHaveValue(ENGINE_SETTINGS.settings[field]);
    }
    expect(screen.getAllByRole('spinbutton')).toHaveLength(ENGINE_NUMERIC_SETTINGS.length);
  });

  it('turns sending off through the switch and saves it', async () => {
    service.saveSettings.mockResolvedValue(ok({ ...ENGINE_SETTINGS, version: 5 }));
    renderEngine(locale, <EngineRulesTab active />);
    await waves();
    const sending = screen.getByRole('switch', { name: rules().favoriteBack.sending });
    expect(sending).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(sending);
    expect(sending).toHaveAttribute('aria-checked', 'false');
    fireEvent.change(reason(), { target: { value: 'pause' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(service.saveSettings).toHaveBeenCalledWith({
        baseVersion: 4,
        reason: 'pause',
        settings: {
          ...ENGINE_SETTINGS.settings,
          types: { favorite_back: { enabled: false }, price_reduced: { enabled: true } },
        },
      }),
    );
  });

  it('turns the price-reduced notice off on its own switch, leaving favourite-back on', async () => {
    service.saveSettings.mockResolvedValue(ok({ ...ENGINE_SETTINGS, version: 5 }));
    renderEngine(locale, <EngineRulesTab active />);
    await waves();
    const priceReduced = screen.getByRole('switch', {
      name: `${rules().priceReduced.title} ${rules().priceReduced.sending}`,
    });
    expect(priceReduced).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(priceReduced);
    expect(priceReduced).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('switch', { name: rules().favoriteBack.sending })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    fireEvent.change(reason(), { target: { value: 'pause' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(service.saveSettings).toHaveBeenCalledWith({
        baseVersion: 4,
        reason: 'pause',
        settings: {
          ...ENGINE_SETTINGS.settings,
          types: { favorite_back: { enabled: true }, price_reduced: { enabled: false } },
        },
      }),
    );
  });

  it('shows the price-reduced switch on for a server that predates it', async () => {
    const { price_reduced: _absent, ...older } = ENGINE_SETTINGS.settings.types;
    service.getSettings.mockResolvedValue(
      ok({ ...ENGINE_SETTINGS, settings: { ...ENGINE_SETTINGS.settings, types: older } }),
    );
    renderEngine(locale, <EngineRulesTab active />);
    await waves();
    expect(
      screen.getByRole('switch', {
        name: `${rules().priceReduced.title} ${rules().priceReduced.sending}`,
      }),
    ).toHaveAttribute('aria-checked', 'true');
  });

  it('says why quiet hours are refused: out of the window, then too short', async () => {
    renderEngine(locale, <EngineRulesTab active />);
    await waves();
    const start = screen.getByLabelText(rules().quiet.start);
    const end = screen.getByLabelText(rules().quiet.end);

    fireEvent.change(start, { target: { value: '19:00' } });
    fireEvent.blur(start);
    const outOfRange = rules()
      .errors.quietRange.replace('{startMin}', '20:00')
      .replace('{startMax}', '23:59')
      .replace('{endMin}', '06:00')
      .replace('{endMax}', '10:00');
    expect(await screen.findByText(outOfRange)).toBeInTheDocument();
    expect(start).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(start, { target: { value: '23:00' } });
    fireEvent.change(end, { target: { value: '06:30' } });
    expect(
      await screen.findByText(rules().errors.quietShort.replace('{hours}', '8')),
    ).toBeInTheDocument();
    expect(screen.queryByText(outOfRange)).not.toBeInTheDocument();
  });

  it('clears the server refusal of quiet hours on the next edit', async () => {
    service.saveSettings.mockRejectedValue(
      refusal(400, {
        code: 'VALIDATION_FAILED',
        message: 'm',
        errors: [
          {
            field: 'settings.quietHours',
            code: 'NOTIFICATION_QUIET_HOURS_TOO_SHORT',
            message: 'server: too short',
          },
        ],
      }),
    );
    renderEngine(locale, <EngineRulesTab active />);
    await fill('2');
    fireEvent.click(saveButton());
    expect(await screen.findByText('server: too short')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(label('maxWaves')), { target: { value: '4' } });
    expect(screen.queryByText('server: too short')).not.toBeInTheDocument();
  });

  it('after a save, says so and starts again from the saved version', async () => {
    const savedV5 = {
      ...ENGINE_SETTINGS,
      version: 5,
      settings: { ...ENGINE_SETTINGS.settings, maxWaves: 2 },
    };
    service.saveSettings.mockResolvedValue(ok(savedV5));
    renderEngine(locale, <EngineRulesTab active />);
    await fill('2');
    service.getSettings.mockResolvedValue(ok(savedV5));
    fireEvent.click(saveButton());
    expect(await screen.findByText(rules().saved.replace('{version}', '5'))).toBeInTheDocument();
    expect(reason()).toHaveValue('');
    expect(screen.queryByRole('button', { name: rules().save.discard })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(label('maxWaves'))).toHaveValue(2));
  });

  it('keeps the draft and says the save failed when the server gives no reason', async () => {
    service.saveSettings.mockRejectedValue(new Error('Network Error'));
    renderEngine(locale, <EngineRulesTab active />);
    await fill('2');
    fireEvent.click(saveButton());
    expect(await screen.findByText(rules().saveFailed)).toBeInTheDocument();
    expect(screen.getByLabelText(label('maxWaves'))).toHaveValue(2);
  });

  it('discards the draft back to the saved values', async () => {
    renderEngine(locale, <EngineRulesTab active />);
    await fill('2');
    fireEvent.click(screen.getByRole('button', { name: rules().save.discard }));
    expect(screen.getByLabelText(label('maxWaves'))).toHaveValue(3);
    expect(reason()).toHaveValue('');
    expect(saveButton()).toBeDisabled();
  });

  it('saves on the version the draft started from, so a newer one arriving mid-edit is a 409, not an overwrite', async () => {
    service.saveSettings.mockRejectedValue(refusal(409, { code: 'CONFLICT', message: 'x' }));
    const { client } = renderEngine(locale, <EngineRulesTab active />);
    await fill('2');
    // A colleague saved version 5; a reconnect or an invalidation brings it in.
    service.getSettings.mockResolvedValue(ok({ ...ENGINE_SETTINGS, version: 5 }));
    await act(() => client.invalidateQueries({ queryKey: adminKeys.engineSettings() }));
    await waitFor(() => expect(service.getSettings).toHaveBeenCalledTimes(2));
    await settle();
    expect(screen.getByLabelText(label('maxWaves'))).toHaveValue(2);

    // The button names the version this save would create on its own base: 5, not 6.
    fireEvent.click(saveButton());
    await waitFor(() => expect(service.saveSettings).toHaveBeenCalledTimes(1));
    expect(service.saveSettings.mock.calls[0]?.[0]).toMatchObject({ baseVersion: 4 });
    expect(await screen.findByText(rules().staleVersion)).toBeInTheDocument();
  });

  it('locks every field while the save is in flight', async () => {
    const pending = deferred<never>();
    service.saveSettings.mockReturnValue(pending.promise);
    renderEngine(locale, <EngineRulesTab active />);
    await fill('2');
    fireEvent.click(saveButton());
    await waitFor(() => expect(service.saveSettings).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByLabelText(label('maxWaves'))).toBeDisabled());
    for (const field of ENGINE_NUMERIC_SETTINGS) {
      expect(screen.getByLabelText(label(field))).toBeDisabled();
    }
    expect(screen.getByLabelText(rules().quiet.start)).toBeDisabled();
    expect(screen.getByLabelText(rules().quiet.end)).toBeDisabled();
    expect(screen.getByRole('switch', { name: rules().favoriteBack.sending })).toBeDisabled();
    expect(reason()).toBeDisabled();
  });

  it('keeps the form and the draft when a later refresh fails, and says so in place', async () => {
    const { client } = renderEngine(locale, <EngineRulesTab active />);
    await fill('2');
    service.getSettings.mockRejectedValue(new Error('Network Error'));
    await act(() => client.invalidateQueries({ queryKey: adminKeys.engineSettings() }));
    expect(await screen.findByText(rules().refreshError.title)).toBeInTheDocument();
    expect(screen.queryByText(rules().loadError.title)).not.toBeInTheDocument();
    expect(screen.getByLabelText(label('maxWaves'))).toHaveValue(2);
  });

  it('says the code defaults are in force only at version 0', async () => {
    service.getSettings.mockResolvedValue(ok({ ...ENGINE_SETTINGS, createdAt: null }));
    const { unmount } = renderEngine(locale, <EngineRulesTab active />);
    expect(
      await screen.findByText(rules().save.currentNoDate.replace('{version}', '4')),
    ).toBeInTheDocument();
    expect(screen.queryByText(rules().save.currentDefaults)).not.toBeInTheDocument();
    unmount();

    service.getSettings.mockResolvedValue(
      ok({ ...ENGINE_SETTINGS, version: 0, createdAt: null, createdBy: null, reason: null }),
    );
    renderEngine(locale, <EngineRulesTab active />);
    expect(await screen.findByText(rules().save.currentDefaults)).toBeInTheDocument();
  });

  it('asks before the page unloads only while there is an unsaved change', async () => {
    renderEngine(locale, <EngineRulesTab active />);
    await waves();
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(false);
    await fill('2');
    expect(unload()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: rules().save.discard }));
    expect(unload()).toBe(false);
  });

  it('closes the history sheet when Rules stops being the visible tab', async () => {
    const { rerender } = renderEngine(locale, <EngineRulesTab active />);
    await waves();
    fireEvent.click(screen.getByRole('button', { name: rules().save.history }));
    const title = engineMessages(locale).history.title;
    expect(await screen.findByRole('dialog', { name: title })).toBeInTheDocument();

    rerender(<EngineRulesTab active={false} />);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: title })).not.toBeInTheDocument(),
    );
    rerender(<EngineRulesTab active />);
    await settle();
    expect(screen.queryByRole('dialog', { name: title })).not.toBeInTheDocument();
  });

  it('tells an open wording when Rules stops being the visible tab: a changed one asks', async () => {
    service.previewExamples.mockResolvedValue(ok({ forms: [], violations: [] }));
    const { rerender } = renderEngine(locale, <EngineRulesTab active />);
    await waves();
    const w = engineMessages(locale).wording;
    fireEvent.click(screen.getByRole('button', { name: rules().favoriteBack.editWording }));
    const dialog = await screen.findByRole('dialog', { name: w.title });
    fireEvent.change(await within(dialog).findByLabelText(new RegExp(w.slots.title.label)), {
      target: { value: 'Hi {emoji}' },
    });

    rerender(<EngineRulesTab active={false} />);
    const discardTitle = commonMessages(locale).unsavedChanges.discardTitle.replace(
      '{what}',
      w.unsavedWhat,
    );
    expect(await within(dialog).findByText(discardTitle)).toBeInTheDocument();
  });

  describe('the version counter the wording shares', () => {
    const submit = (version: number) =>
      screen.getByRole('button', {
        name: rules().save.submit.replace('{version}', String(version)),
      });
    /** Opens the wording, changes its title and saves it; resolves once the dialog has closed. */
    const saveWording = async () => {
      const w = engineMessages(locale).wording;
      fireEvent.click(screen.getByRole('button', { name: rules().favoriteBack.editWording }));
      const dialog = await screen.findByRole('dialog', { name: w.title });
      fireEvent.change(await within(dialog).findByLabelText(new RegExp(w.slots.title.label)), {
        target: { value: 'Hi {emoji}' },
      });
      fireEvent.change(within(dialog).getByLabelText(w.reason), { target: { value: 'w' } });
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: new RegExp(w.save.split('{version}')[0] ?? ''),
        }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: w.title })).not.toBeInTheDocument(),
      );
    };

    beforeEach(() => {
      service.previewExamples.mockResolvedValue(ok({ forms: [], violations: [] }));
    });

    it('the save button names the version the save will create: the draft’s base + 1', async () => {
      const { client } = renderEngine(locale, <EngineRulesTab active />);
      await fill('2');
      expect(submit(5)).toBeInTheDocument();
      // A colleague's version 5 arrives: this draft still saves on 4, so it would create 5 (or meet the 409).
      act(() =>
        client.setQueryData(adminKeys.engineSettings(), { ...ENGINE_SETTINGS, version: 5 }),
      );
      await settle();
      expect(submit(5)).toBeInTheDocument();
    });

    it('a wording save by this admin moves the draft onto the version it created, so the draft still saves', async () => {
      service.saveCopy.mockResolvedValue(ok({ ...ENGINE_COPY, version: 5 }));
      service.saveSettings.mockResolvedValue(ok({ ...ENGINE_SETTINGS, version: 6 }));
      renderEngine(locale, <EngineRulesTab active />);
      await fill('2');
      // After the wording save the settings read again: version 5, settings unchanged.
      service.getSettings.mockResolvedValue(ok({ ...ENGINE_SETTINGS, version: 5 }));
      await saveWording();
      expect(service.saveCopy.mock.calls[0]?.[0].baseVersion).toBe(4);
      await waitFor(() => expect(submit(6)).toBeInTheDocument());
      expect(screen.getByLabelText(label('maxWaves'))).toHaveValue(2);

      fireEvent.click(submit(6));
      await waitFor(() =>
        expect(service.saveSettings).toHaveBeenCalledWith({
          baseVersion: 5,
          reason: 'r',
          settings: { ...ENGINE_SETTINGS.settings, maxWaves: 2 },
        }),
      );
    });

    it('a wording save on a newer version than the draft leaves the draft on its own base (the 409 is right)', async () => {
      service.saveCopy.mockResolvedValue(ok({ ...ENGINE_COPY, version: 6 }));
      const { client } = renderEngine(locale, <EngineRulesTab active />);
      await fill('2');
      // A colleague's version 5 lands before the wording is opened: the wording saves on 5.
      act(() => {
        client.setQueryData(adminKeys.engineSettings(), { ...ENGINE_SETTINGS, version: 5 });
        client.setQueryData(adminKeys.engineCopy(), { ...ENGINE_COPY, version: 5 });
      });
      await settle();
      service.getSettings.mockResolvedValue(ok({ ...ENGINE_SETTINGS, version: 6 }));
      await saveWording();
      expect(service.saveCopy.mock.calls[0]?.[0].baseVersion).toBe(5);
      await settle();
      expect(submit(5)).toBeInTheDocument();
    });
  });
});
