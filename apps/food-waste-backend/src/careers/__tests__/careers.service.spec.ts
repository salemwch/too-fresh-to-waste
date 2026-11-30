/**
 * CareersService: stores the application, then tells the team.
 *
 * The model and the email service are replaced here; the same flow against a
 * real MongoDB is careers.integration.spec.ts (`pnpm test:db`).
 */
import { Logger } from '@nestjs/common';
import type { Model } from 'mongoose';

import type { EmailService } from '../../email/email.service';
import { CareersService } from '../careers.service';
import type { CreateCareerApplicationDto } from '../dto/create-career-application.dto';
import type { CareerApplicationDocument } from '../schemas/career-application.schema';

const application = (
  over: Partial<CreateCareerApplicationDto> = {},
): CreateCareerApplicationDto => ({
  name: 'Amira Ben Salah',
  email: 'amira@example.com',
  position: 'frontend',
  letter: 'I have built React Native apps for three years and I care about food waste.',
  consent: true,
  locale: 'fr',
  ...over,
});

/** The notification is not awaited by apply(); let its promise chain settle. */
const settle = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve));
};

function setup() {
  const create = jest.fn().mockResolvedValue({ _id: 'app-1' });
  // EmailService.sendEmail resolves true on success and false on failure.
  const sendEmail = jest.fn().mockResolvedValue(true);
  // Only the two methods the service calls exist on these doubles.
  const model = { create } as unknown as Model<CareerApplicationDocument>;
  const email = { sendEmail } as unknown as EmailService;
  return { service: new CareersService(model, email), create, sendEmail };
}

describe('CareersService.apply', () => {
  // beforeEach, not beforeAll: packages/jest-config sets restoreMocks, which
  // removes these spies after every test.
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  it('stores the application with its optional fields defaulted, then notifies the team', async () => {
    const { service, create, sendEmail } = setup();

    await service.apply(application());

    expect(create).toHaveBeenCalledWith({
      name: 'Amira Ben Salah',
      email: 'amira@example.com',
      phone: '',
      position: 'frontend',
      profileUrl: '',
      letter: application().letter,
      locale: 'fr',
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(create.mock.invocationCallOrder[0]).toBeLessThan(
      sendEmail.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('sends the notification to the team with the applicant as Reply-To, so Reply answers them', async () => {
    const { service, sendEmail } = setup();

    await service.apply(application({ email: 'mariem@example.com' }));

    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'contact@toofreshtowaste.com', replyTo: 'mariem@example.com' }),
    );
  });

  it('never stores the consent flag or the honeypot field', async () => {
    const { service, create } = setup();

    await service.apply(application({ website: '' }));

    const stored = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(stored).not.toHaveProperty('consent');
    expect(stored).not.toHaveProperty('website');
  });

  it('answers without waiting for the notification email', async () => {
    const { service, sendEmail } = setup();
    sendEmail.mockReturnValueOnce(new Promise(() => undefined));

    // A send that never settles must not hold the applicant's response.
    await expect(service.apply(application())).resolves.toBeUndefined();
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('logs the application id when the email service reports it could not send', async () => {
    const { service, sendEmail } = setup();
    sendEmail.mockResolvedValueOnce(false);
    const error = jest.mocked(Logger.prototype.error);

    await expect(service.apply(application())).resolves.toBeUndefined();
    await settle();

    expect(error).toHaveBeenCalledWith(expect.stringContaining('app-1'));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('was not sent'));
  });

  it('still succeeds when the notification throws, and logs it', async () => {
    const { service, sendEmail } = setup();
    sendEmail.mockRejectedValueOnce(new Error('mail provider down'));
    const error = jest.mocked(Logger.prototype.error);

    await expect(service.apply(application())).resolves.toBeUndefined();
    await settle();

    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/app-1.*team notification failed/),
      expect.stringContaining('mail provider down'),
    );
  });

  it('lets a shutdown wait for a notification that is still sending', async () => {
    const { service, sendEmail } = setup();
    let finish: (sent: boolean) => void = () => undefined;
    sendEmail.mockReturnValueOnce(new Promise<boolean>(resolve => (finish = resolve)));

    await service.apply(application());
    let shutDown = false;
    const shutdown = service.beforeApplicationShutdown().then(() => (shutDown = true));
    await settle();
    expect(shutDown).toBe(false);

    finish(true);
    await shutdown;
    expect(shutDown).toBe(true);
  });

  it('logs nothing as an error when the notification is sent', async () => {
    const { service } = setup();
    const error = jest.mocked(Logger.prototype.error);

    await service.apply(application());
    await settle();

    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    ['a link', 'http://spam.example'],
    ['a number', 42],
    ['an object', { url: 'http://spam.example' }],
  ])('drops a honeypot filled with %s, storing and sending nothing', async (_kind, website) => {
    const { service, create, sendEmail } = setup();

    await expect(service.apply(application({ website }))).resolves.toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['null', null],
  ])('treats an %s honeypot as a person', async (_kind, website) => {
    const { service, create } = setup();

    await service.apply(application(website === undefined ? {} : { website }));

    expect(create).toHaveBeenCalledTimes(1);
  });

  it('keeps applicant text as text in the email, never markup', async () => {
    const { service, sendEmail } = setup();

    await service.apply(
      application({
        name: '<img src=x onerror=alert(1)>',
        letter: '<script>alert("x")</script> I would love to join the team and help reduce waste.',
      }),
    );

    const { html, subject } = sendEmail.mock.calls[0]?.[0] as { html: string; subject: string };
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(subject).toContain('Frontend Developer');
  });

  it('shows the line breaks of the letter in the email, whichever kind was typed', async () => {
    const { service, sendEmail } = setup();

    await service.apply(
      application({
        letter: 'I have built apps for years.\nI care about waste.\r\nI live in Sfax <3.\rThanks',
      }),
    );

    const { html } = sendEmail.mock.calls[0]?.[0] as { html: string };
    expect(html).toContain(
      'I have built apps for years.<br />I care about waste.<br />I live in Sfax &lt;3.<br />Thanks',
    );
  });

  it('labels an open application as such for the team', async () => {
    const { service, sendEmail } = setup();

    await service.apply(application({ position: 'open' }));

    expect((sendEmail.mock.calls[0]?.[0] as { subject: string }).subject).toContain(
      'Open application',
    );
  });
});
