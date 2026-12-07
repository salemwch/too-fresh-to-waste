import { UserRole } from '@foodwaste/shared';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { SKIP_PRO_GUARD_KEY } from '../decorators/skip-pro-guard.decorator';
import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import {
  resolveEstablishmentScope,
  type EstablishmentScopeCaller,
} from '../../establishments/utils/establishment-scope.util';

import { appError } from '../errors';

interface ProGuardRequest {
  user?: EstablishmentScopeCaller;
  query?: Record<string, unknown>;
  params?: Record<string, unknown>;
  body?: unknown;
}

/**
 * A Pro plan in force at `now`: the Pro tier on a paid period that has not
 * ended. The tier alone is not enough: it stays `pro` on a store whose period
 * ended (the scan flips only the status, and may run minutes late) and on one
 * an admin moved back to a trial. A paid period ends at its end instant and a
 * paid store with no end has none to honour, as `storeStopCode` reads them.
 */
const liveProPlan = (now: Date) => ({
  subscriptionTier: 'pro',
  subscriptionStatus: 'paid',
  subscriptionExpiresAt: { $gt: now },
});

/** Every string in a value that may be a string, a list of them, or anything else. */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * The establishments a request names, wherever the guarded routes take them:
 * `?establishmentId=`, `:establishmentId`, and the business-metrics body's
 * `filters.establishmentIds`. Read before any pipe, so raw: anything that is
 * not a string is dropped, and `resolveEstablishmentScope` drops the rest.
 */
function namedEstablishmentIds(request: ProGuardRequest): string[] {
  const body = request.body;
  const filters =
    body !== null && typeof body === 'object' ? (body as { filters?: unknown }).filters : undefined;
  const fromBody =
    filters !== null && typeof filters === 'object'
      ? stringsOf((filters as { establishmentIds?: unknown }).establishmentIds)
      : [];
  return [
    ...stringsOf(request.query?.['establishmentId']),
    ...stringsOf(request.params?.['establishmentId']),
    ...fromBody,
  ];
}

/**
 * Lets a merchant or a location manager in only when every establishment the
 * request reads holds a Pro plan in force (`liveProPlan`); 403
 * PRO_PLAN_REQUIRED otherwise. Staff and consumers pass (the routes' own
 * roles decide for them); `@SkipProGuard()` opts a route out.
 *
 * "The establishments the request reads" is `resolveEstablishmentScope`, the
 * rule the guarded routes scope their figures with: a location manager's
 * assigned point; a merchant's establishments, narrowed to the ones the
 * request names among them. So a merchant with a Pro shop and a Standard one
 * sees the Pro one's figures by naming it, and never the Standard one's,
 * named or folded into a total. It used to read the tier of whichever shop
 * the owner's first match returned, and the tier only.
 */
@Injectable()
export class ProSubscriptionGuard implements CanActivate {
  private readonly logger = new Logger(ProSubscriptionGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_PRO_GUARD_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) {
      return true;
    }

    const request = context.switchToHttp().getRequest<ProGuardRequest>();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException(appError('AUTH_REQUIRED'));
    }

    if (
      user.role === UserRole.ADMIN ||
      user.role === UserRole.MODERATOR ||
      user.role === UserRole.CONSUMER
    ) {
      return true;
    }

    const scope =
      (await resolveEstablishmentScope(
        this.establishmentModel,
        user,
        namedEstablishmentIds(request),
      )) ?? [];
    const pro =
      scope.length === 0
        ? 0
        : await this.establishmentModel.countDocuments({
            _id: { $in: scope.map(id => new Types.ObjectId(id)) },
            ...liveProPlan(new Date()),
          });

    if (scope.length === 0 || pro < scope.length) {
      this.logger.warn(
        `Pro feature access denied for user ${user.userId}: ${pro} of ${scope.length} establishments on a Pro plan in force`,
      );
      throw new ForbiddenException(appError('PRO_PLAN_REQUIRED'));
    }

    return true;
  }
}
