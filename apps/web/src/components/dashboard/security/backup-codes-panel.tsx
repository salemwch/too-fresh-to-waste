'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Copy, Download, KeyRound } from 'lucide-react';
import { Button } from '@foodwaste/ui';

import { saveFile } from '@/lib/save-file';
import type { OtherSessionsOutcome } from '@/types/settings';

import { OtherDevicesSignedOut, SignedOutEverywhere } from './other-devices-signed-out';

const FILE_NAME = 'too-fresh-to-waste-backup-codes.txt';

/**
 * The backup codes, shown once: after "I saved them" they are gone from the
 * page, and the API keeps only their hashes. They are copied or downloaded
 * from component state; nothing logs or stores them. `otherSessions` (two-step
 * was just turned on; null for new codes) says what happened to the other
 * sessions: the other devices signed out, or every device, this one too.
 */
export function BackupCodesPanel({
  codes,
  otherSessions,
  onDone,
}: {
  codes: string[];
  otherSessions: OtherSessionsOutcome | null;
  onDone: () => void;
}) {
  const t = useTranslations('dashboard.twoStep');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  function download() {
    const text = `${t('codes.fileHeading')}\n\n${codes.join('\n')}\n`;
    saveFile(new Blob([text], { type: 'text/plain;charset=utf-8' }), FILE_NAME);
  }

  return (
    <div className='space-y-md'>
      <div className='flex items-start gap-sm'>
        <KeyRound className='mt-xxs size-4 shrink-0 text-primary' aria-hidden='true' />
        <div className='space-y-xs'>
          <h3 className='text-sm font-semibold text-foreground'>{t('codes.title')}</h3>
          <p className='text-sm text-muted-foreground'>{t('codes.description')}</p>
        </div>
      </div>
      {otherSessions === 'ended' && <OtherDevicesSignedOut />}
      {otherSessions === 'all-ended' && <SignedOutEverywhere />}

      <ol
        dir='ltr'
        aria-label={t('codes.title')}
        className='grid grid-cols-2 gap-sm rounded-lg border border-border bg-muted p-md font-mono text-sm text-foreground'
      >
        {codes.map(code => (
          <li key={code} className='text-center tracking-wider'>
            {code}
          </li>
        ))}
      </ol>

      <div className='flex flex-wrap gap-sm'>
        <Button type='button' variant='outline' className='h-11 text-sm' onClick={copyAll}>
          <Copy className='me-sm size-4' aria-hidden='true' />
          {t('codes.copyAll')}
        </Button>
        <Button type='button' variant='outline' className='h-11 text-sm' onClick={download}>
          <Download className='me-sm size-4' aria-hidden='true' />
          {t('codes.download')}
        </Button>
      </div>
      <p aria-live='polite' className='text-sm text-muted-foreground empty:hidden'>
        {copyState === 'copied'
          ? t('codes.copied')
          : copyState === 'failed'
            ? t('codes.copyFailed')
            : ''}
      </p>

      <Button type='button' className='h-11 text-sm' onClick={onDone}>
        {t('codes.saved')}
      </Button>
    </div>
  );
}
