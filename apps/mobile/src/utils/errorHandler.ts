import i18n from '@/i18n';

import { Logger } from './logger';
import { networkErrorBus } from './networkErrorBus';
import { showErrorToast } from './toast';

export enum ErrorType {
  NETWORK = 'NETWORK',
  AUTHENTICATION = 'AUTHENTICATION',
  VALIDATION = 'VALIDATION',
  PERMISSION = 'PERMISSION',
  NOT_FOUND = 'NOT_FOUND',
  SERVER_ERROR = 'SERVER_ERROR',
  CLIENT_ERROR = 'CLIENT_ERROR',
  UNKNOWN = 'UNKNOWN',
}

export interface AppError {
  type: ErrorType;
  message: string;
  code?: string | number;
  originalError?: Error;
  context?: Record<string, unknown>;
  timestamp: Date;
  shouldReport?: boolean;
  shouldShowToUser?: boolean;
  validationErrors?: Record<string, string>;
  // Backend field-specific error metadata
  field?: string; // Field name for inline validation errors (e.g., 'email', 'password')
  errorCode?: string; // Backend error code (e.g. 'INVALID_CREDENTIALS', 'EMAIL_NOT_VERIFIED')
  // Account lockout metadata
  isAccountLocked?: boolean; // True if this is an account lockout error
  blockedUntil?: string | Date; // Timestamp when account will be unlocked
}

