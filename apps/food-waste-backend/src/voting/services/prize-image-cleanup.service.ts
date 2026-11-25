import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type { FieldError } from '../../common/errors/validation-errors';
import { fieldErrorsException } from '../../common/errors/validation-errors';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import {
  ownPublicObjectPath,
  publicStorageFromEnv,
  type PublicStorage,
} from '../../common/utils/own-public-storage-url';
import { VotingCycle, type VotingCycleDocument } from '../schemas/voting-cycle.schema';
import {
  PRIZE_IMAGE_FOLDER,
  prizeImageLinks,
  prizeImageObjectPath,
} from '../utils/prize-image-links.util';

/**
 * How old an unused prize picture must be before the sweep deletes it: an
 * admin uploads the picture first and saves the season after, so a newer one
 * may still be on its way into a season. A week, not a day: a season form
 * left open over a weekend or a few days must not lose its picture before it
 * is saved.
 */
export const PRIZE_IMAGE_UNUSED_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** Objects per storage delete call. */
const DELETE_BATCH = 100;

export interface PrizeImageSweepResult {
  deleted: number;
  kept: number;
  failures: number;
  /** Listed objects with no readable date at all: kept, and named in the log. */
  undated: number;
}

/** A prize as a season write sees it: only its picture matters here. */
interface PrizeImageHolder {
  imageUrl?: string | null | undefined;
}

/**
 * Prize pictures no season holds any more are deleted from our public
 * storage. Only our own objects under `prizes/` (`prizeImageObjectPath`):
 * a legacy link elsewhere or another public object of ours is never touched.
 * A picture any season still holds (a copy made by the roll-over, or the
 * same upload on two prizes) stays.
 *
 * "Holds" is decided by object path (`ownPublicObjectPath`), never by the
 * link's spelling: two links naming one object (`%41` and `A`) are the same
 * picture for the delete after a season write and for the daily sweep alike.
 *
 * Races. Right before each delete batch the seasons are read again, so a
 * season saved while a release or the sweep ran keeps its picture. A window
 * remains: a season write that checked its picture exists
 * (`assertStillStored`) and commits after that last read, but before the
 * delete lands. It needs a picture dropped by one season (or older than a
 * week) put on another in the same instant. The existence check is the
 * backstop for every later save: a link whose object is gone is refused, and
 * the admin is told to upload the picture again.
 */
@Injectable()
export class PrizeImageCleanupService {
  private readonly logger = new Logger(PrizeImageCleanupService.name);

  constructor(
    @InjectModel(VotingCycle.name)
    private readonly cycleModel: Model<VotingCycleDocument>,
    private readonly storage: SupabaseStorageService,
  ) {}

  /**
   * Refuses a season's prize pictures that are new to it, ours, and no longer
   * in our storage (swept or deleted): 400 `VALIDATION_FAILED` with
   * `prizes.<i>.imageUrl` / `VOTING_PRIZE_IMAGE_GONE`. A link the season
   * already holds (`stored`) is not asked about, whatever its object's state,
   * and a link that is not ours is `assertPrizeImageLinks`'s to refuse. A
   * storage that cannot answer throws STORAGE_UNAVAILABLE and nothing is saved.
   */
  async assertStillStored(
    prizes: readonly PrizeImageHolder[],
    stored: readonly PrizeImageHolder[] = [],
  ): Promise<void> {
    const storage = publicStorageFromEnv();
    const kept = new Set(prizeImageLinks(stored));
    const refused: FieldError[] = [];
    for (const [i, prize] of prizes.entries()) {
      const link = prize.imageUrl;
      if (typeof link !== 'string' || kept.has(link)) {
        continue;
      }
      const path = ownPublicObjectPath(link, storage);
      if (path !== null && !(await this.storage.publicObjectExists(path))) {
        refused.push({ field: `prizes.${i}.imageUrl`, code: 'VOTING_PRIZE_IMAGE_GONE' });
      }
    }
    if (refused.length > 0) {
      throw fieldErrorsException(refused);
    }
  }

  /**
   * Called after a season write committed, with the picture links it dropped
   * (replaced, removed, or the season deleted). Deletes each one no season
   * holds now. Never throws: a failed delete is logged and left to the daily
   * sweep, and the season write stands.
   */
  async releaseUnused(links: readonly string[]): Promise<void> {
    const storage = publicStorageFromEnv();
    const paths = new Set<string>();
    for (const link of links) {
      const path = prizeImageObjectPath(link, storage);
      if (path !== null) {
        paths.add(path);
      }
    }
    if (paths.size === 0) {
      return;
    }
    try {
      const { deleted, failures } = await this.deleteUnheld([...paths], storage);
      if (deleted > 0) {
        this.logger.log(`Deleted ${deleted} prize picture(s) no season holds`);
      }
      if (failures > 0) {
        this.logger.warn(
          `Could not delete ${failures} dropped prize picture(s), the daily sweep tries again`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Could not delete ${paths.size} dropped prize picture(s), the daily sweep tries again: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Deletes every object under `prizes/` older than
   * `PRIZE_IMAGE_UNUSED_GRACE_MS` (a week) that no season holds: pictures
   * uploaded and never saved, and any a failed `releaseUnused` left behind.
   * An object is dated by `created_at`, then `updated_at`, then
   * `last_accessed_at`; one with none of them readable is kept and counted
   * (`undated`). The seasons are read after the listing, before each delete
   * batch. Does nothing while our storage is not configured.
   */
  async sweep(now: Date = new Date()): Promise<PrizeImageSweepResult> {
    const storage = publicStorageFromEnv();
    if (storage === null) {
      return { deleted: 0, kept: 0, failures: 0, undated: 0 };
    }
    const objects = await this.storage.listPublicObjects(PRIZE_IMAGE_FOLDER);
    const cutoff = now.getTime() - PRIZE_IMAGE_UNUSED_GRACE_MS;
    let undated = 0;
    const old: string[] = [];
    for (const object of objects) {
      const dated = object.createdAt ?? object.updatedAt ?? object.lastAccessedAt;
      if (dated === null) {
        undated += 1;
      } else if (dated.getTime() < cutoff) {
        old.push(object.path);
      }
    }

    const { deleted, failures } = await this.deleteUnheld(old, storage);
    return { deleted, kept: objects.length - deleted - failures, failures, undated };
  }

  /**
   * Deletes `paths` in batches, each batch first filtered against the object
   * paths every season holds, read right before it. A failed delete counts
   * its batch as failures and moves on; a failed season read throws.
   */
  private async deleteUnheld(
    paths: readonly string[],
    storage: PublicStorage | null,
  ): Promise<{ deleted: number; failures: number }> {
    let deleted = 0;
    let failures = 0;
    for (let i = 0; i < paths.length; i += DELETE_BATCH) {
      const held = await this.heldPaths(storage);
      const batch = paths.slice(i, i + DELETE_BATCH).filter(path => !held.has(path));
      if (batch.length === 0) {
        continue;
      }
      try {
        await this.storage.deleteFiles(batch);
        deleted += batch.length;
      } catch (error) {
        failures += batch.length;
        this.logger.warn(`Prize picture delete failed: ${(error as Error).message}`);
      }
    }
    return { deleted, failures };
  }

  /** The object path of every picture of ours any season holds. */
  private async heldPaths(storage: PublicStorage | null): Promise<Set<string>> {
    const held = new Set<string>();
    for (const link of await this.cycleModel.distinct<string>('prizes.imageUrl').exec()) {
      const path = ownPublicObjectPath(link, storage);
      if (path !== null) {
        held.add(path);
      }
    }
    return held;
  }
}
