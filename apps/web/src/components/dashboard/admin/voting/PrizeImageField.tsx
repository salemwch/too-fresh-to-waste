'use client';

import { useId, useRef, useState, type ChangeEvent } from 'react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { Button, Label } from '@foodwaste/ui';
import { CircleAlert, ImagePlus, LoaderCircle, Trash2 } from 'lucide-react';
import { votingAdminService } from '@/services/voting.service';
import { FailureReference } from '@/components/failure-reference';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { isOptimisablePhoto } from '@/lib/photo';
import { isOurPrizeImage, usePrizeImageSettings } from './usePrizeImageSettings';

/** The types the API takes for a prize picture (`PrizeImageAdminController`). */
const PRIZE_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';
const PRIZE_IMAGE_TYPES: ReadonlySet<string> = new Set(PRIZE_IMAGE_ACCEPT.split(','));
const BYTES_PER_MB = 1024 * 1024;

interface PrizeImageFieldProps {
  /** The stored URL, or '' when the prize has no picture. */
  value: string;
  /** The new URL after an upload, or '' after a remove. */
  onChange: (url: string) => void;
  /** Told when an upload starts and ends, so the form can wait for it. */
  onUploadingChange?: (uploading: boolean) => void;
  disabled?: boolean | undefined;
}

/**
 * A prize's picture: uploaded to our storage (resized there for the app) and
 * kept as the URL the API answers. The API tells the form our storage prefix
 * and the upload limit (`usePrizeImageSettings`): a link outside the prefix is
 * not previewed, and while the prizes can be edited the admin is asked to
 * upload the picture again or remove it (the season keeps it if left as it
 * is); a file over the limit is refused before it is sent. Until the settings
 * arrive (and if every read fails) nothing is flagged and no size is checked,
 * and a picture the image optimiser can load (`isOptimisablePhoto`) is still
 * previewed. The API holds the exact rule (`assertPrizeImageLinks`) and
 * refuses a new link that is not ours.
 */
export function PrizeImageField({
  value,
  onChange,
  onUploadingChange,
  disabled,
}: PrizeImageFieldProps) {
  const t = useTranslations('adminVoting.prizes');
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<FailureCopy | null>(null);
  const failureCopy = useFailureCopy();
  const [previewFailed, setPreviewFailed] = useState<string | null>(null);
  const labelId = useId();
  const messageId = useId();

  const settings = usePrizeImageSettings();
  const hasImage = value.length > 0;
  const ours = settings !== undefined && isOurPrizeImage(value, settings);
  // Until the settings are known (loading, or every read failed) whether a
  // link is ours is unknown: a picture the optimiser can load is still shown.
  const previewable =
    (settings === undefined || ours) && isOptimisablePhoto(value) && previewFailed !== value;
  const notOurs = settings !== undefined && hasImage && !ours;

  function choose() {
    inputRef.current?.click();
  }

  async function handleSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // the same file can be chosen again after an error
    if (!file) return;

    if (!PRIZE_IMAGE_TYPES.has(file.type)) {
      setError({ message: t('imageTypeError'), reference: null });
      return;
    }
    if (settings !== undefined && file.size > settings.maxUploadMb * BYTES_PER_MB) {
      setError({
        message: t('imageSizeError', { maxMb: settings.maxUploadMb }),
        reference: null,
      });
      return;
    }

    setError(null);
    setUploading(true);
    onUploadingChange?.(true);
    try {
      const res = await votingAdminService.uploadPrizeImage(file);
      onChange(res.data.data.url);
    } catch (err) {
      // The stored picture stays as it was.
      setError(failureCopy(err, t('imageUploadError')));
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
    }
  }

  function remove() {
    setError(null);
    onChange('');
  }

  return (
    <div className='col-span-2 space-y-xs'>
      <Label id={labelId} className='text-xs'>
        {t('image')}
      </Label>

      <div className='flex items-center gap-md'>
        {hasImage && (
          <div className='relative size-16 shrink-0 overflow-hidden rounded-md border border-border/60 bg-muted/20'>
            {previewable ? (
              <Image
                src={value}
                alt={t('imageAlt')}
                fill
                sizes='64px'
                className='object-cover'
                onError={() => setPreviewFailed(value)}
              />
            ) : (
              <span className='flex size-full items-center justify-center text-muted-foreground'>
                <CircleAlert className='size-4' aria-hidden='true' />
              </span>
            )}
          </div>
        )}

        {!disabled && (
          <div className='flex flex-wrap items-center gap-sm'>
            <Button
              type='button'
              size='sm'
              variant='outline'
              onClick={choose}
              disabled={uploading}
              aria-describedby={messageId}
              className='text-xs'
            >
              {uploading ? (
                <LoaderCircle className='size-3.5 animate-spin' aria-hidden='true' />
              ) : (
                <ImagePlus className='size-3.5' aria-hidden='true' />
              )}
              {uploading ? t('imageUploading') : hasImage ? t('imageReplace') : t('imageUpload')}
            </Button>
            {hasImage && (
              <Button
                type='button'
                size='sm'
                variant='ghost'
                onClick={remove}
                disabled={uploading}
                className='text-xs text-destructive hover:bg-destructive/5'
              >
                <Trash2 className='size-3.5' aria-hidden='true' />
                {t('imageRemove')}
              </Button>
            )}
          </div>
        )}

        <input
          ref={inputRef}
          type='file'
          accept={PRIZE_IMAGE_ACCEPT}
          aria-labelledby={labelId}
          tabIndex={-1}
          className='sr-only'
          onChange={handleSelect}
          disabled={disabled || uploading}
        />
      </div>

      <p
        id={messageId}
        role={error ? 'alert' : undefined}
        className={
          error
            ? 'flex items-center gap-xs text-xs text-destructive'
            : 'text-xs text-muted-foreground'
        }
      >
        {error ? (
          <>
            <CircleAlert className='size-3.5 shrink-0' aria-hidden='true' />
            <span>{error.message}</span>
          </>
        ) : !disabled && notOurs ? (
          // Locked prizes offer neither upload nor remove, so nothing to ask.
          t('imageNotOurs')
        ) : settings !== undefined ? (
          t('imageHint', { maxMb: settings.maxUploadMb })
        ) : (
          t('imageHintTypes')
        )}
      </p>
      {error && <FailureReference reference={error.reference} />}
    </div>
  );
}
