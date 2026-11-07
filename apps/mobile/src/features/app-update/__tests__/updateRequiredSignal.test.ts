/**
 * A 426 APP_UPDATE_REQUIRED from the API, through apiClient or the auth
 * service's own axios calls, marks this build as refused - and nothing else
 * does. The blocking update screen reads it, so the screen opens even when
 * `GET /config/app-version` itself could not be read.
 */
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

type Signal = typeof import('../updateRequiredSignal');

const load = (): Signal => {
  let mod!: Signal;
  jest.isolateModules(() => {
    mod = jest.requireActual<Signal>('../updateRequiredSignal');
  });
  return mod;
};

const httpError = (status: number, data: unknown): AxiosError => {
  const config = { headers: {} } as InternalAxiosRequestConfig;
  const response = { status, statusText: '', data, headers: {}, config } as AxiosResponse;
  return new AxiosError(String(status), 'ERR_BAD_REQUEST', config, null, response);
};

describe('noteUpdateRequired', () => {
  it('426 APP_UPDATE_REQUIRED marks the build refused and tells every listener once', () => {
    const signal = load();
    const listener = jest.fn();
    signal.subscribeUpdateRequired(listener);

    signal.noteUpdateRequired(httpError(426, { code: 'APP_UPDATE_REQUIRED' }));
    signal.noteUpdateRequired(httpError(426, { code: 'APP_UPDATE_REQUIRED' }));

    expect(signal.isUpdateRequiredByServer()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each<[string, unknown]>([
    [
      '400 APP_UPDATE_REQUIRED (no version header at all)',
      httpError(400, { code: 'APP_UPDATE_REQUIRED' }),
    ],
    ['426 with another code', httpError(426, { code: 'SOMETHING_ELSE' })],
    ['426 with no body', httpError(426, undefined)],
    ['401', httpError(401, { code: 'UNAUTHORIZED' })],
    ['a network error with no response', new AxiosError('Network Error', 'ERR_NETWORK')],
    ['something that is not an axios error', new Error('APP_UPDATE_REQUIRED')],
    ['nothing', undefined],
  ])('%s does not', (_, error) => {
    const signal = load();
    signal.noteUpdateRequired(error);
    expect(signal.isUpdateRequiredByServer()).toBe(false);
  });

  it('an unsubscribed listener is not called', () => {
    const signal = load();
    const listener = jest.fn();
    signal.subscribeUpdateRequired(listener)();
    signal.noteUpdateRequired(httpError(426, { code: 'APP_UPDATE_REQUIRED' }));
    expect(listener).not.toHaveBeenCalled();
  });
});
