import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { AlertsUnsupportedError, type AlertsAvailability } from '@/lib/browser-alerts';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { BrowserAlertsCard } from '../browser-alerts-card';

/**
 * "Allow alerts" on the merchant dashboard home, every state the browser can be
 * in: hidden without config, unsupported, the iPhone Home Screen hint, not
 * asked (the button), registering, blocked, failed with Retry, and on (hidden).
 * The permission is asked only by the tap, as its first step; a permission
 * already granted registers on load without asking.
 *
 * The permission can also change while the card is on screen (site settings,
 * the browser's own prompt): blocked or reset, the card follows and the
 * server is told; allowed again, it registers as usual.
 *
 * The module under it (`lib/browser-alerts`) has its own suite; here its entry
 * points are stand-ins, except the permission watch, which is the real one over
 * a stubbed `navigator.permissions`. The hook and card are real.
 */

const mockAvailability = jest.fn<AlertsAvailability, []>();
const mockRegister = jest.fn<Promise<void>, [unknown]>();
const mockRequest = jest.fn<Promise<NotificationPermission>, []>();
const mockReport = jest.fn<Promise<void>, [unknown]>();
const mockConfig = jest.fn();

jest.mock('@/lib/browser-alerts', () => {
  const actual = jest.requireActual<typeof import('@/lib/browser-alerts')>('@/lib/browser-alerts');
  return {
    AlertsUnsupportedError: actual.AlertsUnsupportedError,
    alertsAvailability: () => mockAvailability(),
    browserAlertsConfig: () => mockConfig(),
    registerBrowserAlerts: (config: unknown) => mockRegister(config),
    reportAlertsDenied: (config: unknown) => mockReport(config),
    // The browser's answer is also what Notification.permission reads after.
    requestAlertsPermission: () =>
      mockRequest().then(permission => {
        mockBrowserPermission(permission);
        return permission;
      }),
    watchAlertsPermission: actual.watchAlertsPermission,
  };
});

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const copy = en.dashboard.browserAlerts;
const CONFIG = { firebase: { apiKey: 'k' }, vapidKey: 'v' };

let intlErrors: IntlError[] = [];

function mockBrowserPermission(permission: NotificationPermission) {
  setPermission(permission);
}

function setPermission(permission: NotificationPermission) {
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission },
  });
}

function renderCard(locale: Locale = 'en') {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      <BrowserAlertsCard />
    </NextIntlClientProvider>,
  );
}

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  mockConfig.mockReturnValue(CONFIG);
  mockAvailability.mockReturnValue('available');
  mockRegister.mockResolvedValue(undefined);
  mockReport.mockResolvedValue(undefined);
  setPermission('default');
});

afterEach(() => {
  expect(intlErrors).toEqual([]);
  delete (navigator as unknown as Record<string, unknown>).permissions;
});

