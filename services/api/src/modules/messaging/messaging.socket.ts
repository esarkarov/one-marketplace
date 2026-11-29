import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { Socket } from "socket.io";
import { socketCorsOptions } from "@/config/cors.js";
import { db } from "@/database/client.js";
import { logger } from "@/config/logger.js";
import { errorLogAttributes } from "@/shared/logging/sanitize-log.js";
import {
  listConversationIdsOfParticipant,
  listParticipantsOfConversations,
  markReadIfMessageInConversation,
} from "./repositories/messaging.participants.repository.js";
import {
  authenticateAccount,
  findAccountIdByAuthId,
} from "@/modules/auth/index.js";
import { requirePublicId } from "@/shared/ids/public-ids.js";
import { ApiError } from "@/shared/errors/api-error.js";
import { getAgencyIdForMember } from "@/modules/agency/index.js";
import { ConversationScope } from "./types/messaging.types.js";
import { loadSocketPublicIds } from "./services/messaging.socket-ids.service.js";
import {
  toConversationUpdatePayload,
  toPresenceOfflinePayload,
  toPresenceOnlinePayload,
  toPresenceSnapshotPayload,
  toTypingUpdatePayload,
} from "./utils/messaging.socket-payloads.js";

let io: Server | undefined;
const userSockets = new Map<string, Set<string>>();

// An agency conversation has one shared participant row tagged with the
// agency's id (not any one member's account id), so every current team
// member connecting with scope "agency" joins the *same* room, keyed by
// agencyId — presence and unread events reach the whole team, not just
// whichever member happens to be connected.
const scopeRoom = (id: string, scope: ConversationScope) =>
  `user:${id}:${scope}`;

const getConversationUsers = async (
  userId: string,
  scope: ConversationScope,
  agencyId: string | null,
) => {
  const memberships = await listConversationIdsOfParticipant(
    db,
    scope === "agency" && agencyId ? { agencyId } : { accountId: userId },
  );
  const conversationIds = memberships.map(
    ({ conversationId }) => conversationId,
  );
  if (!conversationIds.length) return { conversationIds, participants: [] };
  const rows = await listParticipantsOfConversations(db, conversationIds);

  // Each conversation partner listens in *their own* scope room, not mine —
  // a client is always "default", the agency side is always "agency",
  // regardless of which scope I connected with.
  const byRoom = new Map<string, Set<ConversationScope>>();
  rows.forEach((row) => {
    const isAgency = row.participantType === "AGENCY";
    const roomId = isAgency ? row.agencyId : row.accountId;
    if (!roomId) return;
    const isSelf = isAgency ? roomId === agencyId : roomId === userId;
    if (isSelf) return;
    const theirScope: ConversationScope = isAgency ? "agency" : "default";
    const scopes = byRoom.get(roomId) ?? new Set<ConversationScope>();
    scopes.add(theirScope);
    byRoom.set(roomId, scopes);
  });

  const participants = [...byRoom.entries()].flatMap(([id, scopes]) =>
    [...scopes].map((theirScope) => ({ userId: id, scope: theirScope })),
  );
  return { conversationIds, participants };
};

export const authenticateHandshake = async (auth: {
  token?: unknown;
  role?: unknown;
}) => {
  const account = await authenticateAccount(auth?.token, auth?.role);
  if (!account.accountExists) {
    throw new ApiError(403, "An account for this role is required.");
  }
  return account;
};

export const authorizeSocket = async (
  socket: Pick<Socket, "data" | "handshake">,
  next: (error?: Error) => void,
) => {
  try {
    socket.data.auth = await authenticateHandshake(socket.handshake.auth);
    next();
  } catch (error) {
    if (error instanceof ApiError && error.statusCode < 500) {
      next(new Error(error.message));
      return;
    }
    await logger
      .error({
        message: "Socket handshake failed",
        eventName: "messaging.socket.handshake_failed",
        attributes: errorLogAttributes(error),
      })
      .catch(() => {});
    next(new Error("Internal server error."));
  }
};

