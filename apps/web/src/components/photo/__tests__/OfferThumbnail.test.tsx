import { fireEvent, render, screen } from '@testing-library/react';
import { EstablishmentType, establishmentTypeIcon } from '@foodwaste/shared';

import { OfferThumbnail, type OfferThumbnailSize } from '../OfferThumbnail';

/**
 * An offer's or a bag's image box (DESIGN.md §13.18): its own photo, else its
 * shop's, else the compact cover drawn from the shop's type and named by the
 * shop. A photo that fails to load falls to the next choice, and a new URL is
 * tried again.
 */

const OFFER_PHOTO = 'https://example.supabase.co/storage/v1/object/public/offers/panier.webp';
const SHOP_PHOTO = 'https://example.supabase.co/storage/v1/object/public/shops/vitrine.webp';
const SHOP = { name: 'Boulangerie A', type: EstablishmentType.BAKERY, images: [SHOP_PHOTO] };
const BARE_SHOP = { name: 'Boulangerie A', type: EstablishmentType.BAKERY, images: [] };
const ALT = 'Photo of Panier du soir';

/** The `d` of every path the cover draws, in order. */
function coverPaths(): string[] {
  const cover = screen.getByTestId('offer-cover');
  return Array.from(cover.querySelectorAll('path')).map(path => path.getAttribute('d') ?? '');
}

describe('which picture the box shows', () => {
  it("the offer's own photo wins over the shop's", () => {
    render(<OfferThumbnail photo={OFFER_PHOTO} shop={SHOP} size='sm' alt={ALT} />);
    expect(screen.getByRole('img', { name: ALT })).toHaveAttribute('src', OFFER_PHOTO);
    expect(screen.queryByTestId('offer-cover')).toBeNull();
  });

  it.each([undefined, null, ''])(
    "no offer photo (%p) shows the shop's, with the same alt",
    photo => {
      render(<OfferThumbnail photo={photo} shop={SHOP} size='sm' alt={ALT} />);
      expect(screen.getByRole('img', { name: ALT })).toHaveAttribute('src', SHOP_PHOTO);
    },
  );

  it("no photo at all draws the cover: named by the shop, the shop type's icon", () => {
    render(<OfferThumbnail photo={undefined} shop={BARE_SHOP} size='sm' alt={ALT} />);
    const cover = screen.getByRole('img', { name: 'Boulangerie A' });
    expect(cover).toBe(screen.getByTestId('offer-cover'));
    expect(cover.querySelector('img')).toBeNull();
    expect(coverPaths()).toEqual([...establishmentTypeIcon(EstablishmentType.BAKERY)]);
    expect(cover).toHaveAttribute('data-cover-type', EstablishmentType.BAKERY);
  });

  it('the cover is the compact one: cream ground, a stroked green icon at half the box, hidden', () => {
    render(<OfferThumbnail photo={undefined} shop={BARE_SHOP} size='md' alt={ALT} />);
    const cover = screen.getByTestId('offer-cover');
    expect(cover).toHaveClass('bg-brand-cream', 'size-[72px]');
    const icon = cover.querySelector('svg') as SVGElement;
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).toHaveAttribute('viewBox', '0 0 24 24');
    expect(icon).toHaveAttribute('fill', 'none');
    expect(icon).toHaveAttribute('stroke', 'currentColor');
    expect(icon).toHaveAttribute('stroke-width', '1.8');
    expect(icon).toHaveAttribute('stroke-linecap', 'round');
    expect(icon).toHaveAttribute('stroke-linejoin', 'round');
    expect(icon).toHaveClass('size-1/2', 'text-brand-green');
    // Compact: no name or type label drawn under the icon.
    expect(cover).toHaveTextContent('');
  });

  it.each([
    [EstablishmentType.CAFE, EstablishmentType.CAFE],
    ['a type this build does not know', EstablishmentType.OTHER],
    [undefined, EstablishmentType.OTHER],
  ])('a shop of type %p draws the %s icon', (type, drawn) => {
    render(<OfferThumbnail photo={undefined} shop={{ name: 'X', type }} size='sm' alt={ALT} />);
    expect(coverPaths()).toEqual([...establishmentTypeIcon(drawn)]);
  });

  it('a shop with no name: the cover is named by the alt', () => {
    render(<OfferThumbnail photo={undefined} shop={null} size='sm' alt={ALT} />);
    expect(screen.getByRole('img', { name: ALT })).toBe(screen.getByTestId('offer-cover'));
  });

  it('a shop with no name and no alt: the cover is hidden, not an unnamed image', () => {
    render(<OfferThumbnail photo={undefined} shop={undefined} size='sm' alt='' />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByTestId('offer-cover')).toHaveAttribute('aria-hidden', 'true');
  });

  it.each<[OfferThumbnailSize, string]>([
    ['sm', 'size-12'],
    ['md', 'size-[72px]'],
  ])('size %s is the %s box, photo or cover', (size, box) => {
    const { container, rerender } = render(
      <OfferThumbnail photo={OFFER_PHOTO} shop={BARE_SHOP} size={size} alt={ALT} />,
    );
    expect(container.firstElementChild).toHaveClass(box);
    rerender(<OfferThumbnail photo={undefined} shop={BARE_SHOP} size={size} alt={ALT} />);
    expect(container.firstElementChild).toHaveClass(box);
  });

  it("photoClassName greys the photo only, never the cover's ground", () => {
    const { rerender } = render(
      <OfferThumbnail
        photo={OFFER_PHOTO}
        shop={BARE_SHOP}
        size='md'
        alt={ALT}
        photoClassName='grayscale-[30%]'
      />,
    );
    expect(screen.getByRole('img', { name: ALT })).toHaveClass('grayscale-[30%]');
    rerender(
      <OfferThumbnail
        photo={undefined}
        shop={BARE_SHOP}
        size='md'
        alt={ALT}
        photoClassName='grayscale-[30%]'
      />,
    );
    expect(screen.getByTestId('offer-cover')).not.toHaveClass('grayscale-[30%]');
  });
});

