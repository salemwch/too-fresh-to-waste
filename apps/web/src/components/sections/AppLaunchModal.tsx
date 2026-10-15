'use client';

import { Smartphone } from 'lucide-react';
import { HandNote } from '@/components/handdrawn';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useAppLaunchModal } from '@/lib/app-launch-modal.store';
import { useTranslations } from 'next-intl';

export function AppLaunchModal() {
  const { isOpen, close } = useAppLaunchModal();
  const t = useTranslations('appLaunchModal');

  return (
    <Dialog open={isOpen} onOpenChange={v => !v && close()}>
      <DialogContent className='sm:max-w-[380px] p-0 gap-0 overflow-hidden rounded-3xl border-0 shadow-2xl [&>button]:top-lg [&>button]:right-lg [&>button]:text-white/75 [&>button]:hover:text-white [&>button]:opacity-100'>
        <DialogTitle className='sr-only'>{t('title')}</DialogTitle>

        <div
          className='relative px-2xl pt-4xl pb-2xl text-center'
          style={{ background: 'hsl(174,72%,17%)' }}
        >
          {/*
            The note hangs off the phone, outside the flow, curling back to it,
            and draws itself in when the popup opens (`load` runs on mount).
            Decoration only: the heading below says the same (§19-E37).
          */}
          <span className='relative mb-lg inline-flex'>
            <span className='inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-white/15 bg-white/10'>
              <Smartphone className='h-7 w-7 text-white' />
            </span>
            <HandNote
              label={t('note')}
              tone='gold'
              arrow='back'
              play='load'
              delay={250}
              className='absolute start-full top-1/2 ms-xs -translate-y-1/2'
            />
          </span>

          <h2
            className='mb-sm text-xl font-bold text-white'
            style={{ fontFamily: 'var(--font-serif)' }}
          >
            {t('heading')}
          </h2>
          <p className='text-sm text-white/75'>{t('description')}</p>
        </div>

        <div className='bg-white px-2xl py-xl'>
          <p className='text-center text-xs text-muted-foreground'>{t('platforms')}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
