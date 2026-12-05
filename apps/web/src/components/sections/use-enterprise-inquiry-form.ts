'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, FocusEvent, FormEvent } from 'react';
import { useTranslations } from 'next-intl';

import { isApiEmail } from '@/lib/api-email';
import {
  ENTERPRISE_INQUIRY_MAX_LENGTH,
  EnterpriseInquiryError,
  sendEnterpriseInquiry,
} from '@/lib/enterprise-inquiry';
import type { EnterpriseInquiry, EnterpriseInquiryField } from '@/lib/enterprise-inquiry';
import { useServerFailure, type ServerFailure } from '@/lib/use-failure-copy';

export type InquiryStatus = 'idle' | 'submitting' | 'success' | 'error';

type Values = Record<EnterpriseInquiryField, string>;
type Control = HTMLInputElement | HTMLTextAreaElement;

const EMPTY: Values = Object.freeze({
  companyName: '',
  email: '',
  firstName: '',
  lastName: '',
  phone: '',
  message: '',
});
const NONE: ReadonlySet<EnterpriseInquiryField> = new Set();

/** The rule the API applies to the address, after its middleware trims it. */
const emailOk = (email: string) => isApiEmail(email.trim());

interface Options {
  /** The fields the form renders, in page order: the first one in error takes focus. */
  fields: readonly EnterpriseInquiryField[];
  /** Sent in place of what was typed (the Parcless form tags its `message`). */
  fixed?: Partial<EnterpriseInquiry>;
}

/**
 * The state of an enterprise inquiry form (/companies, /parcless-bag), so the
 * two cannot drift on what they check or how they say it (DESIGN.md §15.1):
 *
 * - each field stops at the API's `@MaxLength`;
 * - the email is checked as the API's `@IsEmail()` checks it, on blur and on
 *   submit, and again as it is typed once it has shown an error;
 * - a 400 that names fields marks each of them, with this form's own message
 *   (the API's text is generic), and focus moves to the first; a refusal that
 *   names none, or a network failure, is `status: 'error'` for the form's alert,
 *   which shows `failure`: the server's reason and reference, or the form's
 *   own line when no answer came (`failure.message` is then null);
 * - every value stays as typed on any failure;
 * - while anything is typed and not yet sent, the page's unsaved-changes guard
 *   is held (`unsaved`, for `<UnsavedChangesGuard>`), so a language switch or a
 *   link asks first. It lets go once sent, or when the form leaves the page.
 */
export function useEnterpriseInquiryForm({ fields, fixed }: Options) {
  const t = useTranslations('enterpriseInquiry');
  const baseId = useId();
  const [values, setValues] = useState<Values>(EMPTY);
  const [invalid, setInvalid] = useState<ReadonlySet<EnterpriseInquiryField>>(NONE);
  const [status, setStatus] = useState<InquiryStatus>('idle');
  const [failure, setFailure] = useState<ServerFailure | null>(null);
  const serverFailure = useServerFailure();
  const controls = useRef(new Map<EnterpriseInquiryField, Control>());
  // Bumped to move focus to the first field in error once it is marked.
  const [focusRequest, setFocusRequest] = useState(0);

  useEffect(() => {
    if (focusRequest === 0) return;
    const first = fields.find(name => invalid.has(name));
    if (first) controls.current.get(first)?.focus();
    // Only a new request moves focus; the marks changing as the user types do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  const mark = (name: EnterpriseInquiryField, isInvalid: boolean) =>
    setInvalid(previous => {
      if (previous.has(name) === isInvalid) return previous;
      const next = new Set(previous);
      if (isInvalid) next.add(name);
      else next.delete(name);
      return next;
    });

  const onChange = (event: ChangeEvent<Control>) => {
    const name = event.target.name as EnterpriseInquiryField;
    const { value } = event.target;
    setValues(previous => ({ ...previous, [name]: value }));
    if (!invalid.has(name)) return;
    // The address is checked again as it is typed; a field the API named
    // is taken as answered once it changes (the API checks it again on send).
    mark(name, name === 'email' ? !emailOk(value) : false);
  };

  const onBlur = (event: FocusEvent<Control>) => {
    if (event.target.name !== 'email') return;
    // An untouched empty field is not an error yet: `required` says so on submit.
    const { value } = event.target;
    if (value.trim() !== '') mark('email', !emailOk(value));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (status === 'submitting') return;
    if (!emailOk(values.email)) {
      setInvalid(new Set([...invalid, 'email']));
      setFocusRequest(request => request + 1);
      return;
    }
    setStatus('submitting');
    try {
      await sendEnterpriseInquiry({ ...values, ...fixed });
      setStatus('success');
    } catch (error) {
      const named =
        error instanceof EnterpriseInquiryError
          ? fields.filter(name => error.fields.includes(name))
          : [];
      if (named.length === 0) {
        setFailure(serverFailure(error));
        setStatus('error');
        return;
      }
      setInvalid(new Set(named));
      setStatus('idle');
      setFocusRequest(request => request + 1);
    }
  };

  const inputId = (name: EnterpriseInquiryField) => `${baseId}-${name}`;
  const errorId = (name: EnterpriseInquiryField) => `${baseId}-${name}-error`;

  return {
    values,
    status,
    /** Why the last send failed, while `status` is 'error'. */
    failure,
    submit,
    inputId,
    errorId,
    /** The message under a field, or null while it is fine. */
    error: (name: EnterpriseInquiryField): string | null =>
      invalid.has(name) ? t(`errors.${name}`) : null,
    /** What the field's control spreads: value, handlers, limit and error wiring. */
    control: (name: EnterpriseInquiryField) => ({
      id: inputId(name),
      name,
      value: values[name],
      onChange,
      onBlur,
      maxLength: ENTERPRISE_INQUIRY_MAX_LENGTH[name],
      'aria-invalid': invalid.has(name),
      ...(invalid.has(name) ? { 'aria-describedby': errorId(name) } : {}),
      ref: (element: Control | null) => {
        if (element) controls.current.set(name, element);
        else controls.current.delete(name);
      },
    }),
    unsaved: {
      when: status !== 'success' && fields.some(name => values[name] !== ''),
      what: t('unsavedWhat'),
    },
  };
}
