import { OrderIssueReason } from '@foodwaste/shared';

/**
 * The emails support receives about an order: a consumer's issue report, or a
 * refund case to process by hand in the Konnect dashboard
 * (`.claude/work/order-issue-reports.md`, "Support email").
 *
 * Pure: everything it prints is passed in, so the layout and the escaping are
 * testable without a database or a mail provider. Every value that came from a
 * person (the consumer's text, names, addresses, item titles) goes through
 * `escapeHtml`; numbers and dates are formatted here. Times are shown in
 * Africa/Tunis, where every order happens.
 */

const TIME_ZONE = 'Africa/Tunis';

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => HTML_ESCAPES[char] ?? char);
}

const REASON_LABEL: Readonly<Record<OrderIssueReason, string>> = {
  [OrderIssueReason.SHOP_CLOSED]: 'Shop closed or bag not handed over',
  [OrderIssueReason.NOT_AS_DESCRIBED]: 'Not as described',
  [OrderIssueReason.WRONG_OR_MISSING_ITEMS]: 'Wrong or missing items',
  [OrderIssueReason.FOOD_SAFETY]: 'Food safety',
  [OrderIssueReason.OTHER]: 'Other',
};

export const REFUND_CASE_LABEL: Readonly<Record<string, string>> = {
  consumer_cancel: 'Cancelled by the consumer',
  merchant_cancel: 'Cancelled by the store or the TFTW team',
};

export function reasonLabel(reason: string): string {
  return REASON_LABEL[reason as OrderIssueReason] ?? reason;
}

type DateLike = Date | string | null | undefined;

