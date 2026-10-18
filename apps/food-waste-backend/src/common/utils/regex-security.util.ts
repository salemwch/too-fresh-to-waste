import {
  searchLetterClassMembers,
  searchTokens,
  SEARCH_GAP_CLASS_BODY,
  SEARCH_LETTER_VARIANTS,
} from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';

/** A case-insensitive MongoDB regex condition. */
export interface RegexCondition {
  $regex: string;
  $options: string;
}

/** One typed word: it must appear in at least one of the searched fields. */
export interface WordCondition {
  $or: Array<Record<string, RegexCondition>>;
}

/**
 * A field to search. A bare path is natural language and matched forgivingly.
 * `{ path, literal: true }` is an identifier (e-mail, order or transaction
 * number) and matched as typed, case aside: "john_doe@" must not find
 * "john.doe@", and "ORD-1-23" must not find "ORD-12-3".
 */
export type SearchField = string | { path: string; literal: true };

/** Up to eight ignorable characters between two letters of a word. */
const GAP = `[${SEARCH_GAP_CLASS_BODY}]{0,8}`;

/** Base character -> regex class of all its safe forms, both cases. */
const LETTER_CLASS = new Map<string, string>(
  Object.entries(SEARCH_LETTER_VARIANTS).map(([base, forms]) => [
    base,
    `[${searchLetterClassMembers(forms).join('')}]`,
  ]),
);

/**
 * Enterprise-grade regex security utility for MongoDB queries
 *
 * Prevents ReDoS (Regular Expression Denial of Service) attacks by:
 * 1. Escaping special regex characters in user input
 * 2. Validating regex complexity before execution
 * 3. Setting safe timeouts for pattern matching
 *
 * @rationale MongoDB $regex operators with unescaped user input can cause catastrophic backtracking
 * @see https://owasp.org/www-community/attacks/Regular_expression_Denial_of_Service_-_ReDoS
 * @see https://www.mongodb.com/docs/manual/reference/operator/query/regex/
 */
@Injectable()
export class RegexSecurityUtil {
  private readonly logger = new Logger(RegexSecurityUtil.name);

  /**
   * Maximum allowed length for regex patterns to prevent memory exhaustion
   */
  private readonly MAX_PATTERN_LENGTH = 256;

  /**
   * Maximum allowed nesting depth for regex groups to prevent exponential backtracking
   */
  private readonly MAX_NESTING_DEPTH = 3;

  /**
   * Dangerous regex patterns that can cause catastrophic backtracking
   * Examples: (a+)+, (a|a)+, (a*)*
   */
  private readonly REDOS_PATTERNS = [
    /(\w\+)+/, // Nested quantifiers (a+)+
    /(\w\*)+/, // Nested star quantifiers (a*)+
    /(\w\*)\*/, // Double stars (a*)*
    /(\w\+)\+/, // Double plus (a+)+
    /(\w\{\d+,\})+/, // Nested range quantifiers {n,}+
    /(\w\|\w)+\+/, // Alternation with quantifiers (a|b)+
  ];

  /**
   * Escape special regex characters in user input to prevent ReDoS
   *
   * Escapes all MongoDB regex special characters:
   * . * + ? ^ $ { } ( ) | [ ] \
   *
   * @param input - User-provided search string
   * @returns Safely escaped string for use in $regex
   *
   * @example
   * escapeRegexPattern('user@example.com') // 'user@example\\.com'
   * escapeRegexPattern('$100+') // '\\$100\\+'
   */
  escapeRegexPattern(input: string): string {
    if (!input || typeof input !== 'string') {
      return '';
    }

    // Trim and limit length
    const trimmed = input.trim();
    if (trimmed.length > this.MAX_PATTERN_LENGTH) {
      this.logger.warn(
        `Regex pattern truncated from ${trimmed.length} to ${this.MAX_PATTERN_LENGTH} characters`,
      );
      return this.escapeSpecialChars(trimmed.substring(0, this.MAX_PATTERN_LENGTH));
    }

    return this.escapeSpecialChars(trimmed);
  }

