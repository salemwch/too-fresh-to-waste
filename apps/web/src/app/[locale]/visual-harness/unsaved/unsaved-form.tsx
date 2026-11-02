'use client';

import { useState } from 'react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { UnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import { Link } from '@/i18n/routing';

/** Dirty while the field has text; nothing is ever saved. */
export function UnsavedHarnessForm() {
  const [value, setValue] = useState('');

  return (
    <div className='space-y-md'>
      <div className='space-y-sm'>
        <Label htmlFor='vh-unsaved'>Draft</Label>
        <Input id='vh-unsaved' value={value} onChange={event => setValue(event.target.value)} />
      </div>
      <Link href='/visual-harness' data-visual-unsaved-link>
        Visual harness
      </Link>
      <UnsavedChangesGuard when={value !== ''} what='the draft' />
    </div>
  );
}
