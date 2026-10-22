/**
 * OrderIssuePhotoField - one photo for a problem report.
 *
 * Says up front whether the photo is required and why ("so our team can see
 * the problem"), offers the camera and the gallery side by side, and once a
 * photo is chosen shows it with a remove action; the two pick buttons stay, as
 * "replace". No permission is asked before the user taps "Take a photo":
 * Android's camera intent needs none while the manifest declares no CAMERA
 * permission, and iOS asks on first use with the Info.plist purpose string.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, View } from 'react-native';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

import type { OrderIssuePhoto } from '../types/orderIssue.types';

const { base: sp, radius, sizing } = spacingTokens;

/** Why a pick failed: the picker's own error codes, plus the form's checks. */
export type OrderIssuePhotoProblem =
  'camera_unavailable' | 'permission' | 'others' | 'type' | 'size';

export interface OrderIssuePhotoFieldProps {
  photo: OrderIssuePhoto | null;
  required: boolean;
  problem: OrderIssuePhotoProblem | null;
  disabled: boolean;
  onTakePhoto: () => void;
  onChooseFromGallery: () => void;
  onRemove: () => void;
}

const OrderIssuePhotoFieldComponent: React.FC<OrderIssuePhotoFieldProps> = ({
  photo,
  required,
  problem,
  disabled,
  onTakePhoto,
  onChooseFromGallery,
  onRemove,
}) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useStyles();

  return (
    <View style={styles.field} testID='order-issue-photo-field'>
      <View style={styles.header}>
        <Text variant='title' size='md' weight='semibold' accessibilityRole='header'>
          {t('orderIssue.photoLabel')}
        </Text>
        <Text
          variant='body'
          size='sm'
          weight='semibold'
          style={required ? styles.required : styles.optional}
        >
          {required ? t('orderIssue.photoRequired') : t('orderIssue.photoOptional')}
        </Text>
      </View>
      <Text variant='body' size='sm' style={styles.hint}>
        {required ? t('orderIssue.photoRequiredHint') : t('orderIssue.photoOptionalHint')}
      </Text>

      {photo ? (
        <View style={styles.preview}>
          <Image
            source={{ uri: photo.uri }}
            style={styles.image}
            resizeMode='cover'
            accessible
            accessibilityIgnoresInvertColors
            accessibilityLabel={t('orderIssue.a11yPhotoPreview')}
            accessibilityHint={t('orderIssue.a11yPhotoPreviewHint')}
            testID='order-issue-photo-preview'
          />
          <Button
            variant='ghost'
            size='sm'
            leftIcon='trash-outline'
            leftIconFamily='Ionicons'
            onPress={onRemove}
            disabled={disabled}
            testID='order-issue-photo-remove'
          >
            {t('orderIssue.removePhoto')}
          </Button>
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button
          variant='outline'
          size='md'
          leftIcon='camera-outline'
          leftIconFamily='Ionicons'
          onPress={onTakePhoto}
          disabled={disabled}
          style={styles.action}
          testID='order-issue-take-photo'
        >
          {t('orderIssue.takePhoto')}
        </Button>
        <Button
          variant='outline'
          size='md'
          leftIcon='images'
          leftIconFamily='Ionicons'
          onPress={onChooseFromGallery}
          disabled={disabled}
          style={styles.action}
          testID='order-issue-choose-photo'
        >
          {t('orderIssue.chooseFromGallery')}
        </Button>
      </View>

      {problem ? (
        <View style={styles.problem} accessibilityLiveRegion='polite'>
          <Icon
            name='alert-circle-outline'
            family='Ionicons'
            size={sizing.icon.md}
            color={colors.error}
            accessibilityElementsHidden
            importantForAccessibility='no'
          />
          <Text
            variant='body'
            size='sm'
            style={styles.problemText}
            testID='order-issue-photo-problem'
          >
            {t(`orderIssue.photoErrors.${problem}`)}
          </Text>
        </View>
      ) : null}
    </View>
  );
};

export const OrderIssuePhotoField = React.memo(OrderIssuePhotoFieldComponent);
OrderIssuePhotoField.displayName = 'OrderIssuePhotoField';

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    field: {
      gap: sp.sm,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: sp.sm,
    },
    required: {
      color: c.error,
    },
    optional: {
      color: c.onSurfaceVariant,
    },
    hint: {
      color: c.onSurfaceVariant,
    },
    preview: {
      alignItems: 'flex-start',
      gap: sp.xs,
    },
    image: {
      width: '100%',
      aspectRatio: 4 / 3,
      borderRadius: radius.lg,
      backgroundColor: c.surfaceVariant,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: sp.sm,
    },
    action: {
      flexGrow: 1,
    },
    problem: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: sp.xs,
    },
    problemText: {
      flex: 1,
      color: c.error,
    },
  }),
);
