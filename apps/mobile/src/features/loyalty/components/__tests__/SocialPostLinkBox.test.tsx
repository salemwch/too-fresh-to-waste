/**
 * SocialPostLinkBox - the link box, over the HTTP seam: the real service,
 * hooks and cache run; only the client is faked.
 *
 * - Every state the server's box can be in shows its own copy: loading, failed,
 *   no bag, open, refused (each reason), pending, approved.
 * - A link the server would refuse is refused here, without a request.
 * - A sent link shows as sent at once; a refusal shows the server's own words
 *   and reads the box again, because a 409 means the box moved.
 * - Each refusal reason has its copy in en / fr / ar.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { SocialPostRefusalReason } from '@foodwaste/shared';

import { linkBoxView, REFUSAL_COPY, SocialPostLinkBox } from '../SocialPostLinkBox';

import type { SocialPostBox, SocialPostClaimView } from '../../services/socialPostsService';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-navigation/native', () => ({ useFocusEffect: () => undefined }));
// The real hook, without the barrel's persister / NetInfo platform setup.
jest.mock('@/lib/react-query', () => jest.requireActual('@/lib/react-query/hooks'));

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    post: (...a: unknown[]) => mockPost(...a),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));
const mockToast = jest.fn();
jest.mock('@/utils/toast', () => ({ showSuccessToast: (...a: unknown[]) => mockToast(...a) }));

const sb = en.loyalty.socialBox;
const SHOP = 'Boulangerie Ennasr';
const POINTS = { video: 30, photo: 15, review: 10 };

const claim = (over: Partial<SocialPostClaimView> = {}): SocialPostClaimView => ({
  id: 'c1',
  kind: 'video',
  url: 'https://www.instagram.com/reel/C9x',
  status: 'pending',
  approvedKind: null,
  pointsAwarded: null,
  refusalReason: null,
  createdAt: '2026-10-26T10:00:00.000Z',
  decidedAt: null,
  ...over,
});

const box = (over: Partial<SocialPostBox> = {}): SocialPostBox => ({
  order: {
    id: 'order-1',
    orderNumber: 'ORD-1',
    establishmentId: 'est-1',
    establishmentName: SHOP,
    receivedAt: '2026-10-26T09:00:00.000Z',
  },
  open: true,
  claim: null,
  points: POINTS,
  ...over,
});

const ok = (data: unknown) => ({ data: { status: 200, message: 'ok', data } });

const config = { url: '/social-posts', headers: {} } as InternalAxiosRequestConfig;
function rejection(status: number, code: string, message: string): AxiosError {
  const response: AxiosResponse = {
    data: { status, code, message },
    status,
    statusText: '',
    headers: {},
    config,
  };
  return new AxiosError(`status ${status}`, 'ERR_BAD_REQUEST', config, null, response);
}

let queryClient: QueryClient;

function renderBox() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <SocialPostLinkBox />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

const fill = (link: string) => {
  fireEvent.press(screen.getByText(sb.kindVideo.replace('{{points}}', '30')));
  fireEvent.changeText(screen.getByPlaceholderText(sb.linkPlaceholder), link);
  fireEvent.press(screen.getByRole('checkbox'));
};
const send = () => fireEvent.press(screen.getByText(sb.send));

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockToast.mockReset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});
afterEach(() => {
  queryClient.clear();
});

describe('linkBoxView', () => {
  it.each<[string, Partial<SocialPostBox>, string]>([
    ['no bag', { order: null, open: false }, 'none'],
    ['open, nothing sent', {}, 'form'],
    ['open, last link refused', { claim: claim({ status: 'refused' }) }, 'refused'],
    ['sent, waiting', { open: false, claim: claim() }, 'pending'],
    ['approved', { open: false, claim: claim({ status: 'approved' }) }, 'approved'],
    // Unreachable by construction; must not offer a form the server refuses.
    ['closed with nothing sent', { open: false }, 'none'],
  ])('%s', (_case, over, expected) => {
    expect(linkBoxView(box(over))).toBe(expected);
  });
});

describe('SocialPostLinkBox', () => {
  it('shimmers while the box loads', () => {
    mockGet.mockReturnValue(new Promise(() => undefined));
    renderBox();

    expect(screen.getByTestId('social-box-loading')).toBeTruthy();
  });

  it('says it could not load, and reads the box again on retry', async () => {
    mockGet.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(ok(box()));
    renderBox();

    fireEvent.press(await screen.findByText(en.common.retry));

    expect(await screen.findByText(sb.kindLegend)).toBeTruthy();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockGet.mock.calls[0]?.[0]).toBe('/social-posts/me');
  });

  it('with no bag yet, says a pickup opens it', async () => {
    mockGet.mockResolvedValue(ok(box({ order: null, open: false })));
    renderBox();

    expect(await screen.findByText(sb.noneTitle)).toBeTruthy();
    expect(screen.queryByText(sb.send)).toBeNull();
  });

  it('names the bag and the shop to tag', async () => {
    mockGet.mockResolvedValue(ok(box()));
    renderBox();

    expect(await screen.findByText(sb.bagFrom.replace('{{shop}}', SHOP))).toBeTruthy();
    expect(screen.getByText(sb.tagsConfirm.replace('{{shop}}', SHOP))).toBeTruthy();
    expect(screen.getByText(sb.kindPhoto.replace('{{points}}', '15'))).toBeTruthy();
  });

  it('cannot be sent until the kind, the link and the tick are all there', async () => {
    mockGet.mockResolvedValue(ok(box()));
    renderBox();
    await screen.findByText(sb.kindLegend);

    fireEvent.changeText(
      screen.getByPlaceholderText(sb.linkPlaceholder),
      'https://x.com/a/status/1',
    );
    send();
    fireEvent.press(screen.getByRole('checkbox'));
    send();

    expect(mockPost).not.toHaveBeenCalled();
  });

  it.each(['instagram.com/reel/C9x', 'http://instagram.com/reel/C9x', 'https://example.com/p/1'])(
    'refuses %s without a request',
    async link => {
      mockGet.mockResolvedValue(ok(box()));
      renderBox();
      await screen.findByText(sb.kindLegend);

      fill(link);
      send();

      expect(screen.getByText(sb.linkInvalid)).toBeTruthy();
      expect(mockPost).not.toHaveBeenCalled();
    },
  );

  it('sends the bag, the kind and the trimmed link, then shows it as sent', async () => {
    mockGet.mockResolvedValue(ok(box()));
    mockPost.mockResolvedValue(ok(claim()));
    renderBox();
    await screen.findByText(sb.kindLegend);

    fill('  https://www.instagram.com/reel/C9x  ');
    send();

    expect(await screen.findByText(sb.pendingTitle)).toBeTruthy();
    expect(mockPost).toHaveBeenCalledWith('/social-posts', {
      orderId: 'order-1',
      kind: 'video',
      url: 'https://www.instagram.com/reel/C9x',
      tagsConfirmed: true,
    });
    expect(mockToast).toHaveBeenCalledWith(sb.sentToast);
    // Shown from the answer, not a second read.
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it("shows the server's words for a refusal and reads the box again", async () => {
    mockGet.mockResolvedValue(ok(box()));
    mockPost.mockRejectedValue(
      rejection(409, 'SOCIAL_POST_LINK_USED', 'Ce lien a déjà été envoyé.'),
    );
    renderBox();
    await screen.findByText(sb.kindLegend);

    fill('https://www.instagram.com/reel/C9x');
    send();

    expect(await screen.findByText('Ce lien a déjà été envoyé.')).toBeTruthy();
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
  });

  it('a 409 that moves the box to another bag starts that bag from an empty form', async () => {
    const NEXT_SHOP = 'Patisserie Lac';
    mockGet.mockResolvedValueOnce(ok(box())).mockResolvedValueOnce(
      ok(
        box({
          order: {
            id: 'order-2',
            orderNumber: 'ORD-2',
            establishmentId: 'est-2',
            establishmentName: NEXT_SHOP,
            receivedAt: '2026-10-26T11:00:00.000Z',
          },
        }),
      ),
    );
    mockPost.mockRejectedValue(rejection(409, 'SOCIAL_POST_BOX_MOVED', 'Une autre commande.'));
    renderBox();
    await screen.findByText(sb.kindLegend);

    fill('https://www.instagram.com/reel/C9x');
    send();

    expect(await screen.findByText(sb.bagFrom.replace('{{shop}}', NEXT_SHOP))).toBeTruthy();
    // The kind, the link, the tick and the old bag's error do not carry over.
    expect(
      screen.getByRole('radio', { name: sb.kindVideo.replace('{{points}}', '30') }).props[
        'accessibilityState'
      ],
    ).toMatchObject({ checked: false });
    expect(screen.getByPlaceholderText(sb.linkPlaceholder).props['value']).toBe('');
    expect(screen.getByRole('checkbox').props['accessibilityState']).toMatchObject({
      checked: false,
    });
    expect(screen.queryByText('Une autre commande.')).toBeNull();
  });

  it('a 400 shows its words and leaves the box as it was', async () => {
    mockGet.mockResolvedValue(ok(box()));
    mockPost.mockRejectedValue(rejection(400, 'SOCIAL_POST_LINK_INVALID', 'Lien invalide.'));
    renderBox();
    await screen.findByText(sb.kindLegend);

    fill('https://www.instagram.com/reel/C9x');
    send();

    expect(await screen.findByText('Lien invalide.')).toBeTruthy();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['video', sb.pendingBodyVideo],
    ['photo', sb.pendingBodyPhoto],
  ] as const)('a %s waiting for a check says what was sent', async (kind, body) => {
    mockGet.mockResolvedValue(ok(box({ open: false, claim: claim({ kind }) })));
    renderBox();

    expect(await screen.findByText(sb.pendingTitle)).toBeTruthy();
    expect(screen.getByText(new RegExp(body.slice(0, 10)))).toBeTruthy();
  });

  it('an approved post says the points added, as the kind it was approved as', async () => {
    mockGet.mockResolvedValue(
      ok(
        box({
          open: false,
          claim: claim({
            status: 'approved',
            kind: 'video',
            approvedKind: 'photo',
            pointsAwarded: 15,
          }),
        }),
      ),
    );
    renderBox();

    expect(
      await screen.findByText(i18next.t('loyalty.socialBox.approvedTitle', { count: 15 })),
    ).toBeTruthy();
    expect(screen.getByText(sb.approvedBodyPhoto.replace('{{shop}}', SHOP))).toBeTruthy();
  });

  describe.each(Object.values(SocialPostRefusalReason))('refused: %s', reason => {
    it('says why, then "Send another link" opens the form', async () => {
      mockGet.mockResolvedValue(
        ok(box({ claim: claim({ status: 'refused', refusalReason: reason }) })),
      );
      renderBox();

      expect(await screen.findByText(i18next.t(REFUSAL_COPY[reason].title))).toBeTruthy();
      expect(screen.getByText(i18next.t(REFUSAL_COPY[reason].hint, { shop: SHOP }))).toBeTruthy();
      expect(screen.queryByText(sb.send)).toBeNull();

      fireEvent.press(screen.getByText(sb.sendAnother));

      expect(screen.getByText(sb.send)).toBeTruthy();
    });
  });

  it('refused with no reason: the general copy', async () => {
    mockGet.mockResolvedValue(ok(box({ claim: claim({ status: 'refused' }) })));
    renderBox();

    expect(await screen.findByText(sb.refusedTitle)).toBeTruthy();
    expect(screen.getByText(sb.refusedHint)).toBeTruthy();
  });

  it('a newer box after "Send another link" starts from its own state', async () => {
    mockGet.mockResolvedValue(
      ok(box({ claim: claim({ id: 'c1', status: 'refused', refusalReason: 'not_public' }) })),
    );
    renderBox();
    fireEvent.press(await screen.findByText(sb.sendAnother));

    await act(async () => {
      queryClient.setQueryData(
        ['loyalty', 'social-post-box'],
        box({ claim: claim({ id: 'c2', status: 'refused', refusalReason: 'not_a_post' }) }),
      );
    });

    expect(await screen.findByText(i18next.t(REFUSAL_COPY.not_a_post.title))).toBeTruthy();
    expect(screen.queryByText(sb.send)).toBeNull();
  });
});

describe.each([
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const)('refusal copy in %s', (_locale, bundle) => {
  it.each(Object.values(SocialPostRefusalReason))('%s has a title and a hint', reason => {
    const at = (path: string): unknown =>
      path
        .split('.')
        .reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], bundle);

    expect(typeof at(REFUSAL_COPY[reason].title)).toBe('string');
    expect(typeof at(REFUSAL_COPY[reason].hint)).toBe('string');
  });
});
