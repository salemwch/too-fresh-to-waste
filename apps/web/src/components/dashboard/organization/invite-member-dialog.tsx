'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Mail, MapPin, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { FailureReference } from '@/components/failure-reference';
import { useInviteMember } from '@/hooks/use-organization';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import type { MyEstablishment } from '@/types/dashboard';

interface InviteMemberDialogProps {
  orgId: string;
  establishments: MyEstablishment[];
  trigger: React.ReactNode;
}

export function InviteMemberDialog({ orgId, establishments, trigger }: InviteMemberDialogProps) {
  const t = useTranslations('dashboard.organization.invite');
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [establishmentId, setEstablishmentId] = useState('');
  const [error, setError] = useState<FailureCopy | null>(null);
  const invite = useInviteMember(orgId);
  const failureCopy = useFailureCopy();

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !establishmentId) return;

    setError(null);
    try {
      await invite.mutateAsync({ email, assignedEstablishmentId: establishmentId });
    } catch (err) {
      // The dialog stays open with what was typed, and says why.
      setError(failureCopy(err, t('failed')));
      return;
    }
    setEmail('');
    setEstablishmentId('');
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className='sm:max-w-[425px]'>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className='space-y-lg'>
          <div className='space-y-sm'>
            <label htmlFor='inviteEmail' className='text-sm font-medium'>
              {t('emailLabel')}
            </label>
            <div className='relative'>
              <Mail className='absolute start-md top-1/2 -translate-y-1/2 size-4 text-muted-foreground' />
              <input
                id='inviteEmail'
                type='email'
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder='receptionist@hotel.tn'
                className='w-full ps-6xl pe-md py-sm border rounded-md text-sm'
                required
              />
            </div>
          </div>

          <div className='space-y-sm'>
            <label htmlFor='assignLocation' className='text-sm font-medium'>
              {t('locationLabel')}
            </label>
            <Select value={establishmentId} onValueChange={setEstablishmentId}>
              <SelectTrigger id='assignLocation'>
                <SelectValue placeholder={t('selectLocation')} />
              </SelectTrigger>
              <SelectContent>
                {establishments.map(est => (
                  <SelectItem key={est._id} value={est._id}>
                    <div className='flex items-center gap-sm'>
                      <MapPin className='size-3' />
                      {est.address?.city ? `${est.name} - ${est.address.city}` : est.name}
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {error && (
            <div
              role='alert'
              className='rounded-md bg-destructive/10 p-md text-sm text-destructive break-words overflow-hidden'
            >
              <p>{error.message}</p>
              <FailureReference reference={error.reference} />
            </div>
          )}

          <Button type='submit' className='w-full' disabled={invite.isPending}>
            {invite.isPending && <LoaderCircle className='size-4 me-sm animate-spin' />}
            {t('submit')}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
