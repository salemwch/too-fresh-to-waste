/**
 * The Orders tab's stack, rendered for real: OrdersList -> OrderDetails ->
 * ReportProblem. `OrdersStackParamList` declares `ReportProblem`, so the
 * compiler is satisfied even if its `Stack.Screen` is removed, and then
 * `navigate('ReportProblem', ...)` silently does nothing and "Report a
 * problem" becomes a dead button. This is the check for that registration
 * chain (.claude/rules/registration-chains.md).
 *
 * The three screens are stand-ins that only navigate and print their params;
 * the navigator, its screen registrations and their order are the real ones.
 */

import { NavigationContainer } from '@react-navigation/native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import { OrdersStack } from '../OrdersStack';

jest.mock('react-native-safe-area-context', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const frame = { x: 0, y: 0, width: 390, height: 844 };
  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  return {
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
    SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
    SafeAreaInsetsContext: mockReact.createContext(insets),
    SafeAreaFrameContext: mockReact.createContext(frame),
    initialWindowMetrics: { frame, insets },
  };
});

// The real logger loads Sentry, whose cleanup interval keeps Jest alive.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

// Signed-in gating is ProtectedRoute's own concern; here it only wraps.
jest.mock('../ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@/features/orders/screens/OrdersScreen', () => {
  const { Pressable: P, Text: T } =
    jest.requireActual<typeof import('react-native')>('react-native');
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    OrdersScreen: ({ navigation }: { navigation: { navigate: (...a: unknown[]) => void } }) =>
      mockReact.createElement(
        P,
        {
          testID: 'stub-open-order',
          onPress: () => navigation.navigate('OrderDetails', { orderId: 'order-42' }),
        },
        mockReact.createElement(T, null, 'orders list'),
      ),
  };
});

jest.mock('@/features/orders/screens/OrderDetailsScreen', () => {
  const { Pressable: P, Text: T } =
    jest.requireActual<typeof import('react-native')>('react-native');
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    OrderDetailsScreen: ({
      navigation,
      route,
    }: {
      navigation: { navigate: (...a: unknown[]) => void };
      route: { params: { orderId: string } };
    }) =>
      mockReact.createElement(
        P,
        {
          testID: 'stub-report-problem',
          onPress: () => navigation.navigate('ReportProblem', { orderId: route.params.orderId }),
        },
        mockReact.createElement(T, null, `details ${route.params.orderId}`),
      ),
  };
});

jest.mock('@/features/orders/screens/ReportProblemScreen', () => {
  const { Text: T } = jest.requireActual<typeof import('react-native')>('react-native');
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    ReportProblemScreen: ({ route }: { route: { params: { orderId: string } } }) =>
      mockReact.createElement(
        T,
        { testID: 'stub-report-screen' },
        `report ${route.params.orderId}`,
      ),
  };
});

const renderStack = () =>
  render(
    <ThemeProvider>
      <NavigationContainer>
        <OrdersStack />
      </NavigationContainer>
    </ThemeProvider>,
  );

describe('OrdersStack', () => {
  it('opens the report screen from an order, with that order id', async () => {
    renderStack();

    fireEvent.press(await screen.findByTestId('stub-open-order'));
    expect(await screen.findByText('details order-42')).toBeTruthy();

    fireEvent.press(screen.getByTestId('stub-report-problem'));
    const report = await screen.findByTestId('stub-report-screen');
    expect(report.props['children']).toBe('report order-42');
  });
});
