import { OrderIssueReason } from '@foodwaste/shared';

import { escapeHtml } from '../../common/utils/escape-html.util';
import {
  buildSupportEmail,
  CONSUMER_EMAIL_UNAVAILABLE,
  NO_REPLY_NOTE,
  REPLY_NOTE,
  type SupportEmailCase,
  type SupportEmailInput,
} from '../support-email.template';

/**
 * The email support receives is built from what people typed (the consumer's
 * message, names, addresses, item titles), so every one of those must reach
 * the HTML escaped and the plain-text part as typed. The integration spec
 * proves an email is sent; this one proves what it says.
 */

const ATTACK = `<img src=x onerror="alert('x')">&`;
const ESCAPED_ATTACK = '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;';

const issueCase = (over: Partial<Extract<SupportEmailCase, { kind: 'issue' }>> = {}) =>
  ({
    kind: 'issue',
    id: 'issue-1',
    reason: OrderIssueReason.FOOD_SAFETY,
    description: 'The rice smelled off.',
    photoUrl: null,
    reportedAt: new Date('2026-10-21T13:05:00.000Z'),
    ...over,
  }) satisfies SupportEmailCase;

const refundCase = (over: Partial<Extract<SupportEmailCase, { kind: 'refund' }>> = {}) =>
  ({
    kind: 'refund',
    id: 'refund-1',
    reason: 'consumer_cancel',
    amount: 12.5,
    providerReference: 'KON-123',
    openedAt: '2026-10-21T13:05:00.000Z',
    ...over,
  }) satisfies SupportEmailCase;

const input = (over: Partial<SupportEmailInput> = {}): SupportEmailInput => ({
  supportCase: issueCase(),
  order: {
    id: 'order-1',
    orderNumber: 'ORD-4821',
    status: 'picked_up',
    deliveryMode: 'pickup',
    paymentProvider: 'konnect',
    paymentStatus: 'paid',
    paymentMethod: 'card',
    subtotal: 10,
    deliveryFee: 0,
    total: 10,
    createdAt: '2026-10-21T10:00:00.000Z',
    paidAt: '2026-10-21T10:01:00.000Z',
    receivedAt: '2026-10-21T12:30:00.000Z',
    expiresAt: '2026-10-21T18:30:00.000Z',
    items: [{ title: 'Surprise bag', quantity: 2, totalPrice: 10 }],
  },
  store: { name: 'Boulangerie Lac', email: 'shop@example.com', phone: '+216 71 000 000' },
  consumer: { name: 'Amel', email: 'amel@example.com', phone: null },
  consumerReplyTo: 'amel@example.com',
  ...over,
});

describe('escapeHtml', () => {
  it.each([
    ['&', '&amp;'],
    ['<', '&lt;'],
    ['>', '&gt;'],
    ['"', '&quot;'],
    ["'", '&#39;'],
  ])('escapes %s', (char, entity) => {
    expect(escapeHtml(`a${char}b`)).toBe(`a${entity}b`);
  });

  it('leaves text without special characters as it is', () => {
    expect(escapeHtml('Plain text, 12.500 TND')).toBe('Plain text, 12.500 TND');
  });
});

describe('what people typed', () => {
  const hostile = (): SupportEmailInput =>
    input({
      supportCase: issueCase({ description: ATTACK }),
      order: { ...input().order, items: [{ title: ATTACK, quantity: 1 }] },
      store: { name: ATTACK, email: null, address: ATTACK },
      consumer: { name: ATTACK, email: 'amel@example.com' },
    });

  it('reaches the HTML escaped, wherever it is printed', () => {
    const { html } = buildSupportEmail(hostile());

    expect(html).not.toContain('<img');
    // Message, item, store name, store address and consumer name.
    expect(html.split(ESCAPED_ATTACK)).toHaveLength(6);
  });

  it('reaches the plain-text part as typed', () => {
    const { text } = buildSupportEmail(hostile());

    expect(text).toContain(`Consumer message: ${ATTACK}`);
    expect(text).toContain(`- 1 x ${ATTACK}`);
  });

  it('keeps the line breaks of the consumer message in the HTML', () => {
    const { html } = buildSupportEmail(
      input({ supportCase: issueCase({ description: 'Line one\nLine <two>' }) }),
    );

    expect(html).toContain('Line one<br />Line &lt;two&gt;');
  });

  it('cannot break out of the photo link attribute', () => {
    const { html } = buildSupportEmail(
      input({ supportCase: issueCase({ photoUrl: 'https://x.test/p.jpg?a="><script>' }) }),
    );

    expect(html).toContain('href="https://x.test/p.jpg?a=&quot;&gt;&lt;script&gt;"');
    expect(html).not.toContain('<script>');
  });
});