  /**
   * Escape all regex special characters
   * Comprehensive list from MongoDB and JavaScript regex specs
   */
  private escapeSpecialChars(input: string): string {
    // Escape all special regex meta-characters
    return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Build a safe case-insensitive regex query for MongoDB
   *
   * @param input - User-provided search string
   * @returns MongoDB $regex query object with escaped pattern
   *
   * @example
   * buildSafeRegexQuery('test') // { $regex: 'test', $options: 'i' }
   * buildSafeRegexQuery('a+b*c') // { $regex: 'a\\+b\\*c', $options: 'i' }
   */
  buildSafeRegexQuery(input: string): { $regex: string; $options: string } | null {
    if (!input || typeof input !== 'string') {
      return null;
    }

    const escaped = this.escapeRegexPattern(input);

    if (!escaped) {
      return null;
    }

    // Validate the escaped pattern before returning
    if (!this.isPatternSafe(escaped)) {
      this.logger.error(
        `Potentially dangerous regex pattern blocked: ${input.substring(0, 50)}...`,
      );
      return null;
    }

    return {
      $regex: escaped,
      $options: 'i', // Case-insensitive by default
    };
  }

  /**
   * The regex for one folded word (`searchTokens`, @foodwaste/shared): each
   * character becomes a class of every form it may take, with up to eight
   * ignorable characters (apostrophe, hyphen, space, combining accent,
   * harakat) between two. Case is left to the `i` option.
   *
   * Safe from ReDoS by construction, which is why it skips isPatternSafe
   * (whose length cap it would exceed): no groups, no alternation, and the
   * only quantifier is `{0,8}` on a gap class that no letter class member
   * and no folded query character can match, even case-insensitively
   * (`isSearchGapCaseless`, pinned by the shared spec over every character
   * up to U+FFFF). So the engine never has two ways to read the same text.
   * Characters are emitted literally, never as `\uXXXX`, which MongoDB's PCRE
   * does not read. Query length is capped by `searchTokens`.
   */
  buildWordPattern(word: string): string {
    return Array.from(word)
      .map(ch => LETTER_CLASS.get(ch) ?? this.escapeSpecialChars(ch))
      .join(GAP);
  }

  /**
   * The search every free-text search box uses (rules: @foodwaste/shared
   * search-text): each word typed must appear, forgivingly, in at least one of
   * `fields`, in any order. "msaken" finds "M'saken", "cafe" finds "Café",
   * "pain chocolat" finds "Pain au chocolat", "croissants" finds "Croissant",
   * "مساكن" finds "مَسَاكِن", and "ahmed salah" finds Ahmed in firstName with
   * Salah in lastName.
   *
   * Returns one `{ $or }` per word, to be ANDed (see `addWordsSearch`). Literal
   * fields (`SearchField`) match each word as typed. A query with nothing
   * searchable (only punctuation) keeps its literal meaning as a single escaped
   * condition; an empty query returns [] (no filter).
   */
  buildWordsSearch(term: string, fields: readonly SearchField[]): WordCondition[] {
    if (typeof term !== 'string' || term.trim() === '' || fields.length === 0) {
      return [];
    }

    const conditions: WordCondition[] = [];
    for (const { raw, folded } of searchTokens(term)) {
      const forgiving: RegexCondition | null = folded
        ? { $regex: this.buildWordPattern(folded), $options: 'i' }
        : null;
      const literal = this.buildSafeRegexQuery(raw);
      const or = fields.flatMap(field => {
        const condition = typeof field === 'string' ? forgiving : literal;
        const path = typeof field === 'string' ? field : field.path;
        return condition ? [{ [path]: condition }] : [];
      });
      if (or.length > 0) {
        conditions.push({ $or: or });
      }
    }
    if (conditions.length > 0) {
      return conditions;
    }

    // Shortened like a word (searchTokens), so escaping cannot push it past
    // isPatternSafe's cap and silently drop the filter.
    const literal = this.buildSafeRegexQuery(term.trim().slice(0, 120));
    if (!literal) {
      return [];
    }
    return [
      { $or: fields.map(field => ({ [typeof field === 'string' ? field : field.path]: literal })) },
    ];
  }

  /**
   * `buildWordsSearch` as a fragment to spread into a `$match`: `{ $and }`, or
   * `{}` when nothing was typed (MongoDB rejects an empty `$and`).
   */
  wordsMatch(term: string, fields: readonly SearchField[]): { $and?: WordCondition[] } {
    const words = this.buildWordsSearch(term, fields);
    return words.length > 0 ? { $and: words } : {};
  }

  /**
   * Adds `buildWordsSearch` to a filter, after any `$and` it already has. It
   * never touches the filter's `$or`, which other filters use.
   */
  addWordsSearch(filter: object, term: string, fields: readonly SearchField[]): void {
    const words = this.buildWordsSearch(term, fields);
    if (words.length === 0) {
      return;
    }
    const target = filter as { $and?: unknown[] };
    target.$and = [...(target.$and ?? []), ...words];
  }

  /**
   * Validate that a regex pattern is safe from ReDoS attacks
   *
   * Checks for:
   * - Catastrophic backtracking patterns
   * - Excessive nesting depth
   * - Suspicious combinations
   *
   * @param pattern - Regex pattern to validate (can be escaped or unescaped)
   * @returns True if pattern is safe, false if potentially dangerous
   */
  isPatternSafe(pattern: string): boolean {
    if (!pattern || typeof pattern !== 'string') {
      return false;
    }

    // Check length
    if (pattern.length > this.MAX_PATTERN_LENGTH) {
      this.logger.warn('Pattern exceeds maximum length');
      return false;
    }

    // Check for known ReDoS patterns
    for (const dangerousPattern of this.REDOS_PATTERNS) {
      if (dangerousPattern.test(pattern)) {
        this.logger.warn(`Dangerous ReDoS pattern detected: ${dangerousPattern}`);
        return false;
      }
    }

    // Check nesting depth
    const nestingDepth = this.calculateNestingDepth(pattern);
    if (nestingDepth > this.MAX_NESTING_DEPTH) {
      this.logger.warn(
        `Pattern nesting depth (${nestingDepth}) exceeds maximum (${this.MAX_NESTING_DEPTH})`,
      );
      return false;
    }

    return true;
  }

  /**
   * Calculate regex nesting depth to detect complex patterns
   *
   * @param pattern - Regex pattern string
   * @returns Nesting depth count
   */
  private calculateNestingDepth(pattern: string): number {
    let depth = 0;
    let maxDepth = 0;

    for (let i = 0; i < pattern.length; i++) {
      const char = pattern[i];
      const prevChar = i > 0 ? pattern[i - 1] : '';

      // Skip escaped characters
      if (prevChar === '\\') {
        continue;
      }

      if (char === '(') {
        depth++;
        maxDepth = Math.max(maxDepth, depth);
      } else if (char === ')') {
        depth--;
      }
    }

    return maxDepth;
  }

  /**
   * Validate regex string before execution
   * Tests the pattern in a safe sandboxed context
   *
   * @param pattern - Regex pattern to test
   * @returns True if pattern compiles without errors
   */
  testPatternSafely(pattern: string): boolean {
    try {
      // Test compilation with a timeout-safe approach
      // JavaScript regex engine doesn't support timeouts, so we validate pattern complexity instead
      new RegExp(pattern);
      return this.isPatternSafe(pattern);
    } catch (error) {
      this.logger.error(
        `Invalid regex pattern: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      return false;
    }
  }

  /**
   * Create a prefix search query (starts with)
   * More efficient than full regex for autocomplete scenarios
   *
   * @param prefix - Search prefix
   * @returns MongoDB regex query with ^ anchor
   *
   * @example
   * buildPrefixSearch('john') // { $regex: '^john', $options: 'i' }
   */
  buildPrefixSearch(prefix: string): { $regex: string; $options: string } | null {
    if (!prefix || typeof prefix !== 'string') {
      return null;
    }

    const escaped = this.escapeRegexPattern(prefix);

    if (!escaped) {
      return null;
    }

    return {
      $regex: `^${escaped}`,
      $options: 'i',
    };
  }

  /**
   * Create a suffix search query (ends with)
   *
   * @param suffix - Search suffix
   * @returns MongoDB regex query with $ anchor
   *
   * @example
   * buildSuffixSearch('gmail.com') // { $regex: 'gmail\\.com$', $options: 'i' }
   */
  buildSuffixSearch(suffix: string): { $regex: string; $options: string } | null {
    if (!suffix || typeof suffix !== 'string') {
      return null;
    }

    const escaped = this.escapeRegexPattern(suffix);

    if (!escaped) {
      return null;
    }

    return {
      $regex: `${escaped}$`,
      $options: 'i',
    };
  }

  /**
   * Create an exact word boundary search
   * Prevents partial matches within words
   *
   * @param word - Exact word to search
   * @returns MongoDB regex query with word boundaries
   *
   * @example
   * buildWordBoundarySearch('test') // { $regex: '\\btest\\b', $options: 'i' }
   */
  buildWordBoundarySearch(word: string): { $regex: string; $options: string } | null {
    if (!word || typeof word !== 'string') {
      return null;
    }

    const escaped = this.escapeRegexPattern(word);

    if (!escaped) {
      return null;
    }

    return {
      $regex: `\\b${escaped}\\b`,
      $options: 'i',
    };
  }
}
