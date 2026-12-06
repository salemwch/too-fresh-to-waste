import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import OrganizationLayout from '@/app/[locale]/(merchant)/merchant/organization/layout';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { OrgLocationsPage } from '../org-locations-page';
import { OrgMembersPage } from '../org-members-page';

/**
 * The organization pages (locations, team members, and their tabs) were
 * English in every language, statuses included, and revoking an invitation
 * that failed said nothing. Each now speaks the page's language, and a failed
 * revoke shows the server's reason and its reference.
 */

const mockToastError = jest.fn();
jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), {
    error: (...args: unknown[]) => mockToastError(...args),
    success: jest.fn(),
    dismiss: jest.fn(),
  }),
}));
// The browser's pathname, under the locale-aware one the tabs read.
jest.mock('next/navigation', () => ({
  usePathname: () => '/fr/merchant/organization/members',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
}));
jest.mock('../location-switcher', () => ({ LocationSwitcher: () => null }));

type Org = { _id: string; name: string; status: string } | null;
let mockOrg: Org = null;
let mockInvitations: {
  _id: string;
  email: string;
  status: string;
  assignedEstablishmentId: string;
}[] = [];
const mockRevoke = jest.fn();
jest.mock('@/hooks/use-organization', () => ({
  organizationKeys: { mine: () => ['organization', 'mine'] },
  useMyOrganization: () => ({ data: mockOrg, isLoading: false }),
  useOrganizationInvitations: () => ({ data: mockInvitations, isLoading: false }),
  useRevokeInvitation: () => ({ mutate: mockRevoke, isPending: false }),
  useCreateOrganization: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useInviteMember: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
const ESTABLISHMENTS = [
  { _id: 'e1', name: 'Lac', status: 'active', address: { city: 'Tunis' } },
  { _id: 'e2', name: 'Sousse', status: 'pending' },
];
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  dashboardKeys: { myEstablishment: () => ['dashboard', 'my-establishment'] },
  useMyEstablishments: () => ({ data: ESTABLISHMENTS, isLoading: false }),
  useMyEstablishment: () => ({ data: { _id: 'e1' } }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const OLD_ENGLISH = [
  'No Organization Yet',
  'Upgrade to an enterprise account',
  'Create Organization',
  'Add Location',
  'Address pending',
  'No manager assigned',
  'Team Members',
  'Manage location managers for',
  'Invite Manager',
  'No invitations yet',
  'Location Manager',
];

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  mockOrg = { _id: 'o1', name: 'Groupe Lac', status: 'pending' };
  mockInvitations = [
    { _id: 'i1', email: 'gerant@lac.tn', status: 'pending', assignedEstablishmentId: 'e1' },
    { _id: 'i2', email: 'chef@sousse.tn', status: 'accepted', assignedEstablishmentId: 'e9' },
    { _id: 'i3', email: 'old@lac.tn', status: 'expired', assignedEstablishmentId: 'e1' },
    { _id: 'i4', email: 'no@lac.tn', status: 'revoked', assignedEstablishmentId: 'e1' },
  ];
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale, ui: React.ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        {ui}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return MESSAGES[locale].dashboard.organization;
}

function expectNoOldEnglish() {
  const text = document.body.textContent ?? '';
  for (const line of OLD_ENGLISH) expect(text).not.toContain(line);
}

describe.each(['fr', 'ar'] as const)('in %s', locale => {
  it('locations: count, statuses, fallbacks and actions in the page language', () => {
    const t = renderIn(locale, <OrgLocationsPage />);
    const badges = MESSAGES[locale].common.badges.establishment;

    expect(screen.getByText(t.status.pending)).toBeInTheDocument();
    expect(screen.getByText(badges.active)).toBeInTheDocument();
    expect(screen.getByText(badges.pending)).toBeInTheDocument();
    expect(screen.getByText(t.locations.addressPending)).toBeInTheDocument();
    expect(screen.getAllByText(t.locations.noManager)).toHaveLength(2);
    expect(screen.getByRole('button', { name: t.locations.add })).toBeInTheDocument();
    expectNoOldEnglish();
  });

  it('locations with no organization: the empty state in the page language', () => {
    mockOrg = null;
    const t = renderIn(locale, <OrgLocationsPage />);

    expect(screen.getByText(t.locations.emptyTitle)).toBeInTheDocument();
    expect(screen.getByText(t.locations.emptyBody)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.createOrg.title })).toBeInTheDocument();
    expectNoOldEnglish();
  });

  it('members: title, role and every invitation status in the page language', () => {
    const t = renderIn(locale, <OrgMembersPage />);

    expect(screen.getByRole('heading', { name: t.members.title })).toBeInTheDocument();
    expect(
      screen.getByText(t.members.description.replace('{name}', 'Groupe Lac')),
    ).toBeInTheDocument();
    for (const status of ['pending', 'accepted', 'expired', 'revoked'] as const) {
      expect(screen.getByText(t.members.status[status])).toBeInTheDocument();
    }
    expect(screen.getAllByText(t.members.role)).toHaveLength(4);
    expectNoOldEnglish();
  });

  it('members with no invitation: the empty state in the page language', () => {
    mockInvitations = [];
    const t = renderIn(locale, <OrgMembersPage />);

    expect(screen.getByText(t.members.emptyTitle)).toBeInTheDocument();
    expect(screen.getByText(t.members.emptyBody)).toBeInTheDocument();
    expectNoOldEnglish();
  });
});

it('locations: the count follows the plural rules of the language', () => {
  renderIn('en', <OrgLocationsPage />);
  expect(screen.getByText('2 locations')).toBeInTheDocument();
});

describe('revoking an invitation', () => {
  it('only a pending invitation can be revoked, and its button says which one', () => {
    const t = renderIn('fr', <OrgMembersPage />);

    const revoke = screen.getByRole('button', {
      name: t.members.revoke.replace('{email}', 'gerant@lac.tn'),
    });
    expect(revoke).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: t.members.revoke.replace('{email}', 'old@lac.tn') }),
    ).toBeNull();
  });

  it("a refused revoke shows the server's reason and its reference", () => {
    mockRevoke.mockImplementation((_id: string, o: { onError: (e: unknown) => void }) =>
      o.onError({
        response: {
          status: 409,
          data: { message: 'Invitation déjà acceptée.', errorId: 'ERR-61' },
        },
      }),
    );
    const t = renderIn('fr', <OrgMembersPage />);

    fireEvent.click(
      screen.getByRole('button', { name: t.members.revoke.replace('{email}', 'gerant@lac.tn') }),
    );

    expect(mockRevoke).toHaveBeenCalledWith('i1', expect.anything());
    expect(mockToastError).toHaveBeenCalledWith(
      'Invitation déjà acceptée.',
      expect.objectContaining({ description: fr.common.errorReference.replace('{id}', 'ERR-61') }),
    );
  });

  it('a revoke with no answer says so in the page language', () => {
    mockRevoke.mockImplementation((_id: string, o: { onError: (e: unknown) => void }) =>
      o.onError(new Error('Network Error')),
    );
    const t = renderIn('ar', <OrgMembersPage />);

    fireEvent.click(
      screen.getByRole('button', { name: t.members.revoke.replace('{email}', 'gerant@lac.tn') }),
    );

    expect(mockToastError).toHaveBeenCalledWith(t.members.revokeFailed, expect.anything());
  });
});

describe('the organization tabs', () => {
  it('are named in the page language, and mark the page open', () => {
    const t = renderIn(
      'fr',
      <OrganizationLayout>
        <p>content</p>
      </OrganizationLayout>,
    );

    const members = screen.getByRole('link', { name: t.tabs.members });
    const locations = screen.getByRole('link', { name: t.tabs.locations });
    expect(members).toHaveAttribute('href', '/fr/merchant/organization/members');
    expect(members.className).toContain('border-primary');
    expect(locations.className).not.toContain('border-primary');
    expect(screen.queryByText('Team Members')).toBeNull();
  });
});