describe('the subject', () => {
  it('names the order and the reason of an issue report', () => {
    expect(buildSupportEmail(input()).subject).toBe('[Order issue] ORD-4821 - Food safety');
  });

  it('keeps line breaks out, so an order number cannot add a mail header', () => {
    const { subject } = buildSupportEmail(
      input({ order: { ...input().order, orderNumber: 'ORD-1\r\nBcc: x@example.com' } }),
    );

    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toBe('[Order issue] ORD-1 Bcc: x@example.com - Food safety');
  });

  it('bounds the order number to 80 characters', () => {
    const { subject } = buildSupportEmail(
      input({ order: { ...input().order, orderNumber: 'N'.repeat(200) } }),
    );

    expect(subject).toBe(`[Order issue] ${'N'.repeat(80)} - Food safety`);
  });
});

describe('an issue report', () => {
  it.each([
    [OrderIssueReason.SHOP_CLOSED, 'Shop closed or bag not handed over'],
    [OrderIssueReason.NOT_AS_DESCRIBED, 'Not as described'],
    [OrderIssueReason.WRONG_OR_MISSING_ITEMS, 'Wrong or missing items'],
    [OrderIssueReason.FOOD_SAFETY, 'Food safety'],
    [OrderIssueReason.OTHER, 'Other'],
  ])('labels %s for a person', (reason, label) => {
    const { html, text } = buildSupportEmail(input({ supportCase: issueCase({ reason }) }));

    expect(text.split('\n')[0]).toBe(`Issue report: ${label}`);
    expect(html).toContain(`Issue report: ${label}`);
  });

  it('prints a reason it has no label for as it is, escaped', () => {
    const { html, text } = buildSupportEmail(
      input({ supportCase: issueCase({ reason: 'new_<reason>' }) }),
    );

    expect(text).toContain('Reason: new_<reason>');
    expect(html).toContain('new_&lt;reason&gt;');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['blank', '   '],
  ])('shows a dash when the message is %s', (_, description) => {
    const { text } = buildSupportEmail(input({ supportCase: issueCase({ description }) }));

    expect(text).toContain('Consumer message: -');
  });

  it('links the photo when there is a signed link', () => {
    const { html, text } = buildSupportEmail(
      input({ supportCase: issueCase({ photoUrl: 'https://x.test/p.jpg' }) }),
    );

    expect(html).toContain('<a href="https://x.test/p.jpg">Open the photo</a> (link valid 7 days)');
    expect(text).toContain('Photo (link valid 7 days): https://x.test/p.jpg');
  });

  it('gives the stored path when a photo exists but no link could be made', () => {
    const { html, text } = buildSupportEmail(
      input({ supportCase: issueCase({ photoPathWithoutLink: 'issues/order-1/<a>.jpg' }) }),
    );

    expect(html).toContain('Private bucket path: issues/order-1/&lt;a&gt;.jpg');
    expect(text).toContain('Path: issues/order-1/<a>.jpg');
  });

  it('says there is no photo when there is none', () => {
    const { html, text } = buildSupportEmail(input());

    expect(html).toContain('<p>No photo.</p>');
    expect(text).toContain('Photo: none');
  });
});

describe('a refund to process', () => {
  it.each([
    ['consumer_cancel', 'Cancelled by the consumer'],
    ['merchant_cancel', 'Cancelled by the store or the TFTW team'],
    ['something_else', 'something_else'],
  ])('labels the %s case', (reason, label) => {
    const { subject, text } = buildSupportEmail(input({ supportCase: refundCase({ reason }) }));

    expect(subject).toBe(`[Refund to process] ORD-4821 - ${label}`);
    expect(text).toContain(`Why: ${label}`);
  });

  it('states the amount in TND with millimes, and the Konnect reference', () => {
    const { text } = buildSupportEmail(input({ supportCase: refundCase() }));

    expect(text).toContain('Amount to refund: 12.500 TND');
    expect(text).toContain('Konnect payment reference: KON-123');
    expect(text).toContain('Case opened at: 2026-10-21 14:05 (Tunis)');
  });

  it('shows dashes for a missing reference and cancellation reason', () => {
    const { text } = buildSupportEmail(
      input({ supportCase: refundCase({ providerReference: null }) }),
    );

    expect(text).toContain('Konnect payment reference: -');
    expect(text).toContain('Cancellation reason given: -');
  });

  it('carries the cancellation reason given on the order', () => {
    const { text } = buildSupportEmail(
      input({
        supportCase: refundCase(),
        order: { ...input().order, cancellationReason: 'Changed my mind' },
      }),
    );

    expect(text).toContain('Cancellation reason given: Changed my mind');
  });

  it('has no photo section', () => {
    const { html, text } = buildSupportEmail(input({ supportCase: refundCase() }));

    expect(html).not.toContain('Photo');
    expect(text).not.toContain('Photo');
  });
});

