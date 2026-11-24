import { PrizeCategory } from '@foodwaste/shared';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ComponentProps } from 'react';

import en from '@/messages/en.json';
import { votingAdminService } from '@/services/voting.service';

import { CycleFormDialog, type CycleFormSubmission } from '../CycleFormDialog';
import { PrizeBuilder, type PrizeFormItem } from '../PrizeBuilder';
import { PRIZE_IMAGE_MAX_BYTES } from '../PrizeImageField';

/**
 * A prize's picture in the season form: uploaded to our storage through
 * `POST /voting/admin/prize-images`, kept as the URL the API answers. The
 * service is the seam: what it is sent, and what the form writes back.
 */

jest.mock('@/services/voting.service', () => ({
  votingAdminService: { uploadPrizeImage: jest.fn() },
}));

jest.mock('next/image', () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

const upload = votingAdminService.uploadPrizeImage as jest.MockedFunction<
  typeof votingAdminService.uploadPrizeImage
>;

const t = en.adminVoting.prizes;
const OWN = 'https://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/phone_1_ab.webp';
const NEW = 'https://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/tv_2_cd.webp';
const LEGACY = 'https://res.cloudinary.com/demo/image/upload/phone.jpg';

const prize = (over: Partial<PrizeFormItem> = {}): PrizeFormItem => ({
  name: 'Phone',
  description: 'A phone',
  imageUrl: '',
  category: PrizeCategory.PHONE,
  value: '1000 DT',
  ...over,
});

function renderBuilder(
  prizes: PrizeFormItem[] = [prize(), prize({ name: 'TV' })],
  props: Partial<ComponentProps<typeof PrizeBuilder>> = {},
) {
  const onChange = jest.fn<void, [PrizeFormItem[]]>();
  const onUploadingChange = jest.fn<void, [boolean]>();
  const view = render(
    <NextIntlClientProvider locale='en' messages={en}>
      <PrizeBuilder
        prizes={prizes}
        onChange={onChange}
        onUploadingChange={onUploadingChange}
        {...props}
      />
    </NextIntlClientProvider>,
  );
  const rerender = (next: PrizeFormItem[]) =>
    view.rerender(
      <NextIntlClientProvider locale='en' messages={en}>
        <PrizeBuilder
          prizes={next}
          onChange={onChange}
          onUploadingChange={onUploadingChange}
          {...props}
        />
      </NextIntlClientProvider>,
    );
  return { onChange, onUploadingChange, rerender };
}

const fileInputs = (): HTMLInputElement[] =>
  Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));

function pick(index: number, file: File) {
  fireEvent.change(fileInputs()[index]!, { target: { files: [file] } });
}

const png = (bytes = 10) => new File([new Uint8Array(bytes)], 'tv.png', { type: 'image/png' });

/** An upload the test settles itself. */
function pendingUpload() {
  let resolve!: (url: string) => void;
  let reject!: (error: unknown) => void;
  upload.mockReturnValueOnce(
    new Promise((res, rej) => {
      resolve = url => res({ data: { data: { url } } } as never);
      reject = rej;
    }),
  );
  return { resolve, reject };
}

beforeEach(() => {
  upload.mockReset();
});

