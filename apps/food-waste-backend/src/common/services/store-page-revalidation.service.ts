import { isPublicSlug, STORE_PAGE_REVALIDATE_PATH } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { type AxiosInstance } from 'axios';
import { setTimeout as sleep } from 'node:timers/promises';

/** Waits before the second and third attempt: three calls over about four seconds. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000];

/** Per attempt: the website's route does nothing slow. */
const REQUEST_TIMEOUT_MS = 5_000;

/** What a failed attempt says in the log: a status or an error code, never the request. */
function describeFailure(error: unknown): string {
  if (axios.isAxiosError(error)) {
    return error.response ? `HTTP ${error.response.status}` : (error.code ?? 'no response');
  }
  return error instanceof Error ? error.name : 'unknown error';
}

/** A refusal the same call will meet again (4xx other than 408 and 429). */
function isFinal(error: unknown): boolean {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Tells the website to drop a store's public page at once
 * (`POST <WEB_FRONTEND_URL>/api/revalidate/store`, `{ slug }`, bearer
 * `STORE_PAGE_REVALIDATE_SECRET`), after a write that changes what the page
 * shows: hidden, suspended, rejected, closed, or trading again. Without it the
 * website keeps its copy for up to five minutes (`PUBLIC_STORE_CACHE_SECONDS`),
 * which stays the fallback whenever this call fails or is not configured.
 *
 * Fire-and-forget, after the write committed and after the API's own cached
 * page is deleted (so the website's re-render reads the new state): callers
 * `void` the promise. It never rejects. A failed attempt is retried twice with
 * backoff (a refusal is not); the final failure is logged with the status, never
 * the secret. The HTTP client's own timeout bounds each attempt (CLAUDE.md hard
 * rule 2: no AbortController for a fire-and-forget POST), and a redirect is not
 * followed, since it would turn the POST into a GET that drops nothing.
 */
@Injectable()
export class StorePageRevalidationService {
  private readonly logger = new Logger(StorePageRevalidationService.name);
  private readonly http: AxiosInstance = axios.create({ maxRedirects: 0 });
  private readonly endpoint: string | null;
  private readonly secret: string | null;
  protected retryDelaysMs: readonly number[] = RETRY_DELAYS_MS;
  protected timeoutMs = REQUEST_TIMEOUT_MS;

  constructor(config: ConfigService) {
    const base = config.get<string>('WEB_FRONTEND_URL')?.trim().replace(/\/+$/, '') ?? '';
    const secret = config.get<string>('STORE_PAGE_REVALIDATE_SECRET')?.trim() ?? '';
    this.endpoint = base ? `${base}${STORE_PAGE_REVALIDATE_PATH}` : null;
    this.secret = secret || null;
  }

  /**
   * Asks the website to drop the page at `slug`. Resolves true once the
   * website confirmed, false otherwise (not configured, not a store address,
   * or every attempt failed); never rejects.
   */
  async pageChanged(slug: string | null | undefined): Promise<boolean> {
    if (!slug || !isPublicSlug(slug) || this.endpoint === null || this.secret === null) {
      return false;
    }
    const attempts = this.retryDelaysMs.length + 1;
    let failure = 'not attempted';
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        await sleep(this.retryDelaysMs[attempt - 1] ?? 0);
      }
      try {
        await this.http.post(
          this.endpoint,
          { slug },
          {
            headers: { Authorization: `Bearer ${this.secret}` },
            timeout: this.timeoutMs,
          },
        );
        return true;
      } catch (error) {
        failure = describeFailure(error);
        if (isFinal(error)) {
          break;
        }
      }
    }
    this.logger.warn(
      `The website kept the store page "${slug}" (${failure}); it expires within five minutes`,
    );
    return false;
  }
}
