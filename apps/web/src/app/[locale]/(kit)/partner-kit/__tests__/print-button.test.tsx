import { render, screen } from '@testing-library/react';

import { PrintButton } from '../PrintButton';

/**
 * The partner kit's Back and Print buttons are screen controls, not the
 * printed content §19-E11 lets carry hex: they take the primary token with an
 * opacity step (owner, 2026-12-04).
 */
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}));

describe('the partner kit buttons', () => {
  it('are painted with the primary token, never a copy of its hex', () => {
    const { container } = render(<PrintButton />);

    const back = screen.getByRole('link');
    const print = screen.getByRole('button');
    expect(back).toHaveClass('text-primary-500', 'border-primary-500/20');
    expect(print).toHaveClass('bg-primary-500', 'text-white');
    expect(container.innerHTML).not.toMatch(/1e4448|30,\s*68,\s*72/iu);
  });
});
