import { PrizeCategory } from '@foodwaste/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';

import en from '@/messages/en.json';

import { DEFAULT_PRIZES, PrizeBuilder, type PrizeFormItem } from '../PrizeBuilder';

/**
 * A prize's category as the form writes it.
 *
 * The API takes only the `PrizeCategory` values (`@IsEnum`), and the Select
 * hands back a plain string, so the builder writes a category only when it is
 * one of them. The real Select offers nothing else; the stand-in below can, so
 * the guard is exercised here rather than assumed.
 */

jest.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange }: { value: string; onValueChange: (v: string) => void }) => (
    <input aria-label='category' value={value} onChange={e => onValueChange(e.target.value)} />
  ),
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: () => null,
  SelectTrigger: () => null,
  SelectValue: () => null,
}));

function renderBuilder(prizes: PrizeFormItem[] = DEFAULT_PRIZES) {
  const onChange = jest.fn<void, [PrizeFormItem[]]>();
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <PrizeBuilder prizes={prizes} onChange={onChange} />
    </NextIntlClientProvider>,
  );
  return { onChange, selects: screen.getAllByLabelText('category') };
}

describe('PrizeBuilder category', () => {
  it('writes the chosen category to that prize only', () => {
    const { onChange, selects } = renderBuilder();

    fireEvent.change(selects[1]!, { target: { value: PrizeCategory.CUSTOM } });

    expect(onChange).toHaveBeenCalledTimes(1);
    const written = onChange.mock.calls[0]![0];
    expect(written[1]).toEqual({ ...DEFAULT_PRIZES[1], category: PrizeCategory.CUSTOM });
    expect(written.filter((_, i) => i !== 1)).toEqual(DEFAULT_PRIZES.filter((_, i) => i !== 1));
  });

  it('writes nothing for a value that is not a prize category', () => {
    const { onChange, selects } = renderBuilder();

    fireEvent.change(selects[0]!, { target: { value: 'phone' } });

    expect(onChange).not.toHaveBeenCalled();
  });
});
