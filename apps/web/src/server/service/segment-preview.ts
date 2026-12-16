import { createHash, randomUUID } from "node:crypto";
import {
  contactSegmentOperatorRequiresValue,
  type ContactSegmentDefinition,
} from "~/lib/contact-segments";
import { getRedis, redisKey } from "~/server/redis";
import { countAudience } from "~/server/service/contact-segment-filter";

// Read and claim atomically so a completed preview can't be missed between a
// cache miss and lock acquisition. Both keys share the team's Redis hash slot.
const CLAIM = `
local cached = redis.call('get', KEYS[2])
if cached then return cached end
if redis.call('set', KEYS[1], ARGV[1], 'NX', 'PX', 30000) then return 'scan' end
return 'busy'`;

const RENEW = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], 30000)
end`;

const FINISH = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  if ARGV[2] then redis.call('setex', KEYS[2], 45, ARGV[2]) end
  return redis.call('del', KEYS[1])
end`;

// The shared BullMQ connection retries indefinitely. Bound preview latency
// when Redis is offline without changing the queues' connection settings.
async function tryRedis(script: string, keys: string[], ...args: string[]) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      getRedis().eval(script, keys.length, ...keys, ...args),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1500);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Only previews can be stale. Scheduling and workers always read live data. */
export async function previewSegment(
  teamId: number,
  contactBookId: string,
  definition: ContactSegmentDefinition,
): Promise<number | null> {
  // All conditions are ANDed, field lookup ignores case, values do not.
  const rules = definition.conditions
    .map(({ field, operator, value }) =>
      JSON.stringify([
        field.trim().toLowerCase(),
        operator,
        contactSegmentOperatorRequiresValue(operator) ? value?.trim() : null,
      ]),
    )
    .sort();
  const hash = createHash("sha256").update(JSON.stringify(rules)).digest("hex");
  const prefix = redisKey(`segment-preview:{${teamId}}`);
  const keys = [`${prefix}:lock`, `${prefix}:${contactBookId}:${hash}`];
  const token = randomUUID();
  const result = await tryRedis(CLAIM, keys, token);
  if (result === "busy") return null;
  const scan = () =>
    countAudience({ contactBookId, subscribed: true }, definition);
  if (result === undefined) return scan();
  if (result !== "scan") return Number(result);

  const renewal = setInterval(() => void tryRedis(RENEW, keys, token), 10_000);
  renewal.unref();
  let count: number | undefined;
  try {
    count = await scan();
    return count;
  } finally {
    clearInterval(renewal);
    await tryRedis(
      FINISH,
      keys,
      token,
      ...(count === undefined ? [] : [String(count)]),
    );
  }
}
