/**
 * The Redis scripts behind a per-account failure limit: a window that counts
 * one account's wrong answers and refuses every answer once it is full. Two
 * limits use them, each under its own key: the two-step code limit
 * (MfaChallengeService) and the re-authentication password limit
 * (ReauthenticationService).
 */

/**
 * Reserves one failure slot for an account before its answer is checked,
 * atomically: -1 when the window already holds the maximum (ARGV[1]; the
 * answer is not checked at all), else the new count. A right answer clears the
 * key; a check that could not run gives its slot back (GIVE_BACK_SCRIPT), so
 * what stays counted is the wrong answers. The window (ARGV[2] seconds) starts
 * with the first slot and is never extended. Reserving before checking keeps
 * concurrent wrong answers from passing the cap.
 */
export const RESERVE_FAILURE_SCRIPT = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count >= tonumber(ARGV[1]) then
  return -1
end
count = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return count
`;

/**
 * Gives back, in one step, a slot reserved for an answer that was not wrong
 * (its check could not run, or its action did not go through) and, when
 * KEYS[2] is given, that answer's used mark, so the same answer can be sent
 * again.
 */
export const GIVE_BACK_SCRIPT = `
local count = redis.call('DECR', KEYS[1])
if count <= 0 then
  redis.call('DEL', KEYS[1])
end
if KEYS[2] then
  redis.call('DEL', KEYS[2])
end
return count
`;
