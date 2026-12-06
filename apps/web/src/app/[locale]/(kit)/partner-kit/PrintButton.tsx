'use client';

// From @/i18n/routing, not next/link - this one keeps the locale prefix.
import { Link } from '@/i18n/routing';

/**
 * Screen-only controls over the printed kit. The kit's own content keeps its
 * hex (§19-E11: the hex is the content); these take the primary token.
 */
export function PrintButton() {
  return (
    <div style={{ position: 'fixed', bottom: 24, right: 24, zIndex: 50, display: 'flex', gap: 12 }}>
      <Link
        href='/partners'
        className='bg-white text-primary-500 border border-primary-500/20'
        style={{
          borderRadius: 9999,
          padding: '10px 20px',
          fontSize: 13,
          textDecoration: 'none',
          boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
          transition: 'all 0.2s',
        }}
      >
        ← Back
      </Link>
      <button
        onClick={() => window.print()}
        className='bg-primary-500 text-white border-0'
        style={{
          borderRadius: 9999,
          padding: '10px 24px',
          fontSize: 13,
          fontWeight: 500,
          cursor: 'pointer',
          boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
        }}
      >
        Print / Save PDF
      </button>
    </div>
  );
}
