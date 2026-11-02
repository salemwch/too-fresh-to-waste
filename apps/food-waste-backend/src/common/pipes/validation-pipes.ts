import { ValidationPipe } from '@nestjs/common';

/**
 * Shared parameter-level ValidationPipe factories.
 *
 * @rationale A pipe passed to `@Body()` / `@Query()` / `@Param()` runs **after**
 * the global pipe configured in `main.ts`, on the global pipe's output; the
 * two do not merge. So every `@Transform` on such a parameter runs twice and
 * must give the same answer on its own output
 * (`test/security/transform-idempotence.spec.ts`; booleans use
 * `@QueryBoolean()`), and a route-level pipe with looser options than the
 * global one loosens nothing (`lenientValidation()`: open question 46 in
 * `.claude/work/notification-engine-favourite-back.md`). An inline
 * `new ValidationPipe(...)` still reads as if it set that route's rules, which
 * is why every one comes from here.
 *
 * Every parameter-level pipe in this codebase must come from this file, so the
 * configuration cannot drift route by route. Enforced by the Semgrep rule
 * `nestjs-parameter-validation-pipe-must-be-shared`.
 *
 * If a route genuinely needs different options, add a named factory here with
 * the reason — do not inline a `new ValidationPipe(...)` at the call site.
 */

/**
 * The default for parameter-level validation: unknown properties are stripped
 * **and** rejected with 400. Matches the global pipe in `main.ts`.
 *
 * Use for every `@Body()` and for `@Query()` where clients are expected to
 * send only documented parameters.
 */
export const strictValidation = (): ValidationPipe =>
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });

/**
 * Strips unknown properties without rejecting the request.
 *
 * Use only where an extra query parameter must not fail the call — public
 * endpoints that third-party clients, link shorteners, or analytics tooling
 * may decorate with their own parameters (`utm_*`, cache-busters). Unknown
 * values are still removed before they reach the DTO, so this is a
 * usability concession, not a security one.
 */
export const lenientValidation = (): ValidationPipe =>
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: false,
  });
