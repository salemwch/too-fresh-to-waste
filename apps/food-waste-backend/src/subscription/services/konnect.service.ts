import { Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { perfLog, perfStart } from '../../common/utils/perf-log.util';

import { appError } from '../../common/errors';
const KONNECT_TIMEOUT_MS = 8_000;

export interface KonnectInitPaymentParams {
  amount: number;
  firstName: string;
  /** Optional since sign-up asks for the first name only; sent only when non-empty. */
  lastName?: string;
  email: string;
  orderId: string;
  description: string;
}

export interface KonnectPaymentOverrides {
  successUrl?: string;
  failUrl?: string;
  webhook?: string;
  lifespan?: number;
  addPaymentFeesToAmount?: boolean;
}

export interface KonnectPaymentResponse {
  payUrl: string;
  paymentRef: string;
}

export interface KonnectPaymentDetails {
  payment: {
    id: string;
    amount: number;
    status: string;
    failedReason?: string;
    transactions?: Array<{
      id: string;
      type: string;
      amount: number;
    }>;
  };
}

export function toMillimes(tndAmount: number): number {
  if (!Number.isFinite(tndAmount) || tndAmount < 0) {
    throw new Error(`Invalid TND amount: ${tndAmount}`);
  }
  return Math.round(tndAmount * 1000);
}

export function fromMillimes(millimes: number): number {
  if (!Number.isInteger(millimes) || millimes < 0) {
    throw new Error(`Invalid millimes amount: ${millimes}`);
  }
  return millimes / 1000;
}

@Injectable()
export class KonnectService implements OnModuleInit {
  private readonly logger = new Logger(KonnectService.name);
  private readonly apiKey: string;
  private readonly walletId: string;
  private readonly apiUrl: string;
  private readonly successUrl: string;
  private readonly failUrl: string;

  constructor(protected readonly configService: ConfigService) {
    this.apiKey = this.configService.get<string>('KONNECT_API_KEY', '');
    this.walletId = this.configService.get<string>('KONNECT_WALLET_ID', '');
    this.apiUrl = this.configService.get<string>(
      'KONNECT_API_URL',
      'https://api.preprod.konnect.network/api/v2',
    );
    this.successUrl = this.configService.get<string>(
      'KONNECT_SUBSCRIPTION_SUCCESS_URL',
      'http://localhost:3001/merchant/subscription/success',
    );
    this.failUrl = this.configService.get<string>(
      'KONNECT_SUBSCRIPTION_FAIL_URL',
      'http://localhost:3001/merchant/subscription/failed',
    );
  }

  /**
   * Says whether the key is configured, never any part of it: twelve of its
   * characters in every boot log narrowed a guess and outlived any rotation.
   */
  onModuleInit() {
    this.logger.log(
      `Konnect config — apiKey: ${this.apiKey ? 'set' : '(empty)'}, walletId: ${this.walletId || '(empty)'}, apiUrl: ${this.apiUrl}`,
    );
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.walletId);
  }

  async initPayment(
    params: KonnectInitPaymentParams,
    overrides?: KonnectPaymentOverrides,
  ): Promise<KonnectPaymentResponse> {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException(appError('PAYMENT_UNAVAILABLE'));
    }

    const body = {
      receiverWalletId: this.walletId,
      amount: params.amount,
      token: 'TND',
      type: 'immediate',
      description: params.description,
      acceptedPaymentMethods: ['bank_card', 'e-DINAR'],
      lifespan: overrides?.lifespan ?? 30,
      checkoutForm: true,
      addPaymentFeesToAmount: overrides?.addPaymentFeesToAmount ?? true,
      firstName: params.firstName,
      ...(params.lastName ? { lastName: params.lastName } : {}),
      email: params.email,
      orderId: params.orderId,
      silentWebhook: true,
      webhook:
        overrides?.webhook ??
        this.configService.get<string>(
          'KONNECT_WEBHOOK_URL',
          'http://localhost:3000/api/v1/subscriptions/webhook/konnect',
        ),
      successUrl: overrides?.successUrl ?? this.successUrl,
      failUrl: overrides?.failUrl ?? this.failUrl,
      theme: 'light',
    };

    const t0 = perfStart();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), KONNECT_TIMEOUT_MS);

      const response = await fetch(`${this.apiUrl}/payments/init-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);

      perfLog(m => this.logger.log(m), 'Konnect HTTP response', t0, `status=${response.status}`);

      if (!response.ok) {
        const errorText = await response.text();
        this.logger.error(`Konnect init-payment failed: ${response.status} — ${errorText}`);
        throw new ServiceUnavailableException(appError('PAYMENT_FAILED'));
      }

      const data = (await response.json()) as KonnectPaymentResponse;
      perfLog(
        m => this.logger.log(m),
        'Konnect total (incl. body parse)',
        t0,
        `ref=${data.paymentRef}`,
      );
      return data;
    } catch (error) {
      const elapsed = (performance.now() - t0).toFixed(0);
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      if ((error as Error).name === 'AbortError') {
        this.logger.error(
          `[PERF] Konnect TIMEOUT after ${elapsed}ms (limit=${KONNECT_TIMEOUT_MS}ms)`,
        );
        throw new ServiceUnavailableException(appError('TIMEOUT'));
      }
      this.logger.error(`Konnect API error after ${elapsed}ms: ${(error as Error).message}`);
      throw new ServiceUnavailableException(appError('PAYMENT_UNAVAILABLE'));
    }
  }

  async getPaymentDetails(paymentId: string): Promise<KonnectPaymentDetails> {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException(appError('PAYMENT_UNAVAILABLE'));
    }

    // One path segment, whatever the caller passes: encoded, so `/`, `?` and
    // `#` stay inside it, and never a dot segment, which encoding leaves as
    // it is and the URL parser would resolve to another Konnect path.
    const segment = encodeURIComponent(paymentId);
    if (segment === '' || segment === '.' || segment === '..') {
      throw new ServiceUnavailableException(appError('PAYMENT_VERIFY_FAILED'));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), KONNECT_TIMEOUT_MS);

    const response = await fetch(`${this.apiUrl}/payments/${segment}`, {
      method: 'GET',
      headers: {
        'x-api-key': this.apiKey,
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!response.ok) {
      const errorText = await response.text();
      this.logger.error(`Konnect get-payment failed: ${response.status} — ${errorText}`);
      throw new ServiceUnavailableException(appError('PAYMENT_VERIFY_FAILED'));
    }

    return (await response.json()) as KonnectPaymentDetails;
  }
}
