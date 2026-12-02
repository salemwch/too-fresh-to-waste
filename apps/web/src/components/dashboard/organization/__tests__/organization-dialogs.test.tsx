import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { organizationService } from '@/services/organization.service';

import { AddLocationDialog } from '../add-location-dialog';
import { CreateOrgDialog } from '../create-org-dialog';
import { InviteMemberDialog } from '../invite-member-dialog';

/**
 * The three organization dialogs (create, add a location, invite a manager)
 * were written in English only, and the invite dialog said nothing at all
 * when the invitation failed: its `mutateAsync` had no catch, so the button
 * stopped spinning and the dialog sat there. Each now speaks the page's
 * language, and every failure shows the server's reason and its reference.
 */

const mockCreateOrg = jest.fn();
const mockInvite = jest.fn();
jest.mock('@/hooks/use-organization', () => ({
  organizationKeys: { mine: () => ['organization', 'mine'] },
  useCreateOrganization: () => ({ mutateAsync: mockCreateOrg, isPending: false }),
  useInviteMember: () => ({ mutateAsync: mockInvite, isPending: false }),
}));
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  dashboardKeys: { myEstablishment: () => ['dashboard', 'my-establishment'] },
  useMyEstablishment: () => ({
    data: { _id: 'est-1', name: 'Boulangerie Lac', address: { city: 'Tunis' } },
  }),
}));
jest.mock('@/services/organization.service', () => ({
  organizationService: { createEstablishment: jest.fn(), addEstablishment: jest.fn() },
}));
jest.mock('@/lib/auth', () => ({
  useAuthStore: (select: (s: { user: null }) => unknown) => select({ user: null }),
}));
// The search itself has its own tests; here it only hands back a bakery.
jest.mock('@/components/merchant-signup/business-search-autocomplete', () => ({
  BusinessSearchAutocomplete: ({ onSelect }: { onSelect: (d: unknown) => void }) => (
    <button
      type='button'
      onClick={() =>
        onSelect({
          name: 'Boulangerie Lac',
          formattedAddress: 'Les Berges du Lac, Tunis',
          coords: { lat: 36.83, lng: 10.23 },
          types: ['bakery'],
        })
      }
    >
      pick-business
    </button>
  ),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

/** Every English line the dialogs used to hard-code. */
const OLD_ENGLISH = [
  'Create Organization',
  'Organization Name',
  'The brand or company name that groups your locations.',
  'Your current establishment will be the first location:',
  'Find Your Location',
  'Search for the business you want to add as a new location.',
  'Selecting a business will auto-fill address and type details.',
  'Confirm Location Type',
  'Establishment Type',
  'Bakery',
  'Back',
  'Create Location',
  'Invite Location Manager',
  'Email',
  'Assign to Location',
  'Send Invitation',
];

const SERVER_REFUSAL = {
  response: {
    status: 409,
    data: { code: 'ALREADY_MEMBER', message: 'Ce compte gère déjà un site.', errorId: 'ERR-77' },
  },
};

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale, ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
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
}

const openTrigger = <button type='button'>open</button>;

function expectNoOldEnglish() {
  const text = document.body.textContent ?? '';
  for (const line of OLD_ENGLISH) expect(text).not.toContain(line);
}

const ESTABLISHMENTS = [
  { _id: 'est-1', name: 'Boulangerie Lac', address: { city: 'Tunis' } },
] as unknown as React.ComponentProps<typeof InviteMemberDialog>['establishments'];

async function openInvite(locale: Locale) {
  renderIn(
    locale,
    <InviteMemberDialog orgId='org-1' establishments={ESTABLISHMENTS} trigger={openTrigger} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'open' }));
  const t = MESSAGES[locale].dashboard.organization.invite;
  const dialog = await screen.findByRole('dialog', { name: t.title });
  fireEvent.change(within(dialog).getByLabelText(t.emailLabel), {
    target: { value: 'gerant@lac.tn' },
  });
  // Radix keeps a hidden native <select> in step with the visible one.
  const native = dialog.ownerDocument.querySelector('select');
  if (!native) throw new Error('the location select has no native control');
  fireEvent.change(native, { target: { value: 'est-1' } });
  return { dialog, t };
}