describe('the Allow alerts card', () => {
  it('renders nothing when the deployment has no Firebase config', async () => {
    mockAvailability.mockReturnValue('unconfigured');
    const { container } = renderCard();

    await act(async () => undefined);
    expect(container).toBeEmptyDOMElement();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('says the browser cannot show alerts, with no button', async () => {
    mockAvailability.mockReturnValue('unsupported');
    renderCard();

    expect(await screen.findByText(copy.unsupportedTitle)).toBeInTheDocument();
    expect(screen.getByText(copy.unsupportedBody)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('on an iPhone in Safari, explains Share, Add to Home Screen, open from the icon', async () => {
    mockAvailability.mockReturnValue('install-on-iphone');
    renderCard();

    expect(await screen.findByText(copy.iphoneTitle)).toBeInTheDocument();
    const steps = screen.getAllByRole('listitem').map(item => item.textContent);
    expect(steps).toEqual([copy.iphoneStepShare, copy.iphoneStepAdd, copy.iphoneStepOpen]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('not asked yet: shows the button and asks nothing on load', async () => {
    renderCard();

    expect(await screen.findByRole('button', { name: copy.allow })).toBeInTheDocument();
    expect(screen.getByText(copy.promptBody)).toBeInTheDocument();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('the tap asks first, inside the tap, then registers and hides the card', async () => {
    const answer = deferred<NotificationPermission>();
    mockRequest.mockReturnValue(answer.promise);
    const { container } = renderCard();

    fireEvent.click(await screen.findByRole('button', { name: copy.allow }));
    // Synchronously in the click: no await came before the prompt.
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRegister).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(copy.registering);

    await act(async () => answer.resolve('granted'));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(mockRegister).toHaveBeenCalledWith(CONFIG);
  });

  it('shows registering while the device is saved', async () => {
    const saving = deferred<void>();
    mockRegister.mockReturnValue(saving.promise);
    setPermission('granted');
    const { container } = renderCard();

    expect(await screen.findByRole('status')).toHaveTextContent(copy.registering);
    await act(async () => saving.resolve());
    expect(container).toBeEmptyDOMElement();
  });

  it('already allowed: registers on load without asking, and stays hidden', async () => {
    setPermission('granted');
    const { container } = renderCard();

    await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('blocked: explains how to turn alerts back on, asks nothing', async () => {
    setPermission('denied');
    renderCard();

    expect(await screen.findByText(copy.deniedTitle)).toBeInTheDocument();
    expect(screen.getByText(copy.deniedBody)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('a refusal at the prompt shows the blocked state and registers nothing', async () => {
    mockRequest.mockResolvedValue('denied');
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: copy.allow }));

    expect(await screen.findByText(copy.deniedTitle)).toBeInTheDocument();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('a prompt closed without an answer brings the button back', async () => {
    mockRequest.mockResolvedValue('default');
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: copy.allow }));

    expect(await screen.findByRole('button', { name: copy.allow })).toBeInTheDocument();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('a failed registration says so, and Retry registers again without asking again', async () => {
    mockRequest.mockResolvedValue('granted');
    mockRegister.mockRejectedValueOnce(new Error('network'));
    const { container } = renderCard();

    fireEvent.click(await screen.findByRole('button', { name: copy.allow }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(copy.failed);
    expect(alert).not.toHaveTextContent('network');

    setPermission('granted');
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRegister).toHaveBeenCalledTimes(2);
  });

  it('a prompt that throws shows the failed state', async () => {
    mockRequest.mockRejectedValue(new Error('not allowed'));
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: copy.allow }));

    expect(await screen.findByRole('alert')).toHaveTextContent(copy.failed);
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('turns to unsupported when Firebase says it cannot run here', async () => {
    setPermission('granted');
    mockRegister.mockRejectedValue(new AlertsUnsupportedError());
    renderCard();

    expect(await screen.findByText(copy.unsupportedTitle)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('takes the button away while asking, so a second tap cannot ask again', async () => {
    mockRequest.mockReturnValue(new Promise(() => undefined));
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: copy.allow }));

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it.each(['fr', 'ar'] as const)('words every state in %s', async locale => {
    const states: [AlertsAvailability, NotificationPermission, string][] = [
      ['unsupported', 'default', MESSAGES[locale].dashboard.browserAlerts.unsupportedTitle],
      ['install-on-iphone', 'default', MESSAGES[locale].dashboard.browserAlerts.iphoneTitle],
      ['available', 'default', MESSAGES[locale].dashboard.browserAlerts.allow],
      ['available', 'denied', MESSAGES[locale].dashboard.browserAlerts.deniedTitle],
    ];
    for (const [availability, permission, text] of states) {
      mockAvailability.mockReturnValue(availability);
      setPermission(permission);
      const { unmount } = renderCard(locale);
      expect(await screen.findByText(text)).toBeInTheDocument();
      unmount();
    }
  });
});

describe('the permission changing while the card is on screen', () => {
  type Status = EventTarget & { state: PermissionState };
  let status: Status;

  /** What the browser reports on load, both through Notification and the Permissions API. */
  function loadWith(state: PermissionState) {
    status = Object.assign(new EventTarget(), { state });
    setPermission(state === 'prompt' ? 'default' : state);
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: jest.fn(async () => status) },
    });
  }

  /** The site settings (or the browser's prompt) change it. */
  async function change(state: PermissionState) {
    status.state = state;
    setPermission(state === 'prompt' ? 'default' : state);
    await act(async () => {
      status.dispatchEvent(new Event('change'));
    });
  }

  /** The hook has asked the Permissions API and listens. */
  async function listening() {
    await waitFor(() => expect(navigator.permissions.query).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
  }

  it('blocked: shows how to turn alerts back on, and tells the server', async () => {
    loadWith('granted');
    const { container } = renderCard();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    await listening();

    await change('denied');

    expect(await screen.findByText(copy.deniedTitle)).toBeInTheDocument();
    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(mockReport).toHaveBeenCalledWith(CONFIG);
  });

  it('reset to ask: brings the button back, and tells the server alerts are off, as the phones do', async () => {
    loadWith('granted');
    renderCard();
    await listening();

    await change('prompt');

    expect(await screen.findByRole('button', { name: copy.allow })).toBeInTheDocument();
    expect(mockReport).toHaveBeenCalledWith(CONFIG);
  });

  it('allowed again: registers as usual and hides the card, asking nothing', async () => {
    loadWith('denied');
    const { container } = renderCard();
    expect(await screen.findByText(copy.deniedTitle)).toBeInTheDocument();
    await listening();

    await change('granted');

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(mockRegister).toHaveBeenCalledTimes(1);
    expect(mockRegister).toHaveBeenCalledWith(CONFIG);
    expect(mockRequest).not.toHaveBeenCalled();
    // Once on load (already blocked), not again for the grant.
    expect(mockReport).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['before', ['change', 'answer']],
    ['after', ['answer', 'change']],
  ] as const)(
    "the tap's own prompt, whose change event comes %s its answer, registers once",
    async (_label, order) => {
      loadWith('prompt');
      const answer = deferred<NotificationPermission>();
      mockRequest.mockReturnValue(answer.promise);
      const saving = deferred<void>();
      mockRegister.mockReturnValue(saving.promise);
      const { container } = renderCard();
      await listening();

      fireEvent.click(await screen.findByRole('button', { name: copy.allow }));
      for (const step of order) {
        if (step === 'change') await change('granted');
        else await act(async () => answer.resolve('granted'));
      }
      await act(async () => saving.resolve());

      expect(mockRegister).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(container).toBeEmptyDOMElement());
    },
  );

  it('stops listening when the card goes away', async () => {
    loadWith('granted');
    const { unmount } = renderCard();
    await listening();
    await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(1));
    unmount();

    await change('denied');
    await change('granted');

    expect(mockReport).not.toHaveBeenCalled();
    expect(mockRegister).toHaveBeenCalledTimes(1);
  });

  it('follows nothing where alerts cannot run', async () => {
    loadWith('granted');
    mockAvailability.mockReturnValue('unsupported');
    renderCard();

    expect(await screen.findByText(copy.unsupportedTitle)).toBeInTheDocument();
    await act(async () => undefined);
    expect(navigator.permissions.query).not.toHaveBeenCalled();
  });
});

describe('the server hears it when alerts cannot be shown', () => {
  it.each([
    ['blocked', 'denied'],
    ['not allowed (reset to ask, or never asked)', 'default'],
  ] as const)('already %s on load: tells the server once', async (_label, permission) => {
    setPermission(permission);
    renderCard();

    await waitFor(() => expect(mockReport).toHaveBeenCalledTimes(1));
    expect(mockReport).toHaveBeenCalledWith(CONFIG);
  });

  it('a refusal at the prompt tells the server too (a browser with no Permissions API)', async () => {
    mockRequest.mockResolvedValue('denied');
    renderCard();
    await waitFor(() => expect(mockReport).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole('button', { name: copy.allow }));

    expect(await screen.findByText(copy.deniedTitle)).toBeInTheDocument();
    expect(mockReport).toHaveBeenCalledTimes(2);
  });

  it('allowed on load: tells the server nothing of the kind', async () => {
    setPermission('granted');
    const { container } = renderCard();

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(mockReport).not.toHaveBeenCalled();
  });

  it.each(['unsupported', 'install-on-iphone', 'unconfigured'] as const)(
    'reports nothing where alerts cannot run (%s)',
    async availability => {
      setPermission('denied');
      mockAvailability.mockReturnValue(availability);
      renderCard();

      await act(async () => undefined);
      expect(mockReport).not.toHaveBeenCalled();
    },
  );
});

describe('blocked while this browser is being registered', () => {
  it.each([
    ['succeeds anyway', 'resolve'],
    ['fails', 'reject'],
  ] as const)(
    'when the registration %s, shows blocked, and the denied report comes after it',
    async (_label, outcome) => {
      const steps: string[] = [];
      const saving = deferred<void>();
      mockRegister.mockReturnValue(saving.promise);
      mockReport.mockImplementation(async () => {
        steps.push('report denied');
      });
      setPermission('granted');
      renderCard();
      expect(await screen.findByRole('status')).toHaveTextContent(copy.registering);

      // Blocked in the site settings while it runs (no Permissions API here).
      setPermission('denied');
      await act(async () => {
        steps.push('registration settles');
        if (outcome === 'resolve') saving.resolve();
        else saving.reject(new Error('permission-blocked'));
      });

      expect(await screen.findByText(copy.deniedTitle)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(steps).toEqual(['registration settles', 'report denied']);
    },
  );

  it('still granted when it settles: on, and nothing reported', async () => {
    setPermission('granted');
    const { container } = renderCard();

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(mockReport).not.toHaveBeenCalled();
  });
});
