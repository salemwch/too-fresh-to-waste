/**
 * "Use my current location": when two requests are out, only the latest
 * answer moves the pin, whichever order the browser answers in.
 */
import { act, renderHook } from '@testing-library/react';

import { useCurrentPosition } from '../use-current-position';

type Success = (position: { coords: { latitude: number; longitude: number } }) => void;
type Failure = (error: { code: number }) => void;

const requests: { success: Success; failure: Failure }[] = [];
const getCurrentPosition = jest.fn((success: Success, failure: Failure) => {
  requests.push({ success, failure });
});

const at = (latitude: number, longitude: number) => ({ coords: { latitude, longitude } });

beforeEach(() => {
  requests.length = 0;
  getCurrentPosition.mockClear();
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  });
});

it('an earlier request answering last does not overwrite the latest pin', () => {
  const onPosition = jest.fn();
  const { result } = renderHook(() => useCurrentPosition(onPosition));
  act(() => result.current.locate());
  act(() => result.current.locate());
  expect(requests).toHaveLength(2);

  act(() => requests[1]!.success(at(36.8, 10.18)));
  act(() => requests[0]!.success(at(34.74, 10.76)));

  expect(onPosition).toHaveBeenCalledTimes(1);
  expect(onPosition).toHaveBeenCalledWith({ lat: 36.8, lng: 10.18 });
  expect(result.current.locating).toBe(false);
});

it('an earlier request failing last does not show its failure over the latest answer', () => {
  const onPosition = jest.fn();
  const { result } = renderHook(() => useCurrentPosition(onPosition));
  act(() => result.current.locate());
  act(() => result.current.locate());

  act(() => requests[1]!.success(at(36.8, 10.18)));
  act(() => requests[0]!.failure({ code: 1 }));

  expect(result.current.failure).toBeNull();
  expect(onPosition).toHaveBeenCalledTimes(1);
});

it('the latest request still lands while an earlier one never answers', () => {
  const onPosition = jest.fn();
  const { result } = renderHook(() => useCurrentPosition(onPosition));
  act(() => result.current.locate());
  act(() => result.current.locate());
  act(() => requests[1]!.failure({ code: 3 }));
  expect(result.current.failure).toBe('timeout');
  expect(result.current.locating).toBe(false);
  expect(onPosition).not.toHaveBeenCalled();
});

it('an answer after the form is gone is dropped', () => {
  const onPosition = jest.fn();
  const { result, unmount } = renderHook(() => useCurrentPosition(onPosition));
  act(() => result.current.locate());
  unmount();
  requests[0]!.success(at(36.8, 10.18));
  expect(onPosition).not.toHaveBeenCalled();
});
