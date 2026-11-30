import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { useAuthStore } from '@/lib/auth';
import en from '@/messages/en.json';
import { establishmentService } from '@/services/establishment.service';
import type { MyEstablishment } from '@/types/dashboard';

import MerchantEstablishmentPage from '../page';

/**
 * A legal document upload on the merchant establishment page. The upload
 * answers `{ success, document, establishment: { id, name, status } }`, not
 * an establishment: the page stored that answer as its establishment, so the
 * row never showed the new document and the page lost the establishment's id,
 * name and photos until a reload. It now reads the establishment again, the
 * way it loads it, and shows what the server holds.
 */

jest.mock('@/services/establishment.service', () => ({
  establishmentService: {
    getMyEstablishment: jest.fn(),
    uploadDocument: jest.fn(),
  },
}));

const getMine = establishmentService.getMyEstablishment as jest.Mock;
const uploadDocument = establishmentService.uploadDocument as jest.Mock;
const m = en.dashboard.merchantEstablishment;

const SHOP: MyEstablishment = {
  _id: '507f1f77bcf86cd799439011',
  name: 'Boulangerie du Lac',
  status: 'active',
  legalDocuments: {},
};
const PATH = `establishments/${SHOP._id}/documents/licence_1_ab.pdf`;
const SAVED: MyEstablishment = {
  ...SHOP,
  legalDocuments: {
    businessLicenseUrl: PATH,
    businessLicenseMetadata: {
      fileName: PATH,
      fileSize: 12,
      mimeType: 'application/pdf',
      uploadedAt: '2026-11-24T09:00:00.000Z',
      verified: false,
    },
  },
};
/** What `POST /establishments/:id/documents` answers. */
const UPLOAD_ANSWER = {
  success: true,
  message: 'business license uploaded successfully',
  document: { type: 'business_license', path: PATH, fileSize: 12, verified: false },
  establishment: { id: SHOP._id, name: SHOP.name, status: 'active' },
};

const envelope = (data: unknown) => ({ data: { status: 200, message: 'ok', data } });

function renderPage() {
  return render(
    <NextIntlClientProvider
      locale='en'
      messages={en}
      onError={(e: IntlError) => {
        throw e;
      }}
    >
      <MerchantEstablishmentPage />
    </NextIntlClientProvider>,
  );
}

/** The business licence row: its label's row, holding its own file input. */
function licenceRow(): HTMLElement {
  const row = screen.getByText(m.docBusinessLicense).closest('.flex.items-center');
  if (!(row instanceof HTMLElement)) {
    throw new Error('business licence row not found');
  }
  return row;
}

async function openDocuments(): Promise<void> {
  await screen.findByDisplayValue(SHOP.name);
  fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
}

async function chooseLicence(): Promise<void> {
  const input = within(licenceRow()).getByLabelText(m.uploadDoc);
  const file = new File(['%PDF-1.4'], 'licence.pdf', { type: 'application/pdf' });
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
}

describe('merchant establishment page: legal document upload', () => {
  beforeEach(() => {
    useAuthStore.setState({ activeEstablishmentId: null });
    getMine.mockReset();
    uploadDocument.mockReset();
  });

  it('shows the uploaded document as the server holds it, and keeps the establishment', async () => {
    getMine
      .mockResolvedValueOnce(envelope([SHOP]))
      .mockResolvedValueOnce(envelope([{ ...SHOP, _id: 'another' }, SAVED]));
    uploadDocument.mockResolvedValue({ data: { status: 201, message: 'ok', data: UPLOAD_ANSWER } });
    renderPage();
    await openDocuments();
    expect(within(licenceRow()).getByText(m.awaitingUpload)).toBeInTheDocument();

    await chooseLicence();

    expect(await screen.findByText(m.docUploadSuccess)).toBeInTheDocument();
    await waitFor(() =>
      expect(within(licenceRow()).getByRole('button', { name: m.replaceDoc })).toBeInTheDocument(),
    );
    expect(uploadDocument).toHaveBeenCalledWith(SHOP._id, 'business_license', expect.any(File));
    // Read again the way the page loads it, and the same establishment kept.
    expect(getMine).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('heading', { level: 1, name: SHOP.name })).toBeInTheDocument();

    // The next upload still names the establishment.
    getMine.mockResolvedValueOnce(envelope([SAVED]));
    await chooseReplace();
    expect(uploadDocument).toHaveBeenLastCalledWith(SHOP._id, 'business_license', expect.any(File));
  });

  it('a failed upload says so and reads nothing again', async () => {
    getMine.mockResolvedValueOnce(envelope([SHOP]));
    uploadDocument.mockRejectedValue(new Error('500'));
    renderPage();
    await openDocuments();

    await chooseLicence();

    expect(await screen.findByText(m.docUploadError)).toBeInTheDocument();
    expect(getMine).toHaveBeenCalledTimes(1);
    expect(within(licenceRow()).getByText(m.awaitingUpload)).toBeInTheDocument();
  });

  it('an upload that saved but could not be read again still says it saved, and keeps the page', async () => {
    getMine.mockResolvedValueOnce(envelope([SHOP])).mockRejectedValueOnce(new Error('503'));
    uploadDocument.mockResolvedValue({ data: { status: 201, message: 'ok', data: UPLOAD_ANSWER } });
    renderPage();
    await openDocuments();

    await chooseLicence();

    expect(await screen.findByText(m.docUploadSuccess)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: SHOP.name })).toBeInTheDocument();
    expect(screen.queryByText(m.docUploadError)).not.toBeInTheDocument();
  });
});

async function chooseReplace(): Promise<void> {
  const input = within(licenceRow()).getByLabelText(m.replaceDoc);
  const file = new File(['%PDF-1.4'], 'licence-2.pdf', { type: 'application/pdf' });
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
}
