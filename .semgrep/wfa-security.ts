/* eslint-disable */
// @ts-nocheck
//
// Semgrep rule fixtures for wfa-security.yml
//
// Verify the rules actually match what they claim:
//   docker run --rm -v "${PWD}:/src" -w /src semgrep/semgrep:latest \
//     semgrep --test --config .semgrep/wfa-security.yml .semgrep/wfa-security.ts
//
// `ruleid:` marks the NEXT line as one that MUST be flagged. `ok:` marks it as
// one that must NOT be. A rule that fires on an `ok:` case is worse than no
// rule — it trains people to ignore the gate.
//
// Note: `--test` bypasses the `paths:` filters in the rule file, so rules
// scoped to apps/food-waste-backend still evaluate here. That is why a line
// can carry two `ruleid:` annotations — both rules genuinely fire on it.

import { ValidationPipe } from '@nestjs/common';

// ---------------------------------------------------------------- F1 ------
// Every inline `new ValidationPipe(...)` trips the shared-factory rule. Only
// those without `whitelist: true` additionally trip the whitelist rule.

// ruleid: wfa-validation-pipe-must-use-shared-factory,wfa-validation-pipe-missing-whitelist
const inlinePipe = new ValidationPipe({ transform: true });

// ruleid: wfa-validation-pipe-must-use-shared-factory,wfa-validation-pipe-missing-whitelist
const explicitlyLenient = new ValidationPipe({ transform: true, forbidNonWhitelisted: false });

// Whitelisted, so the whitelist rule stays silent — but it is still an inline
// pipe, so the shared-factory rule must still fire.
// ruleid: wfa-validation-pipe-must-use-shared-factory
const whitelisted = new ValidationPipe({ transform: true, whitelist: true });

// whitelist is set, so only the shared-factory rule fires here
// ruleid: wfa-validation-pipe-must-use-shared-factory
const strict = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

// The sanctioned form: no inline pipe at all, so neither rule fires.
const shared = strictValidation();

// ---------------------------------------------------------------- F2 ------
// The rule anchors on the Math.random() call, gated by the enclosing
// function's name.

class TokenService {
  generatePasswordSuggestion(): string {
    // ruleid: wfa-math-random-for-security-value
    return `pw${Math.floor(Math.random() * 999)}`;
  }

  createResetToken(): string {
    // ruleid: wfa-math-random-for-security-value
    return Math.random().toString(36);
  }

  jitterRetryDelay(): number {
    // Same call, non-security context — the function name is what decides.
    // ok: wfa-math-random-for-security-value
    return Math.random() * 60000;
  }
}

// ---------------------------------------------------------------- F4 ------
// The rule anchors on the `if` whose guard is skipped when the identity
// argument is absent, not on the method signature.

class OrderService {
  async findByIdOptional(order: any, userId?: string, userRole?: string) {
    // ruleid: wfa-authz-guard-skipped-when-identity-absent
    if (userId && userRole !== 'ADMIN') {
      const isCustomer = order.customerId.toString() === userId;
      if (!isCustomer) {
        throw new ForbiddenException('Access denied');
      }
    }
    return order;
  }

  async findByIdRequired(order: any, userId: string, userRole: string) {
    // Identity is required, so the guard cannot be skipped.
    // ok: wfa-authz-guard-skipped-when-identity-absent
    if (userRole !== 'ADMIN') {
      const isCustomer = order.customerId.toString() === userId;
      if (!isCustomer) {
        throw new ForbiddenException('Access denied');
      }
    }
    return order;
  }
}

// ----------------------------------------------------------------- JWT ----

declare const jwt: any;

// ruleid: wfa-jwt-decode-without-verification
const claims = jwt.decode(rawToken);

// ok: wfa-jwt-decode-without-verification
const verified = jwt.verify(rawToken, secret, { algorithms: ['HS256'] });

// --------------------------------------------------- mass assignment ------

declare const userModel: any;
declare const req: any;

// ruleid: wfa-mongoose-update-from-raw-request
await userModel.findByIdAndUpdate(id, req.body);

// ruleid: wfa-mongoose-update-from-raw-request
Object.assign(userDoc, req.body);

// ruleid: wfa-mongoose-update-from-raw-request
const created = new userModel(req.body);

// ok: wfa-mongoose-update-from-raw-request
await userModel.findByIdAndUpdate(id, { firstName: dto.firstName, lastName: dto.lastName });

// ------------------------------------------------- malformed ids -> 500 ------
// An id parameter must be validated (@ObjectIdParam / @ObjectIdQuery), or say
// on the parameter why it is not an ObjectId.

class IdParamsController {
  @Get(':id')
  // ruleid: wfa-route-id-must-be-validated
  plain(@Param('id') id: string) {}

