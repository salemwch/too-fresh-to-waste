import type { MessageCopy } from './favorite-back.slots';

/**
 * The code's wording: the shared default every admin override falls back to,
 * slot by slot: the bag is back, scarcity first when it is true. The Arabic is Tunisian-friendly Modern Standard Arabic and
 * waits for a native review (spec open question 3).
 */
export const FAVORITE_BACK_DEFAULT_COPY: MessageCopy = {
  en: {
    title: 'Your saved bag is back {emoji}',
    body: '{stock} at {shop}: {price}. {pickup}.',
    phrases: {
      priceDiscount: '{newPrice} instead of {oldPrice}',
      priceOnly: '{newPrice}',
      stockScarce: 'Only {left} left',
      stockPlenty: '{left} bags',
      pickupToday: 'Pickup today until {until}',
      pickupTomorrow: 'Pickup tomorrow {from}-{until}',
      pickupDate: 'Pickup {date} until {until}',
    },
  },
  fr: {
    title: 'Votre panier favori est de retour {emoji}',
    body: '{stock} chez {shop} : {price}. {pickup}.',
    phrases: {
      priceDiscount: '{newPrice} au lieu de {oldPrice}',
      priceOnly: '{newPrice}',
      stockScarce: 'Plus que {left}',
      stockPlenty: '{left} paniers',
      pickupToday: 'Retrait aujourd’hui jusqu’à {until}',
      pickupTomorrow: 'Retrait demain {from}-{until}',
      pickupDate: 'Retrait le {date} jusqu’à {until}',
    },
  },
  ar: {
    title: 'عرضك المفضل رجع {emoji}',
    body: '{stock} في {shop}: {price}. {pickup}.',
    phrases: {
      priceDiscount: '{newPrice} بدل {oldPrice}',
      priceOnly: '{newPrice}',
      stockScarce: 'بقي {left} فقط',
      stockPlenty: 'متوفر {left}',
      pickupToday: 'الاستلام اليوم حتى {until}',
      pickupTomorrow: 'الاستلام غدا {from}-{until}',
      pickupDate: 'الاستلام يوم {date} حتى {until}',
    },
  },
};
