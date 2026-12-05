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
 * The module under it (`lib/browser-alerts`) has its own suite; here its four
 * entry points are stand-ins and the hook and card are real.
 */

const mockAvailability = jest.fn<AlertsAvailability, []>();
const mockRegister = jest.fn<Promise<void>, [unknown]>();
const mockRequest = jest.fn<Promise<NotificationPermission>, []>();
const mockConfig = jest.fn();

jest.mock('@/lib/browser-alerts', () => {
  const actual = jest.requireActual<typeof import('@/lib/browser-alerts')>('@/lib/browser-alerts');
  return {
    AlertsUnsupportedError: actual.AlertsUnsupportedError,
    alertsAvailability: () => mockAvailability(),
    browserAlertsConfig: () => mockConfig(),
    registerBrowserAlerts: (config: unknown) => mockRegister(config),
    requestAlertsPermission: () => mockRequest(),
  };
});

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const copy = en.dashboard.browserAlerts;
const CONFIG = { firebase: { apiKey: 'k' }, vapidKey: 'v' };

let intlErrors: IntlError[] = [];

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
  setPermission('default');
});

afterEach(() => {
  expect(intlErrors).toEqual([]);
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
