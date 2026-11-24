'use client';

import { useId, useRef, useState, type ChangeEvent } from 'react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { Button, Label } from '@foodwaste/ui';
import { CircleAlert, ImagePlus, LoaderCircle, Trash2 } from 'lucide-react';
import { votingAdminService } from '@/services/voting.service';
import { serverMessage } from '@/lib/server-message';
import { isOptimisablePhoto } from '@/lib/photo';

/** The types the API takes for a prize picture (`PrizeImageAdminController`). */
const PRIZE_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';
const PRIZE_IMAGE_TYPES: ReadonlySet<string> = new Set(PRIZE_IMAGE_ACCEPT.split(','));
/**
 * The API's limit, `SUPABASE_MAX_FILE_SIZE_MB` (10 by default). Checked here
 * too so a large photo is refused before it is sent; the server checks again.
 */
export const PRIZE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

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
 * kept as the URL the API answers. The web does not know our exact project and
 * bucket (it has no Supabase settings), so it only flags a link outside the
 * image patterns it optimises (`isOptimisablePhoto`): such a link is not
 * previewed, and while the prizes can be edited the admin is asked to upload
 * the picture again or remove it. The API holds the exact rule
 * (`IsOwnPublicStorageUrl`) and refuses any other link on save.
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
  const [error, setError] = useState('');
  const [previewFailed, setPreviewFailed] = useState<string | null>(null);
  const labelId = useId();
  const messageId = useId();

  const hasImage = value.length > 0;
  const previewable = isOptimisablePhoto(value) && previewFailed !== value;

  function choose() {
    inputRef.current?.click();
  }

  async function handleSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // the same file can be chosen again after an error
    if (!file) return;

    if (!PRIZE_IMAGE_TYPES.has(file.type)) {
      setError(t('imageTypeError'));
      return;
    }
    if (file.size > PRIZE_IMAGE_MAX_BYTES) {
      setError(t('imageSizeError'));
      return;
    }

    setError('');
    setUploading(true);
    onUploadingChange?.(true);
    try {
      const res = await votingAdminService.uploadPrizeImage(file);
      onChange(res.data.data.url);
    } catch (err) {
      // The stored picture stays as it was.
      setError(serverMessage(err) ?? t('imageUploadError'));
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
    }
  }

  function remove() {
    setError('');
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
            <span>{error}</span>
          </>
        ) : !disabled && hasImage && !isOptimisablePhoto(value) ? (
          // Locked prizes offer neither upload nor remove, so nothing to ask.
          t('imageNotOurs')
        ) : (
          t('imageHint')
        )}
      </p>
    </div>
  );
}
