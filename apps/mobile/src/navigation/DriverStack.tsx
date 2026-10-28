import React, { createElement, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, PixelRatio, StyleSheet, TouchableOpacity, View } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import { logoutAsync } from '@/features/auth/store/authSlice';
import { useAppDispatch, useAppSelector } from '@/hooks/redux';
import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { AppHeader } from './components/AppHeader';
import DriverActiveOrderScreen from '@/features/driver/screens/DriverActiveOrderScreen';
import DriverEarningsScreen from '@/features/driver/screens/DriverEarningsScreen';
import DriverOrderDetailScreen from '@/features/driver/screens/DriverOrderDetailScreen';
import DriverOrdersListScreen from '@/features/driver/screens/DriverOrdersListScreen';

import type { DriverStackParamList } from './types';

const Stack = createNativeStackNavigator<DriverStackParamList>();

const PRIMARY = colorTokens.base.primary[500];

/** Base cap for the driver name in the header, scaled by the OS font setting. */
const DRIVER_NAME_MAX_WIDTH = 100;
const { base: sp } = spacingTokens;

function LogoutButton() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const user = useAppSelector(s => s.auth.user);

  const handleLogout = useCallback(() => {
    Alert.alert(t('auth.signOut'), t('auth.signOutConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('auth.signOut'),
        style: 'destructive',
        onPress: () => {
          void dispatch(logoutAsync({ reason: 'user_action' }));
        },
      },
    ]);
  }, [dispatch, t]);

  return (
    <View style={styles.headerRight}>
      {user ? (
        /*
         * The 100dp cap has to scale with the text inside it. Left fixed, the
         * name ellipsised to "Dev Dri.." at a 2.0x font scale even after the
         * header reflow gave the row a full width to use - the cap, not the
         * space, was the constraint. Multiplying keeps 1.0x pixel-identical.
         */
        <Text
          variant='body.small'
          style={[
            styles.driverName,
            { maxWidth: DRIVER_NAME_MAX_WIDTH * PixelRatio.getFontScale() },
          ]}
          numberOfLines={1}
        >
          {user.firstName} {user.lastName}
        </Text>
      ) : null}
      <TouchableOpacity
        onPress={handleLogout}
        style={styles.logoutBtn}
        accessibilityLabel={t('auth.signOut')}
        accessibilityHint={t('auth.a11ySignOutHint')}
        accessibilityRole='button'
      >
        <Text variant='label.medium' weight='semibold' color='white'>
          {t('auth.signOut')}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

export default function DriverStack() {
  const { t } = useTranslation();

  return (
    <Stack.Navigator
      initialRouteName='DriverOrdersList'
      screenOptions={{
        headerStyle: { backgroundColor: PRIMARY },
        headerTintColor: '#fff',
        // The title is AppHeader's own: the sectionTitle role.
        headerRight: () => <LogoutButton />,
        // AppHeader uses useSafeAreaInsets().top (reads via getRootWindowInsets)
        // which always returns the real status-bar height even on OEM builds
        // where WindowInsets are consumed before reaching the native toolbar.
        header: props => createElement(AppHeader, props),
      }}
    >
      <Stack.Screen
        name='DriverOrdersList'
        component={DriverOrdersListScreen}
        options={{ title: t('driver.availableOrders') }}
      />
      <Stack.Screen
        name='DriverOrderDetail'
        component={DriverOrderDetailScreen}
        options={{ title: t('driver.orderDetails') }}
      />
      <Stack.Screen
        name='DriverActiveOrder'
        component={DriverActiveOrderScreen}
        options={{ title: t('driver.activeDelivery') }}
      />
      <Stack.Screen
        name='DriverEarnings'
        component={DriverEarningsScreen}
        options={{ title: t('driver.earnings') }}
      />
    </Stack.Navigator>
  );
}

const styles = StyleSheet.create({
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    marginEnd: sp.xs,
  },
  driverName: {
    color: 'rgba(255,255,255,0.75)',
    maxWidth: DRIVER_NAME_MAX_WIDTH,
  },
  logoutBtn: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    paddingHorizontal: sp.sm,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
  },
});
