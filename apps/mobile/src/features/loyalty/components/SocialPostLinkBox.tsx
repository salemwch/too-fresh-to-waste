/**
 * SocialPostLinkBox - where the customer sends the link to a post about their
 * latest bag, and sees what became of it.
 *
 * Its state is the server's box (GET /social-posts/me), never a guess:
 *
 *   loading               shimmer
 *   failed, nothing yet   message + retry
 *   no bag                "Pick up a bag to share it"
 *   open, nothing sent    the form
 *   open, last refused    the reason + "Send another link" (then the form)
 *   pending               "Sent for check"
 *   approved              "+N points added"
 *
 * The link is checked with the server's own parser (`parseSocialPostLink`)
 * before it is sent, so a link the server would refuse is refused here, in the
 * reader's language, without a request.
 */

import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { Button, Icon, Input, Text } from '@/design-system/components/atoms';
import { ShimmerBlock, useShimmerAnimation } from '@/design-system/components/atoms/ShimmerBlock';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { shortDate } from '@/utils/shortDate';
import { showSuccessToast } from '@/utils/toast';

import { parseSocialPostLink, SocialPostKind, SocialPostRefusalReason } from '@foodwaste/shared';

import { useSocialPostBox, useSubmitSocialPost } from '../hooks/useSocialPostBox';

import type { SocialPostBox } from '../services/socialPostsService';

const { base: sp, radius } = spacingTokens;

/**
 * The copy for each refusal reason. Keyed by the shared enum, so a new reason
 * does not compile without its copy; `SocialPostLinkBox.test` checks each key
 * in en / fr / ar.
 */
export const REFUSAL_COPY: Readonly<
  Record<SocialPostRefusalReason, { readonly title: string; readonly hint: string }>
> = Object.freeze({
  [SocialPostRefusalReason.OUR_PAGE_NOT_TAGGED]: {
    title: 'loyalty.socialBox.refused.our_page_not_tagged.title',
    hint: 'loyalty.socialBox.refused.our_page_not_tagged.hint',
  },
  [SocialPostRefusalReason.SHOP_NOT_TAGGED]: {
    title: 'loyalty.socialBox.refused.shop_not_tagged.title',
    hint: 'loyalty.socialBox.refused.shop_not_tagged.hint',
  },
  [SocialPostRefusalReason.NOT_PUBLIC]: {
    title: 'loyalty.socialBox.refused.not_public.title',
    hint: 'loyalty.socialBox.refused.not_public.hint',
  },
  [SocialPostRefusalReason.NOT_THIS_BAG]: {
    title: 'loyalty.socialBox.refused.not_this_bag.title',
    hint: 'loyalty.socialBox.refused.not_this_bag.hint',
  },
  [SocialPostRefusalReason.LINK_ALREADY_USED]: {
    title: 'loyalty.socialBox.refused.link_already_used.title',
    hint: 'loyalty.socialBox.refused.link_already_used.hint',
  },
  [SocialPostRefusalReason.NOT_A_POST]: {
    title: 'loyalty.socialBox.refused.not_a_post.title',
    hint: 'loyalty.socialBox.refused.not_a_post.hint',
  },
  [SocialPostRefusalReason.ORDER_CANCELLED]: {
    title: 'loyalty.socialBox.refused.order_cancelled.title',
    hint: 'loyalty.socialBox.refused.order_cancelled.hint',
  },
});

const KINDS = [SocialPostKind.VIDEO, SocialPostKind.PHOTO] as const;

/** What the box shows, from the server's box alone. */
export type LinkBoxView = 'none' | 'form' | 'refused' | 'pending' | 'approved';

export function linkBoxView(box: SocialPostBox): LinkBoxView {
  if (!box.order) return 'none';
  const status = box.claim?.status;
  if (box.open) return status === 'refused' ? 'refused' : 'form';
  if (status === 'pending') return 'pending';
  if (status === 'approved') return 'approved';
  // Closed with no live link: unreachable by construction (the server opens
  // the box whenever there is a bag and no pending or approved link), so it
  // reads as no box rather than a form the server would refuse.
  return 'none';
}

// ─── Parts ────────────────────────────────────────────────────────────────────

interface NoticeProps {
  icon: string;
  tone: 'neutral' | 'success' | 'error';
  title?: string;
  body: string;
}

const Notice: React.FC<NoticeProps> = ({ icon, tone, title, body }) => {
  const theme = useTheme();
  const palette =
    tone === 'success'
      ? { bg: theme.colors.successContainer, fg: theme.colors.onSuccessContainer }
      : tone === 'error'
        ? { bg: theme.colors.errorContainer, fg: theme.colors.onErrorContainer }
        : { bg: theme.colors.surfaceVariant, fg: theme.colors.onSurfaceVariant };
  return (
    <View style={[styles.notice, { backgroundColor: palette.bg }]}>
      <Icon name={icon} family='Ionicons' size={22} color={palette.fg} />
      <View style={styles.noticeText}>
        {title ? (
          <Text
            variant='body.medium'
            weight='semibold'
            style={{ color: palette.fg }}
            accessibilityRole='header'
          >
            {title}
          </Text>
        ) : null}
        <Text variant='body.medium' style={{ color: theme.colors.onSurface }}>
          {body}
        </Text>
      </View>
    </View>
  );
};

