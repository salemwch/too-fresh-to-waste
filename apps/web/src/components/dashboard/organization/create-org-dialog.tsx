'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Building2, LoaderCircle, CircleCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useCreateOrganization } from '@/hooks/use-organization';
import { useMyEstablishment } from '@/hooks/use-merchant-dashboard';
import { FailureReference } from '@/components/failure-reference';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';

/** A refusal decided here, before anything is sent: no reference. */
const said = (message: string): FailureCopy => ({ message, reference: null });

interface CreateOrgDialogProps {
  trigger: React.ReactNode;
}

export function CreateOrgDialog({ trigger }: CreateOrgDialogProps) {
  const t = useTranslations('dashboard.organization.createOrg');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<FailureCopy | null>(null);
  const [success, setSuccess] = useState(false);
  const failureCopy = useFailureCopy();

  const { data: establishment } = useMyEstablishment();
  const createOrg = useCreateOrganization();

  const establishmentId = establishment?._id;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim() || name.trim().length < 2) {
      setError(said(t('nameTooShort')));
      return;
    }

    if (!establishmentId) {
      setError(said(t('noEstablishment')));
      return;
    }

    try {
      await createOrg.mutateAsync({ name: name.trim(), establishmentId });
      setSuccess(true);
    } catch (err: unknown) {
      setError(failureCopy(err, t('failed')));
    }
  };

  const handleOpenChange = (isOpen: boolean) => {
    setOpen(isOpen);
    if (!isOpen) {
      setName('');
      setError(null);
      setSuccess(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className='sm:max-w-[425px]'>
        {success ? (
          <div className='flex flex-col items-center py-2xl gap-md text-center'>
            <CircleCheck className='size-12 text-success' />
            <h3 className='text-lg font-semibold'>{t('createdTitle')}</h3>
            <p className='text-sm text-muted-foreground max-w-xs'>{t('createdBody')}</p>
            <Button onClick={() => handleOpenChange(false)}>{t('done')}</Button>
          </div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className='flex items-center gap-sm'>
                <Building2 className='size-5' />
                {t('title')}
              </DialogTitle>
            </DialogHeader>

            <form onSubmit={handleSubmit} className='space-y-lg'>
              <div className='space-y-sm'>
                <label htmlFor='orgName' className='text-sm font-medium'>
                  {t('nameLabel')}
                </label>
                {/*
                  No autoFocus: Radix Dialog already moves focus into the
                  content when it opens, so this was redundant, and an
                  unannounced focus jump is disorienting with a screen reader.
                */}
                <input
                  id='orgName'
                  type='text'
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder={t('namePlaceholder')}
                  className='w-full px-md py-sm border border-border rounded-md text-sm bg-background focus:outline-none focus:ring-2 focus:ring-primary/30'
                  required
                  minLength={2}
                  maxLength={100}
                />
                <p className='text-xs text-muted-foreground'>{t('nameHint')}</p>
              </div>

              {establishment && (
                <div className='rounded-md bg-muted/50 p-md text-sm'>
                  <p className='text-muted-foreground'>{t('firstLocation')}</p>
                  <p className='font-medium mt-xs'>{establishment.name}</p>
                </div>
              )}

              {!establishment && (
                <div className='rounded-md bg-destructive/10 p-md text-sm text-destructive'>
                  {t('needsEstablishment')}
                </div>
              )}

              {error && (
                <div
                  role='alert'
                  className='rounded-md bg-destructive/10 p-md text-sm text-destructive break-words overflow-hidden'
                >
                  <p>{error.message}</p>
                  <FailureReference reference={error.reference} />
                </div>
              )}

              <Button
                type='submit'
                className='w-full'
                disabled={createOrg.isPending || !establishmentId}
              >
                {createOrg.isPending && <LoaderCircle className='size-4 me-sm animate-spin' />}
                {t('title')}
              </Button>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
