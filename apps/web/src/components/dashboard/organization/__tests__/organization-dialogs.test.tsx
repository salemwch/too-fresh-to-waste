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
let mockUser: { email: string; phoneNumber?: string } | null = null;
jest.mock('@/lib/auth', () => ({
  useAuthStore: (select: (s: { user: typeof mockUser }) => unknown) => select({ user: mockUser }),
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
          ...mockListing,
        })
      }
    >
      pick-business
    </button>
  ),
}));

/** What the Google listing adds to the bakery, per test. */
let mockListing: Record<string, unknown> = {};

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
  mockUser = null;
  mockListing = {};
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
    fillLocation('fr');

    fireEvent.click(await screen.findByRole('button', { name: t.submit }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(t.failed);
    expect(alert).not.toHaveTextContent('boom');
    expect(organizationService.addEstablishment).not.toHaveBeenCalled();
  });
});

/** Fills every field the listing left empty, as a merchant would. */
function fillLocation(locale: Locale) {
  const t = MESSAGES[locale].dashboard.organization.addLocation;
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type(t.descriptionLabel, 'Pain et viennoiseries du jour, prêts à 19 h.');
  type(t.cityLabel, 'Tunis');
  type(t.postalCodeLabel, '1053');
  type(MESSAGES[locale].merchantSignup.phoneLabel, '71123456');
  type(t.emailLabel, 'lac@boulangerie.tn');
}

async function openAddLocation(locale: Locale) {
  renderIn(locale, <AddLocationDialog orgId='org-1' trigger={openTrigger} />);
  fireEvent.click(screen.getByRole('button', { name: 'open' }));
  fireEvent.click(await screen.findByRole('button', { name: 'pick-business' }));
  return MESSAGES[locale].dashboard.organization.addLocation;
}

function createWillSucceed() {
  jest
    .mocked(organizationService.createEstablishment)
    .mockResolvedValue({ data: { data: { id: 'est-2' } } } as never);
  jest.mocked(organizationService.addEstablishment).mockResolvedValue({} as never);
}

describe('adding a location sends only what the merchant and the listing gave', () => {
  it('sends the fields as entered, with the number in international form', async () => {
    createWillSucceed();
    const t = await openAddLocation('fr');
    fillLocation('fr');

    fireEvent.click(screen.getByRole('button', { name: t.submit }));

    await waitFor(() => expect(organizationService.addEstablishment).toHaveBeenCalled());
    expect(organizationService.createEstablishment).toHaveBeenCalledWith({
      name: 'Boulangerie Lac',
      description: 'Pain et viennoiseries du jour, prêts à 19 h.',
      type: 'bakery',
      address: {
        street: 'Les Berges du Lac, Tunis',
        city: 'Tunis',
        postalCode: '1053',
        // The search returns Tunisian places only.
        country: 'Tunisia',
        coordinates: { type: 'Point', coordinates: [10.23, 36.83] },
      },
      phoneNumber: '+21671123456',
      email: 'lac@boulangerie.tn',
    });
    expect(organizationService.addEstablishment).toHaveBeenCalledWith('org-1', 'est-2');
  });

  it('prefills the address from the listing and the email from the account', async () => {
    mockUser = { email: 'owner@lac.tn', phoneNumber: '+21698000000' };
    mockListing = {
      googlePlaceId: '',
      addressComponents: {
        street: 'Rue du Lac Biwa',
        city: 'La Marsa',
        postalCode: '2078',
        country: 'Tunisie',
      },
    };
    const t = await openAddLocation('en');

    expect(screen.getByLabelText(t.streetLabel)).toHaveValue('Rue du Lac Biwa');
    expect(screen.getByLabelText(t.cityLabel)).toHaveValue('La Marsa');
    expect(screen.getByLabelText(t.postalCodeLabel)).toHaveValue('2078');
    expect(screen.getByLabelText(t.emailLabel)).toHaveValue('owner@lac.tn');
    // The account's own number is not the location's: the phone is asked for.
    expect(screen.getByLabelText(en.merchantSignup.phoneLabel)).toHaveValue('');
    expect(screen.getByLabelText(t.descriptionLabel)).toHaveValue('');
  });

  it('sends the address the listing gave, its country included', async () => {
    createWillSucceed();
    mockListing = {
      addressComponents: {
        street: 'Rue du Lac Biwa',
        city: 'La Marsa',
        postalCode: '2078',
        country: 'Tunisie',
      },
    };
    const t = await openAddLocation('fr');
    fillLocation('fr');
    fireEvent.change(screen.getByLabelText(t.cityLabel), { target: { value: 'La Marsa' } });
    fireEvent.change(screen.getByLabelText(t.postalCodeLabel), { target: { value: '2078' } });

    fireEvent.click(screen.getByRole('button', { name: t.submit }));

    await waitFor(() => expect(organizationService.createEstablishment).toHaveBeenCalled());
    expect(jest.mocked(organizationService.createEstablishment).mock.calls[0]?.[0].address).toEqual(
      {
        street: 'Rue du Lac Biwa',
        city: 'La Marsa',
        postalCode: '2078',
        country: 'Tunisie',
        coordinates: { type: 'Point', coordinates: [10.23, 36.83] },
      },
    );
  });

  it.each(['fr', 'ar'] as const)(
    'with nothing filled in, says what is missing (%s) and sends nothing',
    async locale => {
      const t = await openAddLocation(locale);

      fireEvent.click(screen.getByRole('button', { name: t.submit }));

      for (const line of [
        t.errors.description,
        t.errors.city,
        t.errors.postalCode,
        t.errors.phone,
        t.errors.email,
      ]) {
        expect(await screen.findByText(line)).toBeInTheDocument();
      }
      expect(screen.getByLabelText(t.cityLabel)).toHaveAttribute('aria-invalid', 'true');
      expect(organizationService.createEstablishment).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a three-digit postal code', 'postalCodeLabel', '105', 'postalCode'],
    ['a nine-character description', 'descriptionLabel', 'Du pain !', 'description'],
    ['an email with no domain', 'emailLabel', 'lac@', 'email'],
    ['a one-letter city', 'cityLabel', 'T', 'city'],
  ] as const)('refuses %s before sending', async (_case, label, value, error) => {
    const t = await openAddLocation('fr');
    fillLocation('fr');
    fireEvent.change(screen.getByLabelText(t[label]), { target: { value } });

    fireEvent.click(screen.getByRole('button', { name: t.submit }));

    expect(await screen.findByText(t.errors[error])).toBeInTheDocument();
    expect(organizationService.createEstablishment).not.toHaveBeenCalled();
  });

  it('never sends a stand-in value', async () => {
    createWillSucceed();
    const t = await openAddLocation('en');
    fillLocation('en');

    fireEvent.click(screen.getByRole('button', { name: t.submit }));

    await waitFor(() => expect(organizationService.createEstablishment).toHaveBeenCalled());
    const sent = JSON.stringify(jest.mocked(organizationService.createEstablishment).mock.calls);
    for (const placeholder of ['pending@example.com', '+21620000000', 'pending profile']) {
      expect(sent).not.toContain(placeholder);
    }
  });
});