const LinkBoxSkeleton: React.FC = () => {
  const anim = useShimmerAnimation();
  return (
    <View style={styles.skeleton} testID='social-box-loading'>
      <ShimmerBlock animValue={anim} width='60%' height={16} borderRadius={radius.md} />
      <ShimmerBlock animValue={anim} width='40%' height={12} borderRadius={radius.md} />
      <ShimmerBlock animValue={anim} width='100%' height={44} borderRadius={radius.lg} />
    </View>
  );
};

// ─── Form ─────────────────────────────────────────────────────────────────────

type BoxWithBag = SocialPostBox & { order: NonNullable<SocialPostBox['order']> };

const LinkForm: React.FC<{ box: BoxWithBag }> = ({ box }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const submit = useSubmitSocialPost();
  const { mutate: send, reset: resetSubmit } = submit;
  const shop = box.order.establishmentName;
  const orderId = box.order.id;

  const [kind, setKind] = useState<SocialPostKind | null>(null);
  const [link, setLink] = useState('');
  const [tagged, setTagged] = useState(false);
  const [linkInvalid, setLinkInvalid] = useState(false);

  const handleLinkChange = useCallback(
    (value: string) => {
      setLink(value);
      setLinkInvalid(false);
      resetSubmit();
    },
    [resetSubmit],
  );

  const handleSend = useCallback(() => {
    if (kind === null || !tagged) return;
    const parsed = parseSocialPostLink(link);
    if (parsed === null) {
      setLinkInvalid(true);
      return;
    }
    send(
      { orderId, kind, url: parsed.url, tagsConfirmed: true },
      { onSuccess: () => showSuccessToast(t('loyalty.socialBox.sentToast')) },
    );
  }, [kind, tagged, link, send, orderId, t]);

  const canSend = kind !== null && tagged && link.trim() !== '' && !submit.isPending;

  return (
    <View style={styles.form}>
      <Text variant='label.medium'>{t('loyalty.socialBox.kindLegend')}</Text>
      <View style={styles.segment} accessibilityRole='radiogroup'>
        {KINDS.map(option => {
          const selected = kind === option;
          const ink = selected ? theme.colors.onPrimaryContainer : theme.colors.onSurface;
          return (
            <Pressable
              key={option}
              onPress={() => setKind(option)}
              accessibilityRole='radio'
              accessibilityState={{ checked: selected }}
              style={[
                styles.segmentItem,
                {
                  borderColor: selected ? theme.colors.primary : theme.colors.outlineVariant,
                  backgroundColor: selected ? theme.colors.primaryContainer : theme.colors.surface,
                },
              ]}
            >
              <Icon
                name={option === SocialPostKind.VIDEO ? 'videocam-outline' : 'camera-outline'}
                family='Ionicons'
                size={18}
                color={ink}
              />
              <Text
                variant='label.medium'
                weight={selected ? 'semibold' : 'regular'}
                style={{ color: ink }}
              >
                {option === SocialPostKind.VIDEO
                  ? t('loyalty.socialBox.kindVideo', { points: box.points.video })
                  : t('loyalty.socialBox.kindPhoto', { points: box.points.photo })}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Input
        label={t('loyalty.socialBox.linkLabel')}
        placeholder={t('loyalty.socialBox.linkPlaceholder')}
        value={link}
        onChangeText={handleLinkChange}
        keyboardType='url'
        autoCapitalize='none'
        autoCorrect={false}
        textContentType='URL'
        {...(linkInvalid ? { errorText: t('loyalty.socialBox.linkInvalid') } : {})}
      />

      <Pressable
        onPress={() => setTagged(value => !value)}
        accessibilityRole='checkbox'
        accessibilityState={{ checked: tagged }}
        style={styles.checkRow}
      >
        <Icon
          name={tagged ? 'checkbox' : 'square-outline'}
          family='Ionicons'
          size={22}
          color={tagged ? theme.colors.primary : theme.colors.onSurfaceVariant}
        />
        <Text variant='body.medium' style={styles.checkText}>
          {t('loyalty.socialBox.tagsConfirm', { shop })}
        </Text>
      </Pressable>

      {/* The server's own copy, in the request's language (toServiceError). */}
      {submit.error ? (
        <Notice icon='alert-circle-outline' tone='error' body={submit.error.message} />
      ) : null}

      <Button
        variant='primary'
        size='lg'
        fullWidth
        disabled={!canSend}
        loading={submit.isPending}
        onPress={handleSend}
      >
        {t('loyalty.socialBox.send')}
      </Button>
      <Text variant='body.small' color='secondary' align='center'>
        {t('loyalty.socialBox.openUntil')}
      </Text>
    </View>
  );
};

// ─── Box ──────────────────────────────────────────────────────────────────────

export const SocialPostLinkBox: React.FC = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const { data: box, isLoading, refetch } = useSocialPostBox();
  // "Send another link" opens the form for the refused link it was pressed
  // on. Held as that claim's id, so another claim (a newer pickup's box, a
  // second refusal) starts from its own state, with no stale render between.
  const [resendingFor, setResendingFor] = useState<string | null>(null);
  const claimId = box?.claim?.id ?? null;
  const resending = claimId !== null && resendingFor === claimId;

  if (!box) {
    if (isLoading) return <LinkBoxSkeleton />;
    return (
      <View style={styles.errorBox}>
        <Text variant='body.medium' color='secondary' align='center'>
          {t('loyalty.socialBox.loadFailed')}
        </Text>
        <Button
          variant='outline'
          size='sm'
          onPress={() => {
            void refetch();
          }}
        >
          {t('common.retry')}
        </Button>
      </View>
    );
  }

  const view = linkBoxView(box);
  const order = box.order;
  if (view === 'none' || !order) {
    return (
      <Notice
        icon='bag-handle-outline'
        tone='neutral'
        title={t('loyalty.socialBox.noneTitle')}
        body={t('loyalty.socialBox.noneBody')}
      />
    );
  }

  const shop = order.establishmentName;
  const locale = i18n.language;
  const claim = box.claim;
  const isVideo = (claim?.approvedKind ?? claim?.kind) === SocialPostKind.VIDEO;

  let body: React.ReactNode;
  if (view === 'pending' && claim) {
    body = (
      <Notice
        icon='time-outline'
        tone='neutral'
        title={t('loyalty.socialBox.pendingTitle')}
        body={t(
          isVideo ? 'loyalty.socialBox.pendingBodyVideo' : 'loyalty.socialBox.pendingBodyPhoto',
          { shop, date: shortDate(claim.createdAt, locale) ?? '' },
        )}
      />
    );
  } else if (view === 'approved' && claim) {
    body = (
      <Notice
        icon='checkmark-circle'
        tone='success'
        title={t('loyalty.socialBox.approvedTitle', { count: claim.pointsAwarded ?? 0 })}
        body={t(
          isVideo ? 'loyalty.socialBox.approvedBodyVideo' : 'loyalty.socialBox.approvedBodyPhoto',
          { shop },
        )}
      />
    );
  } else if (view === 'refused' && !resending) {
    const reason = claim?.refusalReason;
    const copy = reason ? REFUSAL_COPY[reason] : undefined;
    body = (
      <View style={styles.form}>
        <Notice
          icon='close-circle-outline'
          tone='error'
          title={copy ? t(copy.title) : t('loyalty.socialBox.refusedTitle')}
          body={copy ? t(copy.hint, { shop }) : t('loyalty.socialBox.refusedHint')}
        />
        <Button variant='outline' size='md' fullWidth onPress={() => setResendingFor(claimId)}>
          {t('loyalty.socialBox.sendAnother')}
        </Button>
      </View>
    );
  } else {
    // Keyed by the bag: a box that moves to another bag (a 409, a newer
    // pickup) starts that bag's form empty, never with the last one's link.
    body = <LinkForm key={order.id} box={{ ...box, order }} />;
  }

  return (
    <View style={[styles.box, { borderColor: theme.colors.outlineVariant }]}>
      <View style={styles.bagRow}>
        <View style={[styles.bagMark, { backgroundColor: theme.colors.primaryContainer }]}>
          <Icon
            name='bag-handle-outline'
            family='Ionicons'
            size={20}
            color={theme.colors.onPrimaryContainer}
          />
        </View>
        <View style={styles.bagText}>
          <Text variant='cardTitle'>{t('loyalty.socialBox.bagFrom', { shop })}</Text>
          <Text variant='body.small' color='secondary'>
            {t('loyalty.socialBox.receivedOn', { date: shortDate(order.receivedAt, locale) ?? '' })}
          </Text>
        </View>
      </View>
      {body}
    </View>
  );
};

const styles = StyleSheet.create({
  box: {
    borderWidth: 1,
    borderRadius: radius.xl,
    padding: sp.md,
    gap: sp.md,
  },
  bagRow: { flexDirection: 'row', alignItems: 'center', gap: sp[3] },
  bagMark: {
    width: 40,
    height: 40,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bagText: { flex: 1, gap: sp.xxs },
  form: { gap: sp[3] },
  segment: { flexDirection: 'row', gap: sp.sm },
  segmentItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: sp.xs,
    borderWidth: 1.5,
    borderRadius: radius.lg,
    paddingVertical: sp[3],
  },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: sp.sm },
  checkText: { flex: 1 },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: sp[3],
    borderRadius: radius.lg,
    padding: sp[3],
  },
  noticeText: { flex: 1, gap: sp.xxs },
  skeleton: { gap: sp.sm, paddingVertical: sp.sm },
  errorBox: { alignItems: 'center', gap: sp[3], paddingVertical: sp.md },
});
