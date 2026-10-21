import { seoConfig } from '@/config/seo.config';
import type { Locale } from '@/i18n/config';
import { getStoreUrl } from '@/lib/app-store-links';

interface SoftwareAppSchemaProps {
  name: string;
  description: string;
  locale: Locale;
}

export function SoftwareAppSchema({ name, description, locale }: SoftwareAppSchemaProps) {
  // Only the stores the app is actually on (seo.md rule 6), from the same module
  // the download buttons use. Android is published; iOS joins once it has a URL.
  const android = getStoreUrl('android');
  const ios = getStoreUrl('ios');
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name,
    description,
    applicationCategory: 'FoodAndDrink',
    operatingSystem: [android && 'Android', ios && 'iOS'].filter(Boolean).join(', '),
    inLanguage: locale,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'TND' },
    author: { '@type': 'Organization', '@id': `${seoConfig.url}/#organization` },
    ...(android || ios ? { downloadUrl: android ?? ios } : {}),
  };

  return (
    <script
      type='application/ld+json'
      dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
    />
  );
}
