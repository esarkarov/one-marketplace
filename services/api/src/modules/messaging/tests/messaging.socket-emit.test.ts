import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listParticipantsOfConversations: vi.fn(),
  findAccountIdByAuthId: vi.fn(),
  emitted: [] as { room: string; event: string; payload: unknown }[],
  joined: [] as { room: string; target: string }[],
}));

vi.mock("socket.io", () => ({
  Server: class {
    use() {}
    on() {}
    in(room: string) {
      return {
        socketsJoin: (target: string) => mocks.joined.push({ room, target }),
      };
    }
    to(room: string) {
      return {
        emit: (event: string, payload: unknown) =>
          mocks.emitted.push({ room, event, payload }),
      };
    }
    async close() {}
  },
}));

vi.mock("@/infrastructure/cache/redis.client.js", () => ({
  redis: { get: async () => null, setEx: async () => "OK" },
  connectRedis: async () => undefined,
  disconnectRedis: async () => undefined,
}));

vi.mock(
  "@/modules/messaging/repositories/messaging.participants.repository.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/modules/messaging/repositories/messaging.participants.repository.js")
    >()),
    listParticipantsOfConversations: mocks.listParticipantsOfConversations,
  }),
);

vi.mock("@/modules/auth/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/index.js")>()),
  findAccountIdByAuthId: mocks.findAccountIdByAuthId,
}));

const { logger } = await import("@/config/logger.js");
const {
  closeMessagingSocket,
  emitConversationUpdate,
  initializeMessagingSocket,
} = await import("@/modules/messaging/messaging.socket.js");
const { toConversationUpdatePayload } =
  await import("@/modules/messaging/utils/messaging.socket-payloads.js");

const CONVERSATION_ID = "9d0b5c1e-7a4f-4e2b-8c3d-1f2e3a4b5c6d";
const CLIENT_ACCOUNT_ID = "2a1b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const AGENCY_ID = "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2918";
const SENDER_ACCOUNT_ID = "5c4b3a29-1807-4f6e-9d5c-4b3a29180706";

const emitFailures = (warn: { mock: { calls: unknown[][] } }) =>
  warn.mock.calls
    .map(([entry]) => entry as { eventName?: string; attributes?: object })
    .filter((entry) => entry.eventName === "conversation.emit.failed");

beforeEach(() => {
  mocks.listParticipantsOfConversations.mockReset();
  mocks.findAccountIdByAuthId.mockReset();
  mocks.emitted.length = 0;
  mocks.joined.length = 0;
  initializeMessagingSocket(createServer());
});

afterEach(async () => {
  vi.restoreAllMocks();
  await closeMessagingSocket();
});

describe("emitConversationUpdate", () => {
  it("does not throw and logs conversation.emit.failed when the participant lookup fails", async () => {
    const warn = vi.spyOn(logger, "warn").mockResolvedValue(undefined);
    mocks.listParticipantsOfConversations.mockRejectedValue(
      new Error("connect ECONNREFUSED 127.0.0.1:5432"),
    );

    await expect(
      emitConversationUpdate(CONVERSATION_ID, undefined, SENDER_ACCOUNT_ID),
    ).resolves.toBeUndefined();

    const failures = emitFailures(warn);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.attributes).toEqual({
      "conversation.id": CONVERSATION_ID,
      "error.message": expect.any(String),
    });
    expect(mocks.emitted).toEqual([]);
  });

  it("does not throw when the sender lookup fails", async () => {
    const warn = vi.spyOn(logger, "warn").mockResolvedValue(undefined);
    mocks.findAccountIdByAuthId.mockRejectedValue(new Error("lookup failed"));

    await expect(
      emitConversationUpdate(CONVERSATION_ID, "user_sender"),
    ).resolves.toBeUndefined();

    expect(emitFailures(warn)).toHaveLength(1);
    expect(mocks.listParticipantsOfConversations).not.toHaveBeenCalled();
  });

  it("does not throw when the failure log itself rejects", async () => {
    vi.spyOn(logger, "warn").mockRejectedValue(new Error("log sink down"));
    mocks.listParticipantsOfConversations.mockRejectedValue(new Error("boom"));

    await expect(
      emitConversationUpdate(CONVERSATION_ID, undefined, null),
    ).resolves.toBeUndefined();
  });

  it("emits conversation:update to every participant room without logging", async () => {
    const warn = vi.spyOn(logger, "warn").mockResolvedValue(undefined);
    mocks.findAccountIdByAuthId.mockResolvedValue(SENDER_ACCOUNT_ID);
    mocks.listParticipantsOfConversations.mockResolvedValue([
      {
        accountId: CLIENT_ACCOUNT_ID,
        agencyId: null,
        participantType: "CLIENT",
      },
      { accountId: null, agencyId: AGENCY_ID, participantType: "AGENCY" },
    ]);

    await emitConversationUpdate(CONVERSATION_ID, "user_sender");

    const payload = toConversationUpdatePayload(
      CONVERSATION_ID,
      SENDER_ACCOUNT_ID,
    );
    expect(mocks.emitted).toEqual([
      {
        room: `user:${CLIENT_ACCOUNT_ID}:default`,
        event: "conversation:update",
        payload,
      },
      {
        room: `user:${AGENCY_ID}:agency`,
        event: "conversation:update",
        payload,
      },
    ]);
    expect(mocks.joined.map(({ target }) => target)).toEqual([
      `conversation:${CONVERSATION_ID}`,
      `conversation:${CONVERSATION_ID}`,
    ]);
    expect(emitFailures(warn)).toEqual([]);
  });

  it("does nothing when the socket server is not running", async () => {
    await closeMessagingSocket();

    await emitConversationUpdate(CONVERSATION_ID, "user_sender");

    expect(mocks.findAccountIdByAuthId).not.toHaveBeenCalled();
    expect(mocks.listParticipantsOfConversations).not.toHaveBeenCalled();
    expect(mocks.emitted).toEqual([]);
  });
});