/** `2026-10-21 14:05 (Tunis)`, or a dash for a missing or unparseable date. */
export function formatTunisTime(value: DateLike): string {
  if (value === null || value === undefined || value === '') {
    return '-';
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return '-';
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find(p => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')} (Tunis)`;
}

/** TND has three decimals (millimes). */
export function formatTnd(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(3)} TND` : '-';
}

export interface SupportEmailOrderFacts {
  id: string;
  orderNumber: string;
  status: string;
  deliveryMode: string;
  paymentProvider?: string | null | undefined;
  paymentStatus?: string | null | undefined;
  paymentMethod?: string | null | undefined;
  subtotal?: number | null | undefined;
  deliveryFee?: number | null | undefined;
  total?: number | null | undefined;
  createdAt?: DateLike;
  paidAt?: DateLike;
  /** Picked up (pickup) or delivered (delivery), whichever happened. */
  receivedAt?: DateLike;
  expiresAt?: DateLike;
  cancellationReason?: string | null | undefined;
  items: ReadonlyArray<{
    title: string;
    quantity: number;
    unitPrice?: number;
    totalPrice?: number;
  }>;
}

export interface SupportEmailParty {
  name: string;
  email?: string | null | undefined;
  phone?: string | null | undefined;
  address?: string | null | undefined;
}

export type SupportEmailCase =
  | {
      kind: 'issue';
      id: string;
      reason: string;
      description?: string | null | undefined;
      /** A signed link, or null when there is no photo. */
      photoUrl: string | null;
      /** Set when a photo exists but no link could be made; support finds it by path. */
      photoPathWithoutLink?: string | null | undefined;
      reportedAt?: DateLike;
    }
  | {
      kind: 'refund';
      id: string;
      reason: string;
      amount: number;
      providerReference?: string | null | undefined;
      openedAt?: DateLike;
    };

export interface SupportEmailInput {
  supportCase: SupportEmailCase;
  order: SupportEmailOrderFacts;
  store: SupportEmailParty;
  consumer: SupportEmailParty;
  /**
   * The address the email's Reply-To carries, or null when none is set (the
   * account is deleted or anonymised, or has no valid email). The email only
   * says "reply to this email" when a reply would reach the consumer.
   */
  consumerReplyTo: string | null;
}

export interface SupportEmail {
  subject: string;
  html: string;
  text: string;
}

const PHOTO_LINK_DAYS = 7;

/** Shown in place of a consumer email that support cannot write to. */
export const CONSUMER_EMAIL_UNAVAILABLE =
  'unavailable (account deleted or anonymised, or no valid email)';

export const REPLY_NOTE = 'Reply to this email to answer the consumer directly.';
export const NO_REPLY_NOTE =
  "The consumer's email is unavailable: a reply to this email does not reach them.";

/** A plain-text value for a subject line: no line breaks, bounded length. */
function subjectSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').slice(0, 80);
}

export function buildSupportEmail(input: SupportEmailInput): SupportEmail {
  const { supportCase, order, store, consumer, consumerReplyTo } = input;
  const replyNote = consumerReplyTo ? REPLY_NOTE : NO_REPLY_NOTE;

  const caseRows: Array<[string, string]> = [];
  let title: string;
  let subject: string;

  if (supportCase.kind === 'issue') {
    title = `Issue report: ${reasonLabel(supportCase.reason)}`;
    subject = `[Order issue] ${subjectSafe(order.orderNumber)} - ${reasonLabel(supportCase.reason)}`;
    caseRows.push(
      ['Reason', reasonLabel(supportCase.reason)],
      ['Consumer message', supportCase.description?.trim() ? supportCase.description : '-'],
      ['Reported at', formatTunisTime(supportCase.reportedAt)],
      ['Report id', supportCase.id],
    );
  } else {
    const label = REFUND_CASE_LABEL[supportCase.reason] ?? supportCase.reason;
    title = `Refund to process: ${label}`;
    subject = `[Refund to process] ${subjectSafe(order.orderNumber)} - ${label}`;
    caseRows.push(
      ['Why', label],
      ['Amount to refund', formatTnd(supportCase.amount)],
      ['Konnect payment reference', supportCase.providerReference ?? '-'],
      ['Case opened at', formatTunisTime(supportCase.openedAt)],
      ['Refund case id', supportCase.id],
      ['Cancellation reason given', order.cancellationReason ?? '-'],
    );
  }

  const orderRows: Array<[string, string]> = [
    ['Order number', order.orderNumber],
    ['Order id', order.id],
    ['Status', order.status],
    ['Delivery mode', order.deliveryMode],
    ['Payment', `${order.paymentProvider ?? '-'} / ${order.paymentStatus ?? '-'}`],
    ['Payment method', order.paymentMethod ?? '-'],
    ['Subtotal', formatTnd(order.subtotal)],
    ['Delivery fee', formatTnd(order.deliveryFee)],
    ['Total', formatTnd(order.total)],
    ['Created', formatTunisTime(order.createdAt)],
    ['Paid', formatTunisTime(order.paidAt)],
    [
      order.deliveryMode === 'delivery' ? 'Delivered' : 'Picked up',
      formatTunisTime(order.receivedAt),
    ],
    ['Expires', formatTunisTime(order.expiresAt)],
  ];

  const partyRows = (party: SupportEmailParty, noEmail = '-'): Array<[string, string]> => [
    ['Name', party.name || '-'],
    ['Email', party.email ?? noEmail],
    ['Phone', party.phone ?? '-'],
    ...(party.address !== undefined ? [['Address', party.address ?? '-'] as [string, string]] : []),
  ];

  const itemLines = order.items.map(
    item =>
      `${item.quantity} x ${item.title}${
        item.totalPrice !== undefined ? ` - ${formatTnd(item.totalPrice)}` : ''
      }`,
  );

  // ── HTML ─────────────────────────────────────────────────────────────────
  const row = (label: string, value: string): string =>
    `<tr><td style="padding:6px 12px 6px 0;color:#555;vertical-align:top;white-space:nowrap;">${escapeHtml(
      label,
    )}</td><td style="padding:6px 0;vertical-align:top;">${escapeHtml(value).replace(
      /\n/g,
      '<br />',
    )}</td></tr>`;
  const table = (rows: Array<[string, string]>): string =>
    `<table style="border-collapse:collapse;font-size:14px;">${rows
      .map(([l, v]) => row(l, v))
      .join('')}</table>`;
  const heading = (text: string): string =>
    `<h2 style="font-size:15px;margin:24px 0 8px;">${escapeHtml(text)}</h2>`;

  let photoHtml = '';
  let photoText = '';
  if (supportCase.kind === 'issue') {
    if (supportCase.photoUrl) {
      const url = escapeHtml(supportCase.photoUrl);
      photoHtml = `${heading('Photo')}<p><a href="${url}">Open the photo</a> (link valid ${PHOTO_LINK_DAYS} days)</p>`;
      photoText = `\nPhoto (link valid ${PHOTO_LINK_DAYS} days): ${supportCase.photoUrl}\n`;
    } else if (supportCase.photoPathWithoutLink) {
      photoHtml = `${heading('Photo')}<p>Photo link unavailable: the photo is stored, but no link could be created. Private bucket path: ${escapeHtml(
        supportCase.photoPathWithoutLink,
      )}</p>`;
      photoText = `\nPhoto link unavailable: the photo is stored, but no link could be created. Path: ${supportCase.photoPathWithoutLink}\n`;
    } else {
      photoHtml = `${heading('Photo')}<p>No photo.</p>`;
      photoText = '\nPhoto: none\n';
    }
  }

  const html = `<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1a1a1a;padding:16px;">
<h1 style="font-size:18px;margin:0 0 16px;">${escapeHtml(title)}</h1>
${table(caseRows)}
${photoHtml}
${heading('Order')}
${table(orderRows)}
${heading('Items')}
<ul style="font-size:14px;padding-left:20px;">${itemLines.map(l => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
${heading('Store')}
${table(partyRows(store))}
${heading('Consumer')}
${table(partyRows(consumer, CONSUMER_EMAIL_UNAVAILABLE))}
<p style="font-size:12px;color:#777;margin-top:24px;">${escapeHtml(replyNote)}</p>
</body>
</html>`;

  // ── Plain text ───────────────────────────────────────────────────────────
  const textBlock = (rows: Array<[string, string]>): string =>
    rows.map(([l, v]) => `${l}: ${v}`).join('\n');
  const text = [
    title,
    '',
    textBlock(caseRows),
    photoText,
    'ORDER',
    textBlock(orderRows),
    '',
    'ITEMS',
    ...itemLines.map(l => `- ${l}`),
    '',
    'STORE',
    textBlock(partyRows(store)),
    '',
    'CONSUMER',
    textBlock(partyRows(consumer, CONSUMER_EMAIL_UNAVAILABLE)),
    '',
    replyNote,
  ].join('\n');

  return { subject, html, text };
}