describe.each(['fr', 'ar'] as const)('the organization dialogs in %s', locale => {
  const t = MESSAGES[locale].dashboard.organization;

  it('create: its own words, none of the old English', async () => {
    renderIn(locale, <CreateOrgDialog trigger={openTrigger} />);
    fireEvent.click(screen.getByRole('button', { name: 'open' }));

    const dialog = await screen.findByRole('dialog', { name: t.createOrg.title });
    expect(within(dialog).getByText(t.createOrg.nameHint)).toBeInTheDocument();
    expect(within(dialog).getByText(t.createOrg.firstLocation)).toBeInTheDocument();
    expectNoOldEnglish();
  });

  it('add a location: both steps, and the type in the page language', async () => {
    renderIn(locale, <AddLocationDialog orgId='org-1' trigger={openTrigger} />);
    fireEvent.click(screen.getByRole('button', { name: 'open' }));

    expect(await screen.findByText(t.addLocation.searchTitle)).toBeInTheDocument();
    expect(screen.getByText(t.addLocation.searchHint)).toBeInTheDocument();
    expectNoOldEnglish();

    fireEvent.click(screen.getByRole('button', { name: 'pick-business' }));
    expect(await screen.findByText(t.addLocation.confirmTitle)).toBeInTheDocument();
    expect(
      screen.getByText(MESSAGES[locale].dashboard.adminShared.establishmentTypes.bakery),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.addLocation.submit })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.addLocation.back })).toBeInTheDocument();
    expectNoOldEnglish();
  });

  it('invite: its own words, none of the old English', async () => {
    await openInvite(locale);
    expect(screen.getByRole('button', { name: t.invite.submit })).toBeInTheDocument();
    expectNoOldEnglish();
  });
});

describe('a failed invitation', () => {
  it("keeps the dialog open with the server's reason and its reference", async () => {
    mockInvite.mockRejectedValue(SERVER_REFUSAL);
    const { dialog, t } = await openInvite('fr');

    fireEvent.click(within(dialog).getByRole('button', { name: t.submit }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Ce compte gère déjà un site.');
    expect(alert).toHaveTextContent(fr.common.errorReference.replace('{id}', 'ERR-77'));
    expect(mockInvite).toHaveBeenCalledWith({
      email: 'gerant@lac.tn',
      assignedEstablishmentId: 'est-1',
    });
    // What was typed is still there to send again.
    expect(within(dialog).getByLabelText(t.emailLabel)).toHaveValue('gerant@lac.tn');
  });

  it('says its own translated line when no answer came, with no reference', async () => {
    mockInvite.mockRejectedValue(new Error('Network Error'));
    const { dialog, t } = await openInvite('ar');

    fireEvent.click(within(dialog).getByRole('button', { name: t.submit }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(t.failed);
    expect(alert).not.toHaveTextContent('Network Error');
    expect(alert.textContent).not.toMatch(/ERR-/u);
  });

  it('closes when the invitation is sent, and says nothing', async () => {
    mockInvite.mockResolvedValue({});
    const { dialog, t } = await openInvite('en');

    fireEvent.click(within(dialog).getByRole('button', { name: t.submit }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a failed create', () => {
  it("organization: the server's reason and reference", async () => {
    mockCreateOrg.mockRejectedValue(SERVER_REFUSAL);
    renderIn('fr', <CreateOrgDialog trigger={openTrigger} />);
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    const t = fr.dashboard.organization.createOrg;
    const dialog = await screen.findByRole('dialog', { name: t.title });

    fireEvent.change(within(dialog).getByLabelText(t.nameLabel), {
      target: { value: 'Groupe Lac' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: t.title }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Ce compte gère déjà un site.');
    expect(alert).toHaveTextContent(fr.common.errorReference.replace('{id}', 'ERR-77'));
  });

  it('organization: a name too short is said in the page language', async () => {
    renderIn('ar', <CreateOrgDialog trigger={openTrigger} />);
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    const t = ar.dashboard.organization.createOrg;
    const dialog = await screen.findByRole('dialog', { name: t.title });

    fireEvent.change(within(dialog).getByLabelText(t.nameLabel), { target: { value: 'A' } });
    fireEvent.click(within(dialog).getByRole('button', { name: t.title }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(t.nameTooShort);
    expect(mockCreateOrg).not.toHaveBeenCalled();
  });

  it('location: its own translated line when no answer came', async () => {
    jest.mocked(organizationService.createEstablishment).mockRejectedValue(new Error('boom'));
    renderIn('fr', <AddLocationDialog orgId='org-1' trigger={openTrigger} />);
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    const t = fr.dashboard.organization.addLocation;
    fireEvent.click(await screen.findByRole('button', { name: 'pick-business' }));

    fireEvent.click(await screen.findByRole('button', { name: t.submit }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(t.failed);
    expect(alert).not.toHaveTextContent('boom');
    expect(organizationService.addEstablishment).not.toHaveBeenCalled();
  });
});
