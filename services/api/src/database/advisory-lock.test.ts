import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { pool } from "@/database/client.js";
import {
  closeAdvisoryLockSessions,
  openAdvisoryLockSessionCount,
  tryAdvisoryLock,
  type AdvisoryLockSession,
} from "./advisory-lock.js";

const freshKey = (): bigint => randomBytes(8).readBigInt64BE(0);

const holderPids = async (key: bigint): Promise<number[]> =>
  (
    await pool.query<{ pid: number }>(
      `select pid from pg_locks
       where locktype = 'advisory' and granted and objsubid = 1
         and ((classid::bigint << 32) | objid::bigint) = $1::bigint`,
      [key.toString()],
    )
  ).rows.map((row) => row.pid);

const waitFor = async (check: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 8000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

const sessions: AdvisoryLockSession[] = [];
const track = (session: AdvisoryLockSession) => {
  sessions.push(session);
  return session;
};

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.release()));
});

describe("tryAdvisoryLock on two real connections", () => {
  it("refuses the second connection while the first holds the lock", async () => {
    const key = freshKey();
    const first = track(await tryAdvisoryLock(key));
    const second = track(await tryAdvisoryLock(key));

    expect(first.acquired).toBe(true);
    expect(second.acquired).toBe(false);
    expect(await holderPids(key)).toHaveLength(1);
  });

  it("lets the next connection in after release", async () => {
    const key = freshKey();
    const first = await tryAdvisoryLock(key);
    await first.release();

    expect(await holderPids(key)).toEqual([]);
    const second = track(await tryAdvisoryLock(key));
    expect(second.acquired).toBe(true);
  });

  it("keeps different keys independent", async () => {
    const first = track(await tryAdvisoryLock(freshKey()));
    const second = track(await tryAdvisoryLock(freshKey()));

    expect(first.acquired).toBe(true);
    expect(second.acquired).toBe(true);
  });

  it("closes the connection of a refused attempt at once", async () => {
    const key = freshKey();
    track(await tryAdvisoryLock(key));
    const before = openAdvisoryLockSessionCount();

    const refused = await tryAdvisoryLock(key);

    expect(refused.acquired).toBe(false);
    expect(openAdvisoryLockSessionCount()).toBe(before);
  });

  it("does not leak the lock when the holding connection is destroyed", async () => {
    const key = freshKey();
    const lost: Error[] = [];
    const first = track(
      await tryAdvisoryLock(key, { onLost: (error) => lost.push(error) }),
    );
    expect(first.acquired).toBe(true);
    const [pid] = await holderPids(key);

    await pool.query("select pg_terminate_backend($1)", [pid]);
    await waitFor(async () => (await holderPids(key)).length === 0);

    const second = track(await tryAdvisoryLock(key));
    expect(second.acquired).toBe(true);
    await waitFor(async () => lost.length > 0);
    await expect(first.release()).resolves.toBeUndefined();
  });

  it("releases every held lock on closeAdvisoryLockSessions", async () => {
    const keys = [freshKey(), freshKey()];
    for (const key of keys) track(await tryAdvisoryLock(key));

    await closeAdvisoryLockSessions();

    for (const key of keys) expect(await holderPids(key)).toEqual([]);
    expect(openAdvisoryLockSessionCount()).toBe(0);
  });

  it("releases once even when called twice", async () => {
    const key = freshKey();
    const session = await tryAdvisoryLock(key);

    await Promise.all([session.release(), session.release()]);

    expect(await holderPids(key)).toEqual([]);
  });
});