describe('dates and money', () => {
  it('shows times in Tunis, not UTC', () => {
    const { text } = buildSupportEmail(input());

    // 13:05 UTC is 14:05 in Tunis (UTC+1, no daylight saving).
    expect(text).toContain('Reported at: 2026-10-21 14:05 (Tunis)');
    expect(text).toContain('Picked up: 2026-10-21 13:30 (Tunis)');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['unparseable', 'not a date'],
  ])('shows a dash for a %s date', (_, paidAt) => {
    const { text } = buildSupportEmail(input({ order: { ...input().order, paidAt } }));

    expect(text).toContain('Paid: -');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['not finite', Number.NaN],
  ])('shows a dash for a %s amount', (_, total) => {
    const { text } = buildSupportEmail(input({ order: { ...input().order, total } }));

    expect(text).toContain('Total: -');
  });

  it('prints an item price only when it has one', () => {
    const { text } = buildSupportEmail(
      input({
        order: {
          ...input().order,
          items: [
            { title: 'Bag', quantity: 2, totalPrice: 9.9 },
            { title: 'Bread', quantity: 1 },
          ],
        },
      }),
    );

    expect(text).toContain('- 2 x Bag - 9.900 TND');
    expect(text).toMatch(/^- 1 x Bread$/m);
  });

  it('names the received time "Delivered" for a delivery', () => {
    const { text } = buildSupportEmail(
      input({ order: { ...input().order, deliveryMode: 'delivery' } }),
    );

    expect(text).toContain('Delivered: 2026-10-21 13:30 (Tunis)');
    expect(text).not.toContain('Picked up:');
  });
});

describe('the people on the order', () => {
  it('says a reply reaches the consumer when there is an address to reply to', () => {
    const { html, text } = buildSupportEmail(input());

    expect(text.endsWith(REPLY_NOTE)).toBe(true);
    expect(html).toContain(REPLY_NOTE);
  });

  it('says a reply does not reach the consumer when there is none', () => {
    const { html, text } = buildSupportEmail(input({ consumerReplyTo: null }));

    expect(text.endsWith(NO_REPLY_NOTE)).toBe(true);
    expect(html).toContain(escapeHtml(NO_REPLY_NOTE));
  });

  it('explains a missing consumer email, and shows a dash for a missing store email', () => {
    const { text } = buildSupportEmail(
      input({
        store: { name: 'Shop', email: null },
        consumer: { name: 'Amel', email: null },
      }),
    );
    const [, store, consumer] = text.split(/^(?:STORE|CONSUMER)$/m);

    expect(store).toContain('Email: -');
    expect(consumer).toContain(`Email: ${CONSUMER_EMAIL_UNAVAILABLE}`);
  });

  it('shows a dash for an empty name and a missing phone', () => {
    const { text } = buildSupportEmail(input({ consumer: { name: '', phone: null } }));
    const consumer = text.split(/^CONSUMER$/m)[1];

    expect(consumer).toContain('Name: -');
    expect(consumer).toContain('Phone: -');
  });

  it('prints an address row only when an address was given', () => {
    const withAddress = buildSupportEmail(
      input({ store: { name: 'Shop', address: '12 Rue du Lac' } }),
    ).text;
    const nullAddress = buildSupportEmail(input({ store: { name: 'Shop', address: null } })).text;
    const noAddress = buildSupportEmail(input({ store: { name: 'Shop' } })).text;

    expect(withAddress).toContain('Address: 12 Rue du Lac');
    expect(nullAddress).toContain('Address: -');
    expect(noAddress).not.toContain('Address:');
  });
});