describe('Prize picture upload', () => {
  it('offers an upload for a prize with no picture, and no remove', () => {
    renderBuilder();

    expect(screen.getAllByRole('button', { name: t.imageUpload })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: t.imageRemove })).toBeNull();
    expect(screen.getAllByText(t.imageHint)).toHaveLength(2);
    expect(fileInputs()[0]!.accept).toBe('image/jpeg,image/png,image/webp,image/gif');
  });

  it('sends the chosen file and writes the URL it answers into that prize only', async () => {
    upload.mockResolvedValueOnce({ data: { data: { url: NEW } } } as never);
    const prizes = [prize(), prize({ name: 'TV' })];
    const { onChange } = renderBuilder(prizes);
    const file = png();

    pick(1, file);

    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(upload).toHaveBeenCalledWith(file);
    expect(onChange.mock.calls[0]![0]).toEqual([prizes[0], { ...prizes[1], imageUrl: NEW }]);
  });

  it('keeps what the admin typed while the picture was uploading', async () => {
    const pending = pendingUpload();
    const { onChange, rerender } = renderBuilder([prize()]);

    pick(0, png());
    rerender([prize({ name: 'Phone 16' })]);
    await act(async () => {
      pending.resolve(NEW);
    });

    expect(onChange).toHaveBeenLastCalledWith([prize({ name: 'Phone 16', imageUrl: NEW })]);
  });

  it('keeps both pictures when two uploads end before the form shows the first', async () => {
    const first = pendingUpload();
    const second = pendingUpload();
    // The parent has not re-rendered between the two answers.
    const { onChange } = renderBuilder([prize(), prize({ name: 'TV' })]);

    pick(0, png());
    pick(1, png());
    await act(async () => {
      first.resolve(OWN);
      second.resolve(NEW);
    });

    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith([
      prize({ imageUrl: OWN }),
      prize({ name: 'TV', imageUrl: NEW }),
    ]);
  });

  it('keeps a picture that arrived before the form re-rendered when the admin then types', async () => {
    const pending = pendingUpload();
    const { onChange } = renderBuilder([prize()]);

    pick(0, png());
    await act(async () => {
      pending.resolve(NEW);
    });
    fireEvent.change(screen.getByDisplayValue('1000 DT'), { target: { value: '1200 DT' } });

    expect(onChange).toHaveBeenLastCalledWith([prize({ imageUrl: NEW, value: '1200 DT' })]);
  });

  it('shows the upload in progress and tells the form, until it ends', async () => {
    const pending = pendingUpload();
    const { onUploadingChange } = renderBuilder([prize(), prize(), prize()]);

    pick(0, png());

    const busy = await screen.findByRole('button', { name: t.imageUploading });
    expect(busy).toBeDisabled();
    expect(onUploadingChange).toHaveBeenLastCalledWith(true);
    // A prize cannot be removed while a picture uploads: the ones after it would move.
    for (const remove of screen.getAllByRole('button', { name: /Remove prize/ })) {
      expect(remove).toBeDisabled();
    }

    await act(async () => {
      pending.resolve(NEW);
    });

    expect(onUploadingChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole('button', { name: t.imageUploading })).toBeNull();
  });

  it('shows the server message when the upload is refused, and keeps the picture', async () => {
    const pending = pendingUpload();
    const { onChange, onUploadingChange } = renderBuilder([prize({ imageUrl: OWN })]);

    pick(0, png());
    await act(async () => {
      pending.reject({ response: { data: { message: 'This type of file is not allowed.' } } });
    });

    expect(screen.getByRole('alert')).toHaveTextContent('This type of file is not allowed.');
    expect(onChange).not.toHaveBeenCalled();
    expect(onUploadingChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('img', { name: t.imageAlt })).toHaveAttribute('src', OWN);
  });

  it('shows its own message when the upload fails with no answer', async () => {
    upload.mockRejectedValueOnce(new Error('Network Error'));
    renderBuilder([prize()]);

    pick(0, png());

    expect(await screen.findByRole('alert')).toHaveTextContent(t.imageUploadError);
  });

  it.each<[string, File, string]>([
    [
      'a file that is not a picture',
      new File(['%PDF'], 'a.pdf', { type: 'application/pdf' }),
      t.imageTypeError,
    ],
    ['a picture over the size limit', png(PRIZE_IMAGE_MAX_BYTES + 1), t.imageSizeError],
  ])('refuses %s without sending it', (_label, file, message) => {
    const { onChange } = renderBuilder([prize()]);

    pick(0, file);

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(upload).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('sends a picture exactly at the size limit', async () => {
    upload.mockResolvedValueOnce({ data: { data: { url: NEW } } } as never);
    renderBuilder([prize()]);

    pick(0, png(PRIZE_IMAGE_MAX_BYTES));

    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  });

  it('previews a stored picture with replace and remove; remove clears it', () => {
    const { onChange } = renderBuilder([prize({ imageUrl: OWN }), prize()]);

    expect(screen.getByRole('img', { name: t.imageAlt })).toHaveAttribute('src', OWN);
    expect(screen.getByRole('button', { name: t.imageReplace })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t.imageRemove }));

    expect(onChange).toHaveBeenCalledWith([prize({ imageUrl: '' }), prize()]);
  });

  it('names a link to another site instead of previewing it', () => {
    renderBuilder([prize({ imageUrl: LEGACY })]);

    expect(screen.queryByRole('img', { name: t.imageAlt })).toBeNull();
    expect(screen.getByText(t.imageNotOurs)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.imageRemove })).toBeInTheDocument();
  });

  it('does not ask to upload again or remove a link to another site when prizes are locked', () => {
    renderBuilder([prize({ imageUrl: LEGACY })], { disabled: true });

    expect(screen.queryByText(t.imageNotOurs)).toBeNull();
    expect(screen.getByText(t.imageHint)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.imageRemove })).toBeNull();
  });

  it('shows the picture but no controls when prizes are locked', () => {
    renderBuilder([prize({ imageUrl: OWN })], { disabled: true });

    expect(screen.getByRole('img', { name: t.imageAlt })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.imageReplace })).toBeNull();
    expect(screen.queryByRole('button', { name: t.imageRemove })).toBeNull();
    expect(fileInputs()[0]).toBeDisabled();
  });
});

describe('Season form while a prize picture uploads', () => {
  function renderDialog() {
    const onSubmit = jest.fn<void, [CycleFormSubmission]>();
    render(
      <NextIntlClientProvider locale='en' messages={en}>
        <CycleFormDialog
          open
          onOpenChange={jest.fn()}
          editingCycle={null}
          onSubmit={onSubmit}
          isSubmitting={false}
        />
      </NextIntlClientProvider>,
    );
    const form = en.adminVoting.form;
    fireEvent.change(screen.getByPlaceholderText(form.namePlaceholder), {
      target: { value: 'Big Prize' },
    });
    const halfYear = screen.getByRole('combobox', { name: `${form.halfYear} *` });
    const firstChoice = halfYear.querySelectorAll('option')[1] as HTMLOptionElement;
    fireEvent.change(halfYear, { target: { value: firstChoice.value } });
    const create = screen.getByRole('button', { name: form.create });
    const submit = () => fireEvent.submit(create.closest('form') as HTMLFormElement);
    return { onSubmit, create, submit };
  }

  it('cannot be saved until the upload ends, then saves the prize with its picture', async () => {
    const pending = pendingUpload();
    const { onSubmit, create, submit } = renderDialog();

    pick(0, png());
    await screen.findByRole('button', { name: t.imageUploading });

    expect(create).toBeDisabled();
    submit();
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve(NEW);
    });

    expect(create).toBeEnabled();
    submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submission = onSubmit.mock.calls[0]![0];
    expect(submission.mode).toBe('create');
    expect(submission.payload.prizes?.[0]).toEqual(expect.objectContaining({ imageUrl: NEW }));
    expect(submission.payload.prizes?.[1]).not.toHaveProperty('imageUrl');
  });
});