interface ErrorWithMessage {
  message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

const isErrorWithMessage = (error: unknown): error is ErrorWithMessage =>
  (error instanceof Error && error.message !== '') ||
  (isRecord(error) && typeof error['message'] === 'string' && error['message'] !== '');

export const isAppError = (error: unknown): error is AppError =>
  isRecord(error) &&
  'type' in error &&
  'timestamp' in error &&
  typeof error['message'] === 'string';

export const getErrorMessage = (
  error: unknown,
  fallback = i18n.t('errors.byType.unknown.message'),
): string => {
  if (typeof error === 'string' && error !== '') {
    return error;
  }

  if (isErrorWithMessage(error)) {
    return error.message;
  }

  return fallback;
};

/**
 * Where each type's title and message live (`errors.byType.<key>`). A Record,
 * so a new ErrorType does not compile without an entry here; the copy itself
 * is checked at runtime, in every locale, by errorHandler.messages.test.ts.
 */
const COPY_KEY: Readonly<Record<ErrorType, string>> = {
  [ErrorType.NETWORK]: 'network',
  [ErrorType.AUTHENTICATION]: 'authentication',
  [ErrorType.VALIDATION]: 'validation',
  [ErrorType.PERMISSION]: 'permission',
  [ErrorType.NOT_FOUND]: 'notFound',
  [ErrorType.SERVER_ERROR]: 'serverError',
  [ErrorType.CLIENT_ERROR]: 'clientError',
  [ErrorType.UNKNOWN]: 'unknown',
};

/** What the banner shows; RootNavigator translates it when it renders. */
export const NETWORK_BANNER_KEY = `errors.byType.${COPY_KEY[ErrorType.NETWORK]}.message`;

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error type: ${String(value)}`);
};

/**
 * What services/apiClient rejects with for a request the server never answered
 * (no connection, a timeout, refused) or answered with a 5xx: `categorizeError`'s
 * plain object, not an Error. Every other failure (4xx, 401) is the raw
 * AxiosError. Its message is user copy in the user's language, so it can never
 * be classified by its words.
 */
interface CategorizedApiError {
  category: string;
  message: string;
  originalError?: unknown;
}

const isCategorizedApiError = (error: unknown): error is CategorizedApiError =>
  isRecord(error) &&
  typeof error['category'] === 'string' &&
  typeof error['message'] === 'string' &&
  typeof error['shouldShowOfflineBanner'] === 'boolean';

/**
 * The error and what it wraps, outermost first: a service's Error keeps what
 * apiClient rejected as `cause` (toServiceError), and categorizeError's object
 * keeps the AxiosError as `originalError`. Bounded, and a cycle stops it.
 */
const errorChain = (error: unknown): Record<string, unknown>[] => {
  const chain: Record<string, unknown>[] = [];
  let current: unknown = error;
  while (isRecord(current) && chain.length < 5 && !chain.includes(current)) {
    chain.push(current);
    current = current['cause'] ?? current['originalError'];
  }
  return chain;
};

/** The HTTP status anywhere in the chain: an Axios response, or a service's `httpStatus`. */
const httpStatusIn = (chain: readonly Record<string, unknown>[]): number | undefined => {
  for (const link of chain) {
    const response = link['response'];
    if (isRecord(response) && typeof response['status'] === 'number') return response['status'];
    if (typeof link['httpStatus'] === 'number') return link['httpStatus'];
  }
  return undefined;
};

const firstErrorIn = (chain: readonly unknown[]): Error | undefined => {
  for (const link of chain) {
    if (link instanceof Error) return link;
  }
  return undefined;
};

/**
 * The Error a failure is logged as: the one handed in, or the first Error in
 * its chain (categorizeError's object, which apiClient rejects with for no
 * reply or a 5xx, is not an Error; its AxiosError is).
 *
 * The query and mutation caches log a failure, then hand it to ErrorHandler,
 * which logs it again. Both go through this, so both reports carry the same
 * object and Sentry's Dedupe integration keeps one event. A query that rejected
 * with the categorized object was two events: the plain object, then its
 * AxiosError.
 */
export const reportableError = (error: unknown): Error | undefined =>
  error instanceof Error ? error : firstErrorIn(errorChain(error));

/** The transport code (ECONNABORTED, ERR_NETWORK...) of the AxiosError in the chain. */
const transportCodeIn = (chain: readonly Record<string, unknown>[]): string | undefined => {
  const axiosError = chain.find(link => link['isAxiosError'] === true);
  const code = axiosError?.['code'];
  return typeof code === 'string' ? code : undefined;
};

const typeForStatus = (status: number): ErrorType => {
  if (status === 401) return ErrorType.AUTHENTICATION;
  if (status === 403) return ErrorType.PERMISSION;
  if (status === 404) return ErrorType.NOT_FOUND;
  if (status === 422) return ErrorType.VALIDATION;
  if (status >= 500) return ErrorType.SERVER_ERROR;
  if (status >= 400) return ErrorType.CLIENT_ERROR;
  return ErrorType.UNKNOWN;
};

const typeForCategorized = (error: CategorizedApiError, status: number | undefined): ErrorType => {
  // categorizeError files 5xx under NETWORK_ERROR so the session survives, but
  // "check your internet connection" is the wrong thing to tell the user.
  if (status !== undefined && status >= 500) return ErrorType.SERVER_ERROR;
  if (error.category === 'NETWORK_ERROR') return ErrorType.NETWORK;
  if (error.category === 'AUTH_FAILURE') return ErrorType.AUTHENTICATION;
  return status !== undefined ? typeForStatus(status) : ErrorType.UNKNOWN;
};

/** Only for an error with no status and no category: an Error thrown in the app. */
const typeForWords = (text: string): ErrorType => {
  const message = text.toLowerCase();

  if (message.includes('network') || message.includes('fetch')) {
    return ErrorType.NETWORK;
  }

  if (message.includes('unauthorized') || message.includes('401')) {
    return ErrorType.AUTHENTICATION;
  }

  if (message.includes('validation') || message.includes('invalid')) {
    return ErrorType.VALIDATION;
  }

  if (message.includes('permission') || message.includes('403')) {
    return ErrorType.PERMISSION;
  }

  if (message.includes('not found') || message.includes('404')) {
    return ErrorType.NOT_FOUND;
  }

  if (message.includes('500') || message.includes('server error')) {
    return ErrorType.SERVER_ERROR;
  }

  if (message.includes('400') || message.includes('bad request')) {
    return ErrorType.CLIENT_ERROR;
  }

  return ErrorType.UNKNOWN;
};

/**
 * What kind of failure this is, in any language: categorizeError's category,
 * then the HTTP status, wherever they sit in the chain. The words of the
 * message are the last resort, for an error that carries neither.
 */
export const classifyError = (error: unknown): ErrorType => {
  if (isAppError(error)) return error.type;
  const chain = errorChain(error);
  const status = httpStatusIn(chain);
  for (const link of chain) {
    if (isCategorizedApiError(link)) return typeForCategorized(link, status);
  }
  if (status !== undefined) return typeForStatus(status);
  return isErrorWithMessage(error) ? typeForWords(error.message) : ErrorType.UNKNOWN;
};

/** The translated message shown for a type of failure. */
export const userMessageFor = (type: ErrorType): string =>
  i18n.t(`errors.byType.${COPY_KEY[type]}.message`);

const TIMEOUT_CODES: ReadonlySet<string> = new Set(['ECONNABORTED', 'ETIMEDOUT', 'TIMEOUT']);

/**
 * The banner copy for a network failure, by cause: a server that is slow or
 * down is not the user's connection, so neither is told to check it.
 */
export const networkBannerKeyFor = (error: Pick<AppError, 'code' | 'errorCode'>): string => {
  const code = error.errorCode ?? (typeof error.code === 'string' ? error.code : undefined);
  if (code !== undefined && TIMEOUT_CODES.has(code)) return 'errors.categorized.timeout';
  if (code === 'ECONNREFUSED') return 'errors.categorized.unreachable';
  return NETWORK_BANNER_KEY;
};

export class ErrorHandler {
  private static errorQueue: AppError[] = [];
  private static isProcessingQueue = false;

  public static createError(
    type: ErrorType,
    message: string,
    options?: Partial<Omit<AppError, 'type' | 'message' | 'timestamp'>>,
  ): AppError {
    return {
      type,
      message,
      timestamp: new Date(),
      shouldReport: true,
      shouldShowToUser: true,
      ...options,
    };
  }

  public static async handle(
    error: Error | AppError,
    context?: Record<string, unknown>,
  ): Promise<void> {
    const appError = this.normalizeError(error, context);

    // Log the error
    this.logError(appError);

    // Add to queue for processing
    this.errorQueue.push(appError);

    // Process the queue
    await this.processErrorQueue();
  }

  private static normalizeError(
    error: Error | AppError,
    context?: Record<string, unknown>,
  ): AppError {
    if (isAppError(error)) {
      return {
        ...error,
        context: { ...error.context, ...context },
      };
    }

    // A status or a category says what happened in any language; the message
    // text is the last resort, for errors that carry neither.
    const raw: unknown = error;
    const chain = errorChain(raw);
    const transportCode = transportCodeIn(chain);

    // The copy shown is chosen by type when shown, in the user's language then.
    // The error handed in is what gets logged when it is an Error: the query
    // cache reports that same object first, so Sentry's dedupe drops the
    // repeat, and a service Error carries the AxiosError as its `cause`.
    // categorizeError's object is not an Error; its AxiosError is logged.
    const originalError = reportableError(raw);
    return this.createError(classifyError(raw), originalError?.message ?? error.message, {
      ...(originalError ? { originalError } : {}),
      ...(transportCode ? { code: transportCode } : {}),
      ...(context ? { context } : {}),
    });
  }

  private static logError(error: AppError): void {
    const context = {
      type: error.type,
      code: error.code,
      context: error.context,
    };

    // ✅ OFFLINE-FIRST: Use appropriate log levels
    // Network errors are expected in mobile apps (poor signal, airplane mode)
    // Don't spam ERROR logs for expected scenarios
    if (error.type === ErrorType.NETWORK) {
      // Network errors are INFO - expected and handled gracefully
      Logger.info(`Handling network error | Context: ${JSON.stringify(context)}`);
    } else if (error.type === ErrorType.VALIDATION || error.type === ErrorType.CLIENT_ERROR) {
      // Validation/client errors are WARN - user input issues
      Logger.warn(error.message, context, error.originalError);
    } else {
      // Server errors, auth errors, unknown errors are ERROR
      Logger.error(error.message, context, error.originalError);
    }
  }

  private static async processErrorQueue(): Promise<void> {
    if (this.isProcessingQueue || this.errorQueue.length === 0) {
      return;
    }

    this.isProcessingQueue = true;

    try {
      const errorsToProcess = [...this.errorQueue];
      this.errorQueue = [];

      for (const error of errorsToProcess) {
        await this.processError(error);
      }
    } finally {
      this.isProcessingQueue = false;

      // Process any new errors that were added during processing
      if (this.errorQueue.length > 0) {
        setTimeout(() => {
          void this.processErrorQueue();
        }, 100);
      }
    }
  }

  private static async processError(error: AppError): Promise<void> {
    // Show user notification if needed
    // ✅ PRODUCTION-SAFE: Always show errors, but use non-intrusive Toast in production
    if (error.shouldShowToUser ?? false) {
      this.showErrorToUser(error);
    }

    // Handle specific error types
    await this.handleSpecificErrorType(error);
  }

  private static showErrorToUser(error: AppError): void {
    // NETWORK errors → non-intrusive top banner (not Alert or Toast). It gets
    // the key, so a language switch while it is up changes it too.
    if (error.type === ErrorType.NETWORK) {
      networkErrorBus.emit(networkBannerKeyFor(error));
      return;
    }

    // AUTH errors are handled by the auth flow (redirect to login).
    // Showing an alert/toast is redundant and bad UX.
    if (error.type === ErrorType.AUTHENTICATION) {
      return;
    }

    // NOT_FOUND on background queries (profile, etc.) — suppress toast,
    // the auth flow handles logout/redirect.
    if (error.type === ErrorType.NOT_FOUND) {
      return;
    }

    // All other errors → non-intrusive Toast (production-safe). Never the raw
    // message: it can be technical, or the backend's.
    showErrorToast(this.getErrorTitle(error.type), userMessageFor(error.type));
  }

  private static getErrorTitle(type: ErrorType): string {
    return i18n.t(`errors.byType.${COPY_KEY[type]}.title`);
  }

  private static async handleSpecificErrorType(error: AppError): Promise<void> {
    switch (error.type) {
      case ErrorType.AUTHENTICATION:
        await this.handleAuthenticationError();
        break;
      case ErrorType.NETWORK:
        await this.processNetworkError(error);
        break;
      case ErrorType.PERMISSION:
        await this.handlePermissionError();
        break;
      case ErrorType.VALIDATION:
      case ErrorType.NOT_FOUND:
      case ErrorType.SERVER_ERROR:
      case ErrorType.CLIENT_ERROR:
      case ErrorType.UNKNOWN:
        break;
      default:
        assertNever(error.type);
    }
  }

  private static handleAuthenticationError(): Promise<void> {
    // Clear user session and redirect to login
    // This would typically involve clearing storage and navigation
    Logger.info('Handling authentication error - user session expired');
    return Promise.resolve();
  }

  private static processNetworkError(error: AppError): Promise<void> {
    // Implement network error handling logic
    // Could include retry mechanism, offline mode, etc.
    Logger.info('Handling network error', { error: error.message });
    return Promise.resolve();
  }

  private static handlePermissionError(): Promise<void> {
    // Handle permission errors
    // Could redirect to appropriate screen or show permission request
    Logger.info('Handling permission error');
    return Promise.resolve();
  }

  // Utility methods for common error scenarios
  public static async handleNetworkError(
    originalError: Error,
    context?: Record<string, unknown>,
  ): Promise<void> {
    const error = this.createError(ErrorType.NETWORK, originalError.message, {
      originalError,
      ...(context ? { context } : {}),
    });
    await this.handle(error);
  }

  public static async handleValidationError(
    message: string,
    context?: Record<string, unknown>,
  ): Promise<void> {
    const error = this.createError(ErrorType.VALIDATION, message, {
      ...(context ? { context } : {}),
      shouldReport: false, // Validation errors usually don't need reporting
    });
    await this.handle(error);
  }

  public static async handleUnknownError(
    originalError: Error,
    context?: Record<string, unknown>,
  ): Promise<void> {
    const error = this.createError(ErrorType.UNKNOWN, originalError.message, {
      originalError,
      ...(context ? { context } : {}),
    });
    await this.handle(error);
  }

  // Global error handler setup
  public static setupGlobalErrorHandler(): void {
    // Handle unhandled promise rejections
    const originalHandler = ErrorUtils.getGlobalHandler();

    ErrorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
      const normalizedError = error instanceof Error ? error : new Error(getErrorMessage(error));

      void this.handle(normalizedError, { isFatal, source: 'globalHandler' }).catch(
        (handlerError: unknown) => {
          const reportedError =
            handlerError instanceof Error ? handlerError : new Error(getErrorMessage(handlerError));

          Logger.error('Failed to process global error', { isFatal }, reportedError);
        },
      );

      originalHandler(error, isFatal);
    });
  }
}

// Initialize global error handling
ErrorHandler.setupGlobalErrorHandler();
