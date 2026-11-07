/**
 * The checkout's phone sheet: it collects the number (no SMS until a provider
 * is signed) and hands over only once the server has saved it.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { apiClient } from '@/services/apiClient';

import { PhoneVerificationModal } from '../PhoneVerificationModal';

const mockDispatch = jest.fn();

jest.mock('@/services/apiClient', () => ({ apiClient: { patch: jest.fn() } }));
jest.mock('@/hooks', () => ({
  useAppDispatch: () => mockDispatch,
  useAppSelector: () => null,
}));
jest.mock('@/features/auth/store/authSlice', () => ({
  selectAuthUser: jest.fn(),
  updateUser: (user: unknown) => ({ type: 'auth/updateUser', payload: user }),
}));

const patch = apiClient.patch as jest.Mock;

/** What axios rejects with for a reply carrying the backend's error envelope. */
const refusal = (status: number, code: string, message: string): Error =>
  Object.assign(new Error('Request failed'), {
    isAxiosError: true,
    response: { status, data: { success: false, code, message } },
  });

function renderSheet() {
  const onVerificationComplete = jest.fn().mockResolvedValue(undefined);
  render(
    <ThemeProvider>
      <PhoneVerificationModal
        visible
        requiresPhoneSetup
        requiresPhoneVerification={false}
        onClose={jest.fn()}
        onVerificationComplete={onVerificationComplete}
      />
    </ThemeProvider>,
  );
  return { onVerificationComplete };
}

function submit(digits: string) {
  fireEvent.changeText(screen.getByLabelText(en.orders.a11yPhoneInput), digits);
  fireEvent.press(screen.getByText(en.common.confirm));
}

describe('PhoneVerificationModal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('saves the number, stores it, then hands over', async () => {
    patch.mockResolvedValue({ data: {} });
    const { onVerificationComplete } = renderSheet();

    submit('20123456');

    await waitFor(() => expect(onVerificationComplete).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith('/users/profile', { phone: '+21620123456' });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'auth/updateUser',
      payload: { phoneNumber: '+21620123456' },
    });
  });

  it('says why when the server refuses the number, and hands nothing over', async () => {
    const reason = 'Enter a valid phone number.';
    patch.mockRejectedValue(refusal(400, 'INVALID_PHONE', reason));
    const { onVerificationComplete } = renderSheet();

    submit('10123456');

    expect(await screen.findByText(reason)).toBeTruthy();
    expect(screen.queryByText(en.orders.phoneSaveFailed)).toBeNull();
    expect(onVerificationComplete).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['another refusal', refusal(403, 'FORBIDDEN', 'Technical text')],
    ['no answer', new Error('Network Error')],
  ])('keeps its own copy for %s, and hands nothing over', async (_name, failure) => {
    patch.mockRejectedValue(failure);
    const { onVerificationComplete } = renderSheet();

    submit('20123456');

    expect(await screen.findByText(en.orders.phoneSaveFailed)).toBeTruthy();
    expect(onVerificationComplete).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalled();
  });
});