describe('a photo that does not load', () => {
  it("a broken offer photo falls to the shop's photo, then a broken shop photo to the cover", () => {
    render(<OfferThumbnail photo={OFFER_PHOTO} shop={SHOP} size='sm' alt={ALT} />);
    fireEvent.error(screen.getByRole('img', { name: ALT }));
    const shopPhoto = screen.getByRole('img', { name: ALT });
    expect(shopPhoto).toHaveAttribute('src', SHOP_PHOTO);
    fireEvent.error(shopPhoto);
    expect(screen.getByRole('img', { name: 'Boulangerie A' })).toBe(
      screen.getByTestId('offer-cover'),
    );
  });

  it('a broken only photo draws the cover', () => {
    render(<OfferThumbnail photo={OFFER_PHOTO} shop={BARE_SHOP} size='sm' alt={ALT} />);
    fireEvent.error(screen.getByRole('img', { name: ALT }));
    expect(screen.getByTestId('offer-cover')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('a new photo URL is tried again after the old one failed', () => {
    const { rerender } = render(
      <OfferThumbnail photo={OFFER_PHOTO} shop={BARE_SHOP} size='sm' alt={ALT} />,
    );
    fireEvent.error(screen.getByRole('img', { name: ALT }));
    expect(screen.getByTestId('offer-cover')).toBeInTheDocument();
    const replaced = `${OFFER_PHOTO}?v=2`;
    rerender(<OfferThumbnail photo={replaced} shop={BARE_SHOP} size='sm' alt={ALT} />);
    expect(screen.getByRole('img', { name: ALT })).toHaveAttribute('src', replaced);
  });

  it("a new shop photo forgets the failures too: the offer's photo is tried again", () => {
    const { rerender } = render(
      <OfferThumbnail photo={OFFER_PHOTO} shop={BARE_SHOP} size='sm' alt={ALT} />,
    );
    fireEvent.error(screen.getByRole('img', { name: ALT }));
    rerender(<OfferThumbnail photo={OFFER_PHOTO} shop={SHOP} size='sm' alt={ALT} />);
    expect(screen.getByRole('img', { name: ALT })).toHaveAttribute('src', OFFER_PHOTO);
  });
});

describe('right to left (ar)', () => {
  it('draws the same cover and photo under dir="rtl": centred, nothing mirrored', () => {
    const { rerender } = render(
      <div dir='rtl' lang='ar'>
        <OfferThumbnail
          photo={undefined}
          shop={{ ...BARE_SHOP, name: 'مخبزة النور' }}
          size='sm'
          alt=''
        />
      </div>,
    );
    const cover = screen.getByRole('img', { name: 'مخبزة النور' });
    expect(cover).toHaveClass('items-center', 'justify-center');
    expect(coverPaths()).toEqual([...establishmentTypeIcon(EstablishmentType.BAKERY)]);
    rerender(
      <div dir='rtl' lang='ar'>
        <OfferThumbnail photo={OFFER_PHOTO} shop={BARE_SHOP} size='sm' alt='صورة السلة' />
      </div>,
    );
    expect(screen.getByRole('img', { name: 'صورة السلة' })).toHaveAttribute('src', OFFER_PHOTO);
  });
});

describe('the card size: the full cover of the offer window (§13.18, §13.19)', () => {
  const typeLabelOf = (type: string) => `type:${type}`;

  it("draws the icon, the shop name and the type label in the reader's words", () => {
    render(
      <OfferThumbnail
        photo={null}
        shop={BARE_SHOP}
        size='card'
        alt={ALT}
        typeLabelOf={typeLabelOf}
      />,
    );
    const cover = screen.getByRole('img', { name: 'Boulangerie A' });
    expect(cover).toHaveClass('aspect-[4/3]', 'flex-col');
    expect(cover).toHaveTextContent('Boulangerie A');
    expect(cover).toHaveTextContent(`type:${EstablishmentType.BAKERY}`);
    expect(cover.querySelector('svg')).toHaveClass('size-8');
    expect(coverPaths()).toEqual([...establishmentTypeIcon(EstablishmentType.BAKERY)]);
  });

  it('Arabic sets the type label in the body face, never the handwriting one', () => {
    render(
      <OfferThumbnail
        photo={null}
        shop={BARE_SHOP}
        size='card'
        alt={ALT}
        typeLabelOf={typeLabelOf}
      />,
    );
    const label = screen.getByText(`type:${EstablishmentType.BAKERY}`);
    expect(label).toHaveClass('font-annotation', 'rtl:font-sans', 'rtl:text-sm');
  });

  it('the small sizes stay compact: no name, no label', () => {
    render(
      <OfferThumbnail
        photo={null}
        shop={BARE_SHOP}
        size='md'
        alt={ALT}
        typeLabelOf={typeLabelOf}
      />,
    );
    const cover = screen.getByRole('img', { name: 'Boulangerie A' });
    expect(cover).not.toHaveTextContent('Boulangerie A');
    expect(cover.querySelector('svg')).toHaveClass('size-1/2');
  });

  it('a photo fills the card box like the cover', () => {
    render(<OfferThumbnail photo={OFFER_PHOTO} shop={SHOP} size='card' alt={ALT} />);
    expect(screen.getByRole('img', { name: ALT }).parentElement).toHaveClass('aspect-[4/3]');
  });
});
