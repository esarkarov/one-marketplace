import { Client } from "pg";
import { env } from "@/config/env.js";
import {
  ADVISORY_LOCK_KEEPALIVE_DELAY_MS,
  ADVISORY_LOCK_QUERY_TIMEOUT_MS,
  POOL_CONNECTION_TIMEOUT_MS,
} from "./database.constants.js";

export const ADVISORY_LOCK_APPLICATION_NAME = "onemarketplace-cron-leader";

export interface AdvisoryLockSession {
  acquired: boolean;
  release: () => Promise<void>;
}

export interface AdvisoryLockOptions {
  onLost?: (error: Error) => void;
}

const openSessions = new Map<Client, () => Promise<void>>();

export const tryAdvisoryLock = async (
  key: bigint,
  options: AdvisoryLockOptions = {},
): Promise<AdvisoryLockSession> => {
  const client = new Client({
    connectionString: env.databaseUrl,
    connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
    query_timeout: ADVISORY_LOCK_QUERY_TIMEOUT_MS,
    statement_timeout: ADVISORY_LOCK_QUERY_TIMEOUT_MS,
    application_name: ADVISORY_LOCK_APPLICATION_NAME,
    keepAlive: true,
    keepAliveInitialDelayMillis: ADVISORY_LOCK_KEEPALIVE_DELAY_MS,
  });
  let closing = false;
  client.on("error", (error) => {
    if (!closing) options.onLost?.(error);
  });

  let closed: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closed ??= (async () => {
      closing = true;
      openSessions.delete(client);
      await client.end().catch(() => undefined);
    })();
    return closed;
  };

  openSessions.set(client, close);
  let acquired: boolean;
  try {
    await client.connect();
    const result = await client.query<{ acquired: boolean }>(
      "select pg_try_advisory_lock($1::bigint) as acquired",
      [key.toString()],
    );
    acquired = result.rows[0]?.acquired === true;
  } catch (error) {
    await close();
    throw error;
  }

  if (!acquired || closing) {
    await close();
    return { acquired: false, release: async () => undefined };
  }

  let released: Promise<void> | undefined;
  const release = (): Promise<void> => {
    released ??= (async () => {
      try {
        if (!closing) {
          await client.query("select pg_advisory_unlock($1::bigint)", [
            key.toString(),
          ]);
        }
      } catch {
        return;
      } finally {
        await close();
      }
    })();
    return released;
  };
  openSessions.set(client, release);
  return { acquired: true, release };
};

export const openAdvisoryLockSessionCount = (): number => openSessions.size;

export const closeAdvisoryLockSessions = async (): Promise<void> => {
  await Promise.all([...openSessions.values()].map((release) => release()));
};