  @Get(':orderId/items')
  async multiLine(
    @Body() dto: unknown,
    // ruleid: wfa-route-id-must-be-validated
    @Param('orderId') orderId: string,
  ) {}

  @Get('list')
  // ruleid: wfa-route-id-must-be-validated
  async list(@Query('establishmentId') establishmentId?: string) {}

  @Get(':id/ok')
  // ok: wfa-route-id-must-be-validated
  validated(@ObjectIdParam('id') id: string) {}

  @Get('ok-list')
  // ok: wfa-route-id-must-be-validated
  validatedQuery(@ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string) {}

  @Get(':slug')
  // ok: wfa-route-id-must-be-validated
  notAnId(@Param('slug') slug: string, @Query('type') type: string) {}

  @Get('place/:placeId')
  // ok: wfa-route-id-must-be-validated
  exempt(
    // nosemgrep: wfa-route-id-must-be-validated -- a Google place id, not an ObjectId
    @Param('placeId') placeId: string,
  ) {}
}

// ------------------------------------- "cleared" secrets that stay ------
// Mongoose drops `undefined` keys from an update, so each of these left the
// field stored (verification token, phone code, pending TOTP secret).

async function clearSecrets(userModel, id) {
  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.findByIdAndUpdate(id, {
    isEmailVerified: true,
    emailVerificationToken: undefined,
  });

  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.findByIdAndUpdate(id, {
    $set: { phoneVerificationCode: undefined, phoneVerificationAttempts: 0 },
  });

  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.updateOne({ _id: id }, { 'mfaSettings.pendingTotpSecret': undefined });

  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.findOneAndUpdate(
    { _id: id },
    { $set: { passwordResetToken: undefined } },
    { new: true },
  );

  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.findByIdAndUpdate(id, {
    $set: { isEmailVerified: true },
    $unset: { emailVerificationToken: 1, emailVerificationExpires: 1 },
  });

  // An explicit null is stored, so it does clear the value.
  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.updateMany({ role: 'consumer' }, { $set: { deletedAt: null } });

  // `undefined` in the filter, not the update, is a different question.
  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.updateOne({ deletedAt: undefined }, { $set: { status: 'active' } });

  // A replacement is stored whole: a dropped key is absent afterwards, so it
  // is cleared (proved on MongoDB 2026-11-03). Not this rule's bug.
  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.replaceOne({ _id: id }, { email: 'a@b.c', emailVerificationToken: undefined });
  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.findOneAndReplace({ _id: id }, { email: 'a@b.c', passwordResetToken: undefined });
}

// The update object built in a variable before the call.
async function clearSecretsBuiltFirst(userModel, id, secret) {
  const literal = { isEmailVerified: true, emailVerificationToken: undefined };
  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.findByIdAndUpdate(id, literal);

  const typed: Record<string, unknown> = { 'mfaSettings.pendingTotpSecret': undefined };
  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.updateOne({ _id: id }, { $set: typed });

  const nested = { $set: { phoneVerificationCode: undefined } };
  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.updateMany({ _id: id }, nested);

  let reassigned;
  reassigned = { passwordResetToken: undefined };
  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.findOneAndUpdate({ _id: id }, reassigned, { new: true });
}

// The old activateMfa shape: a key set to undefined after the object exists.
async function activateMfaOld(userModel, id, secret) {
  const update: Record<string, unknown> = { 'mfaSettings.isEnabled': true };
  update['mfaSettings.pendingTotpSecret'] = undefined;
  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.findByIdAndUpdate(id, { $set: update });
}

async function memberAssignedUndefined(userModel, id) {
  const set = { status: 'active' } as Record<string, unknown>;
  set.emailVerificationToken = undefined;
  // ruleid: wfa-mongoose-update-undefined-is-noop
  await userModel.updateOne({ _id: id }, set);
}

async function builtFirstButCleared(userModel, id, maybe) {
  const update = { isEmailVerified: true };
  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.findByIdAndUpdate(id, { $set: update, $unset: { emailVerificationToken: 1 } });

  const withNull: Record<string, unknown> = { 'mfaSettings.pendingTotpSecret': null };
  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.updateOne({ _id: id }, { $set: withNull });

  // Only undefined at runtime: not seen by the rule (the real-MongoDB specs
  // are the guard).
  const runtime = { passwordResetToken: maybe ? 'x' : undefined };
  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.updateOne({ _id: id }, runtime);

  // undefined built into an object that is used as the filter, not the update.
  const filter = { deletedAt: undefined };
  // ok: wfa-mongoose-update-undefined-is-noop
  await userModel.updateOne(filter, { $set: { status: 'active' } });
}
