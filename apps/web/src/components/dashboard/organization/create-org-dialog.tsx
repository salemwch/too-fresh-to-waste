'use client';

import { useState } from 'react';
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

/** Untranslated before this change; the server's own words replace it whenever one came. */
const CREATE_ORG_FALLBACK = 'Failed to create organization. Please try again.';

/** A refusal decided here, before anything is sent: no reference. */
const said = (message: string): FailureCopy => ({ message, reference: null });

interface CreateOrgDialogProps {
  trigger: React.ReactNode;
}

export function CreateOrgDialog({ trigger }: CreateOrgDialogProps) {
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
      setError(said('Organization name must be at least 2 characters'));
      return;
    }

    if (!establishmentId) {
      setError(said('No establishment found. Complete your establishment profile first.'));
      return;
    }

    try {
      await createOrg.mutateAsync({ name: name.trim(), establishmentId });
      setSuccess(true);
    } catch (err: unknown) {
      setError(failureCopy(err, CREATE_ORG_FALLBACK));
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
            <h3 className='text-lg font-semibold'>Organization Created</h3>
            <p className='text-sm text-muted-foreground max-w-xs'>
              Your organization is pending admin approval. Once approved, you can add more locations
              and invite location managers.
            </p>
            <Button onClick={() => handleOpenChange(false)}>Done</Button>
          </div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className='flex items-center gap-sm'>
                <Building2 className='size-5' />
                Create Organization
              </DialogTitle>
            </DialogHeader>

            <form onSubmit={handleSubmit} className='space-y-lg'>
              <div className='space-y-sm'>
                <label htmlFor='orgName' className='text-sm font-medium'>
                  Organization Name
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
                  placeholder='e.g. Movenpick Tunisia'
                  className='w-full px-md py-sm border border-border rounded-md text-sm bg-background focus:outline-none focus:ring-2 focus:ring-primary/30'
                  required
                  minLength={2}
                  maxLength={100}
                />
                <p className='text-xs text-muted-foreground'>
                  The brand or company name that groups your locations.
                </p>
              </div>

              {establishment && (
                <div className='rounded-md bg-muted/50 p-md text-sm'>
                  <p className='text-muted-foreground'>
                    Your current establishment will be the first location:
                  </p>
                  <p className='font-medium mt-xs'>{establishment.name}</p>
                </div>
              )}

              {!establishment && (
                <div className='rounded-md bg-destructive/10 p-md text-sm text-destructive'>
                  You need at least one establishment before creating an organization. Complete your
                  establishment profile first.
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
                Create Organization
              </Button>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