export const initializeMessagingSocket = (server: HttpServer) => {
  io = new Server(server, { cors: socketCorsOptions });
  io.use(authorizeSocket);

  io.on("connection", async (socket) => {
    const userId = socket.data.auth.userId as string;
    const scope: ConversationScope =
      socket.handshake.auth.scope === "agency" ? "agency" : "default";
    const agencyId =
      scope === "agency" ? await getAgencyIdForMember(userId) : null;
    const selfRoomId = agencyId ?? userId;
    const { conversationIds, participants } = await getConversationUsers(
      userId,
      scope,
      agencyId,
    );
    const partnerIds = [...new Set(participants.map((p) => p.userId))];
    const publicIds = await loadSocketPublicIds(db, {
      userId,
      participants,
      agencyId,
    });
    socket.join(scopeRoom(selfRoomId, scope));
    conversationIds.forEach((id) => socket.join(`conversation:${id}`));

    const sockets = userSockets.get(selfRoomId) ?? new Set<string>();
    const cameOnline = sockets.size === 0;
    sockets.add(socket.id);
    userSockets.set(selfRoomId, sockets);
    socket.emit(
      "presence:snapshot",
      toPresenceSnapshotPayload(
        publicIds,
        partnerIds.filter((id) => userSockets.has(id)),
      ),
    );
    if (cameOnline) {
      participants.forEach(({ userId: id, scope: theirScope }) =>
        io
          ?.to(scopeRoom(id, theirScope))
          .emit(
            "presence:update",
            toPresenceOnlinePayload(publicIds, selfRoomId),
          ),
      );
    }

    socket.on("typing:set", ({ conversationId, isTyping }) => {
      const room = `conversation:${conversationId}`;
      if (socket.rooms.has(room)) {
        socket.to(room).emit(
          "typing:update",
          toTypingUpdatePayload(publicIds, {
            conversationId,
            userId,
            isTyping,
          }),
        );
      }
    });

    socket.on(
      "conversation:read",
      async (
        {
          conversationId,
          messageId,
        }: { conversationId: string; messageId: string },
        acknowledge?: (result: { success: boolean }) => void,
      ) => {
        const isUuid = (value: string) =>
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            value,
          );
        if (!isUuid(conversationId) || !isUuid(messageId)) {
          acknowledge?.({ success: false });
          return;
        }

        const participant = await markReadIfMessageInConversation(db, {
          conversationId,
          messageId,
          agencyId,
          userId,
        });

        acknowledge?.({ success: Boolean(participant) });
      },
    );

    socket.on("disconnect", () => {
      const activeSockets = userSockets.get(selfRoomId);
      activeSockets?.delete(socket.id);
      if (activeSockets?.size) return;
      userSockets.delete(selfRoomId);
      const lastActiveAt = new Date();
      participants.forEach(({ userId: id, scope: theirScope }) =>
        io
          ?.to(scopeRoom(id, theirScope))
          .emit(
            "presence:update",
            toPresenceOfflinePayload(publicIds, selfRoomId, lastActiveAt),
          ),
      );
    });
  });
};

export const closeMessagingSocket = async (): Promise<void> => {
  const server = io;
  io = undefined;
  await server?.close();
};

export const emitConversationUpdate = async (
  conversationId: string,
  excludedUserId?: string,
  senderAccountId?: string | null,
): Promise<void> => {
  if (!io) return;
  try {
    const publicSenderId =
      senderAccountId !== undefined
        ? senderAccountId
        : excludedUserId
          ? requirePublicId(
              await findAccountIdByAuthId(db, excludedUserId),
              "socket_conversation_update",
              conversationId,
            )
          : null;
    const participants = await listParticipantsOfConversations(db, [
      conversationId,
    ]);
    participants.forEach(({ accountId, agencyId, participantType }) => {
      const isAgency = participantType === "AGENCY";
      const roomId = isAgency ? agencyId : accountId;
      if (!roomId) return;
      const scope: ConversationScope = isAgency ? "agency" : "default";
      const room = scopeRoom(roomId, scope);
      io?.in(room).socketsJoin(`conversation:${conversationId}`);
      io?.to(room).emit(
        "conversation:update",
        toConversationUpdatePayload(conversationId, publicSenderId),
      );
    });
  } catch (error) {
    try {
      await logger.warn({
        message: "Conversation update could not be emitted",
        eventName: "conversation.emit.failed",
        attributes: {
          "conversation.id": conversationId,
          ...errorLogAttributes(error),
        },
      });
    } catch {}
  }
};
