/**
 * The pin map is a chunk of its own. When it cannot be fetched (offline, or a
 * deploy replaced it), the form is told through `onUnavailable` and falls back
 * to "Use my current location": the route's error page would drop everything
 * the merchant typed.
 */
import { render, waitFor } from '@testing-library/react';

import { LazyBusinessPinMap } from '../lazy-business-pin-map';

jest.mock('../business-pin-map', () => {
  throw new Error('ChunkLoadError: Loading chunk failed.');
});
jest.mock('next/dynamic', () => jest.requireActual('next/dist/shared/lib/app-dynamic'));

it('a map chunk that fails reports the map unavailable and renders nothing', async () => {
  const onUnavailable = jest.fn();
  const { container } = render(
    <LazyBusinessPinMap pin={null} onPin={jest.fn()} onUnavailable={onUnavailable} label='Map' />,
  );
  await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1));
  expect(container.querySelector('.animate-pulse')).toBeNull();
  expect(container).toBeEmptyDOMElement();
});
