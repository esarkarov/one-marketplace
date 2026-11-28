import type Stripe from "stripe";
import { db } from "@/database/client.js";
import { isUniqueViolation } from "@/database/pg-errors.js";
import {
  insertNotification,
  notificationEventId,
} from "@/modules/notification-store/index.js";
import { markPaymentMethodVerified } from "@/modules/auth/index.js";
import { ApiError } from "@/shared/errors/api-error.js";
import {
  enqueueNotification,
  sendUnlessQueued,
  type OutboxNotificationInput,
} from "@/modules/outbox/index.js";
import {
  insertContractNotice,
  pushContractNotice,
  type ContractNotice,
} from "@/modules/contracts/utils/contracts.notices.js";
import {
  appendConversationMessages,
  emitConversationUpdate,
} from "@/modules/messaging/index.js";
import { getJSSContribution } from "@/modules/freelancer/index.js";
import {
  getAgencyOwnerId,
  requireAgencyIdWithPermission,
} from "@/modules/agency/index.js";
import { markJobHired, releaseJobHire } from "@/modules/jobs/index.js";
import { uuidV5 } from "@/shared/ids/uuid-v5.js";
import { markProposalHired } from "@/modules/proposals/index.js";
import type { ContractCancelledBy } from "@/modules/contracts/repositories/contracts.state.repository.js";
import {
  findContractForCancellation,
  findContractForReview,
  findFundedContractOffer,
  findProposalOfferForContractCreation,
} from "@/modules/contracts/repositories/contracts.repository.js";
import {
  countIncompleteMilestones,
  insertContractIfProposalUnused,
  insertContractMilestones,
  insertReview,
  lockContractStatusForUpdate,
  markContractActiveIfPending,
  markContractCancelledIfPending,
  markContractCompletedIfActive,
  markContractRefundedIfUnrecorded,
  markMilestoneActiveIfFundedAndPending,
  recordAgencyJobCompleted,
  recordAgencyJobStarted,
  recordAgencyReviewStats,
  recordClientContractCompleted,
  recordClientContractStarted,
  recordClientReviewStats,
  recordFreelancerJobCompleted,
  recordFreelancerJobStarted,
  recordFreelancerReviewStats,
} from "@/modules/contracts/repositories/contracts.state.repository.js";
import type { MarkStripeEventProcessed } from "@/modules/stripe-events/index.js";
import {
  logPaymentMismatch,
  refundContractFirstPayment,
  refundUnfulfillablePayment,
  refundUnrecordedPayment,
} from "./contracts.checkout.service.js";

class JobAlreadyHired extends Error {}

const REVIEW_CONTRACT_REVIEWER_UNIQUE = "reviews_contract_reviewer_unique";

const reviewAlreadySubmitted = () =>
  new ApiError(
    409,
    "You have already reviewed this contract.",
    "REVIEW_ALREADY_SUBMITTED",
  );

const contractAlreadyFinished = () =>
  new ApiError(
    409,
    "Contract was already finished.",
    "CONTRACT_ALREADY_FINISHED",
  );

const contractHasIncompleteMilestones = () =>
  new ApiError(
    409,
    "Complete every milestone before finishing the contract.",
    "CONTRACT_HAS_INCOMPLETE_MILESTONES",
  );

const contractFinishedNotice = (contract: {
  id: string;
  title: string;
  revieweeId: string;
  agencyId: string | null;
  newlyCompleted: boolean;
  role: "client" | "freelancer";
}): OutboxNotificationInput => {
  const type = contract.newlyCompleted
    ? "CONTRACT_COMPLETED"
    : "REVIEW_RECEIVED";
  const content = {
    type,
    title: contract.newlyCompleted
      ? "Contract completed"
      : "New review received",
    message: contract.newlyCompleted
      ? `The contract “${contract.title}” was completed.`
      : `You received a review for “${contract.title}”.`,
    link: `/contracts?contractId=${contract.id}`,
    metadata: { contractId: contract.id },
    eventId: notificationEventId(
      type,
      contract.id,
      contract.newlyCompleted ? "completed" : `review-${contract.role}`,
    ),
  };
  return contract.agencyId
    ? { agencyId: contract.agencyId, ...content }
    : { recipientId: contract.revieweeId, ...content };
};

export const finishContractWithReview = async (
  contractId: string,
  reviewerId: string,
  role: "client" | "freelancer",
  rating: number,
  comment: string,
  agencyId?: string | null,
) => {
  const [contract] = await findContractForReview(
    db,
    contractId,
    reviewerId,
    role,
    agencyId,
  );

  if (!contract) throw new ApiError(404, "Contract not found.");
  if (contract.status === "PENDING") {
    throw new ApiError(409, "This contract has not started yet.");
  }
  if (contract.status === "CANCELLED") {
    throw new ApiError(409, "This contract was cancelled.");
  }
  if (contract.existingReview > 0) throw reviewAlreadySubmitted();

  const freelancerAccountId =
    contract.freelancerId ??
    (contract.agencyId ? await getAgencyOwnerId(contract.agencyId) : null);
  if (!freelancerAccountId) {
    throw new ApiError(500, "Contract owner could not be resolved.");
  }

  const revieweeId =
    role === "client" ? freelancerAccountId : contract.clientId;
  const now = new Date();
  const newlyCompleted = contract.status === "ACTIVE";
  const notice = contractFinishedNotice({
    id: contract.id,
    title: contract.title,
    revieweeId,
    agencyId: role === "client" ? contract.agencyId : null,
    newlyCompleted,
    role,
  });

  const queued = await db
    .transaction(async (transaction) => {
      const [locked] = await lockContractStatusForUpdate(
        transaction,
        contract.id,
      );
      if (!locked) throw new ApiError(404, "Contract not found.");
      if (newlyCompleted && locked.status !== "ACTIVE") {
        throw contractAlreadyFinished();
      }

      const [pending] = await countIncompleteMilestones(
        transaction,
        contract.id,
      );
      if ((pending?.count ?? 0) > 0) throw contractHasIncompleteMilestones();

      await insertReview(transaction, {
        contractId: contract.id,
        reviewerId,
        revieweeId,
        agencyId: contract.agencyId ?? null,
        rating,
        comment,
      });

      if (role === "client") {
        const jssContribution = getJSSContribution(rating);
        if (contract.agencyId) {
          await recordAgencyReviewStats(transaction, {
            agencyId: contract.agencyId,
            rating,
            jssContribution,
            now,
          });
        } else {
          await recordFreelancerReviewStats(transaction, {
            freelancerId: freelancerAccountId,
            rating,
            jssContribution,
            now,
          });
        }
      } else {
        await recordClientReviewStats(transaction, {
          clientId: contract.clientId,
          rating,
          now,
        });
      }

      if (!newlyCompleted) return enqueueNotification(transaction, notice);

      const [completed] = await markContractCompletedIfActive(
        transaction,
        contract.id,
        now,
      );
      if (!completed) throw contractAlreadyFinished();

      if (contract.agencyId) {
        await recordAgencyJobCompleted(transaction, contract.agencyId, now);
      } else {
        await recordFreelancerJobCompleted(
          transaction,
          freelancerAccountId,
          now,
        );
      }
      await recordClientContractCompleted(transaction, contract.clientId, now);

      if (contract.conversationId) {
        await appendConversationMessages(transaction, {
          conversationId: contract.conversationId,
          messages: [
            {
              sender_id: reviewerId,
              message_type: "SYSTEM_EVENT",
              body: `The contract “${contract.title}” was completed.`,
              event_type: "CONTRACT_COMPLETED",
              event_payload: { contractId: contract.id, title: contract.title },
              created_at: now,
            },
          ],
          updatedAt: now,
          unread: {
            account: revieweeId,
            agency: role === "client" ? contract.agencyId : null,
          },
        });
      }

      return enqueueNotification(transaction, notice);
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error, REVIEW_CONTRACT_REVIEWER_UNIQUE)) {
        throw reviewAlreadySubmitted();
      }
      throw error;
    });

  return {
    id: contract.id,
    title: contract.title,
    revieweeId,
    agencyId: role === "client" ? contract.agencyId : null,
    conversationId: contract.conversationId,
    newlyCompleted,
    notice,
    queued,
  };
};

const contractAcceptedNotices = (contract: {
  id: string;
  title: string;
  clientId: string;
  freelancerId: string;
  agencyId: string | null;
  conversationId: string;
}): OutboxNotificationInput[] => {
  const link = `/messages?conversationId=${contract.conversationId}`;
  const metadata = { contractId: contract.id };
  const started = {
    type: "CONTRACT_ACCEPTED",
    title: "Contract started",
    message: `Your contract for “${contract.title}” is now active.`,
    link,
    metadata,
    eventId: notificationEventId(
      "CONTRACT_ACCEPTED",
      contract.id,
      "accepted-talent",
    ),
  };
  return [
    {
      recipientId: contract.clientId,
      type: "CONTRACT_ACCEPTED",
      title: "Contract offer accepted",
      message: contract.agencyId
        ? `The agency accepted your offer for “${contract.title}”.`
        : `The freelancer accepted your offer for “${contract.title}”.`,
      link,
      metadata,
      eventId: notificationEventId(
        "CONTRACT_ACCEPTED",
        contract.id,
        "accepted-client",
      ),
    },
    contract.agencyId
      ? { agencyId: contract.agencyId, ...started }
      : { recipientId: contract.freelancerId, ...started },
  ];
};

export const acceptContract = async (
  contractId: string,
  freelancerId: string,
  agencyId?: string | null,
) => {
  const [offer] = await findFundedContractOffer(db, {
    contractId,
    freelancerId,
    agencyId,
  });

  if (!offer) throw new ApiError(404, "Funded contract offer not found.");
  if (!offer.identityVerified) {
    throw new ApiError(403, "Identity verification is required.");
  }
  if (offer.status !== "PENDING") {
    throw new ApiError(409, "Contract offer has already been handled.");
  }

  const offerNotAcceptable = () =>
    new ApiError(
      409,
      "Contract offer was already handled.",
      "CONTRACT_OFFER_NOT_ACCEPTABLE",
    );

  const notices = contractAcceptedNotices({ ...offer, freelancerId });
  const now = new Date();
  const queued = await db.transaction(async (transaction) => {
    const [contract] = await markContractActiveIfPending(
      transaction,
      offer.id,
      now,
    );
    if (!contract) throw offerNotAcceptable();

    const [activated] = await markMilestoneActiveIfFundedAndPending(
      transaction,
      offer.milestoneId,
      now,
    );
    if (!activated) throw offerNotAcceptable();

    await markProposalHired(transaction, offer.proposalId);

    if (agencyId) {
      await recordAgencyJobStarted(transaction, agencyId, now);
    } else {
      await recordFreelancerJobStarted(transaction, freelancerId, now);
    }
    await recordClientContractStarted(transaction, offer.clientId, now);

    const [message] = await appendConversationMessages(transaction, {
      conversationId: offer.conversationId,
      messages: [
        {
          sender_id: freelancerId,
          message_type: "SYSTEM_EVENT",
          body: agencyId
            ? "The agency accepted the contract offer. The contract is now active."
            : "The freelancer accepted the contract offer. The contract is now active.",
          event_type: "CONTRACT_ACCEPTED",
          event_payload: { contractId: offer.id, title: offer.title },
        },
      ],
      updatedAt: now,
      unread: { account: offer.clientId },
    });
    if (!message)
      throw new ApiError(500, "Contract message could not be sent.");

    let queued = false;
    for (const notice of notices) {
      queued = await enqueueNotification(transaction, notice);
    }
    return queued;
  });

  return { ...offer, freelancerId, notices, queued };
};

export type CancelActor =
  | { kind: "client"; clientId: string }
  | { kind: "talent"; freelancerId: string; agencyId?: string | null };

const contractNotPending = () =>
  new ApiError(
    409,
    "Only a contract awaiting acceptance can be cancelled.",
    "CONTRACT_NOT_PENDING",
  );

export const cancelPendingContract = async (
  contractId: string,
  actor: CancelActor,
) => {
  const [contract] = await findContractForCancellation(db, {
    contractId,
    actor,
  });
  if (!contract) throw new ApiError(404, "Funded contract offer not found.");

  const cancelledBy: ContractCancelledBy =
    actor.kind === "client" ? "CLIENT" : "TALENT";

  const transitioned = await db.transaction(async (transaction) => {
    const [locked] = await lockContractStatusForUpdate(
      transaction,
      contract.id,
    );
    if (!locked) throw new ApiError(404, "Funded contract offer not found.");
    if (locked.status === "CANCELLED") return false;
    if (locked.status !== "PENDING") throw contractNotPending();

    const [cancelled] = await markContractCancelledIfPending(
      transaction,
      contract.id,
      new Date(),
      cancelledBy,
    );
    if (!cancelled) throw contractNotPending();

    await releaseJobHire(transaction, contract.jobId);
    return true;
  });

  const { refundId } = await refundContractFirstPayment(
    contract.checkoutSessionId,
    contract.paymentIntentId,
    actor.kind === "client" ? "contract_withdrawn" : "contract_declined",
  );

  const { notifyFor, notice } = await recordRefundWithNotice(
    contract,
    refundId,
    new Date(),
  );

  return {
    ...contract,
    status: "CANCELLED" as const,
    alreadyCancelled: !transitioned,
    notifyFor,
    notice,
  };
};

export const createContractFromPayment = async (
  session: Stripe.Checkout.Session,
  markProcessed?: MarkStripeEventProcessed,
) => {
  if (
    session.payment_status !== "paid" ||
    session.metadata?.paymentType !== "CONTRACT_MILESTONE"
  ) {
    return;
  }

  const proposalId = session.metadata.proposalId;
  const clientId = session.metadata.clientId;
  if (!proposalId || !clientId) {
    throw new ApiError(400, "Stripe contract metadata is missing.");
  }

  const [offer] = await findProposalOfferForContractCreation(
    db,
    proposalId,
    clientId,
  );

  if (!offer) {
    await refundUnfulfillablePayment(session, "offer_not_found", {
      proposalId,
    });
    return;
  }
  if (offer.proposal.status !== "INTERVIEWED") {
    await refundUnfulfillablePayment(session, "proposal_not_interviewed", {
      proposalId,
      jobId: offer.job.id,
    });
    return;
  }
  const isAgency = offer.proposal.sender_type === "AGENCY";

  const milestones = offer.job.milestones;
  const amounts = milestones.map((milestone) => milestone.budgetCents);
  const totalAmountCents = amounts.reduce((total, amount) => total + amount, 0);
  if (
    !milestones.length ||
    amounts.some((amount) => !Number.isSafeInteger(amount) || amount < 1) ||
    !Number.isSafeInteger(totalAmountCents)
  ) {
    await refundUnfulfillablePayment(session, "milestones_invalid", {
      proposalId,
      jobId: offer.job.id,
    });
    return;
  }

  const stripeCustomerId =
    typeof session.customer === "string"
      ? session.customer
      : session.customer?.id;
  const firstMilestoneAmount = amounts[0]!;
  if (
    stripeCustomerId !== offer.stripeCustomerId ||
    session.amount_total !== firstMilestoneAmount ||
    session.currency !== "usd"
  ) {
    await logPaymentMismatch(session, firstMilestoneAmount);
    await refundUnfulfillablePayment(session, "amount_mismatch", {
      proposalId,
      jobId: offer.job.id,
    });
    return;
  }

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;

  const result = await db
    .transaction(async (transaction) => {
      const [contract] = await insertContractIfProposalUnused(transaction, {
        proposal_id: offer.proposal.id,
        job_id: offer.job.id,
        client_id: clientId,
        freelancer_id: isAgency ? null : offer.proposal.sender_id,
        agency_id: isAgency ? offer.proposal.sender_id : null,
        title: offer.job.title,
        total_amount_cents: totalAmountCents,
        status: "PENDING",
      });

      if (!contract) return { kind: "duplicate" as const };

      const hiredJob = await markJobHired(transaction, offer.job.id);
      if (!hiredJob) throw new JobAlreadyHired();

      await insertContractMilestones(
        transaction,
        milestones.map((milestone, position) => ({
          contract_id: contract.id,
          title: milestone.title,
          amount_cents: amounts[position]!,
          due_date: milestone.dueDate,
          position,
          stripe_checkout_session_id: position === 0 ? session.id : undefined,
          stripe_payment_intent_id:
            position === 0 ? paymentIntentId : undefined,
          funded_at: position === 0 ? new Date() : undefined,
        })),
      );

      await markPaymentMethodVerified(transaction, clientId);

      const [message] = await appendConversationMessages(transaction, {
        conversationId: offer.conversationId,
        messages: [
          {
            sender_id: clientId,
            message_type: "SYSTEM_EVENT",
            body: "Contract offer sent",
            event_type: "CONTRACT_OFFER",
            event_payload: {
              contractId: contract.id,
              proposalId: offer.proposal.id,
              title: offer.job.title,
              firstMilestone: {
                title: milestones[0]!.title,
                amountCents: amounts[0],
              },
            },
          },
        ],
        updatedAt: new Date(),
        unread: { allExceptType: "CLIENT" },
      });
      if (!message)
        throw new ApiError(500, "Contract message could not be sent.");

      const notice = await insertContractNotice(transaction, {
        type: "CONTRACT_OFFER",
        entityId: contract.id,
        transition: "offer",
        recipientId: isAgency ? null : offer.proposal.sender_id,
        agencyId: isAgency ? offer.proposal.sender_id : null,
        title: "New contract offer",
        message: `A client sent you a contract offer for “${offer.job.title}”.`,
        link: `/messages?conversationId=${offer.conversationId}`,
        metadata: {
          contractId: contract.id,
          proposalId: offer.proposal.id,
        },
        createdAt: new Date(),
      });

      await markProcessed?.(transaction);

      return { kind: "created" as const, contractId: contract.id, notice };
    })
    .catch((error: unknown) => {
      if (error instanceof JobAlreadyHired)
        return { kind: "job-hired" as const };
      throw error;
    });

  if (result.kind === "job-hired") {
    await refundUnrecordedPayment(session, "job_already_hired");
    return;
  }
  if (result.kind === "duplicate") {
    await refundUnrecordedPayment(session, "duplicate_session");
    return;
  }

  await pushContractNotice(result.notice);

  await emitConversationUpdate(offer.conversationId, clientId);
};

export const acceptOffer = async (
  userId: string,
  contractId: string,
  requestedScope: "agency" | "default" | undefined,
) => {
  const scope = requestedScope === "agency" ? "agency" : "default";
  const agencyId =
    scope === "agency"
      ? await requireAgencyIdWithPermission(userId, "contract.accept")
      : null;
  const contract = await acceptContract(contractId, userId, agencyId);

  await emitConversationUpdate(contract.conversationId, userId);

  await Promise.all(
    contract.notices.map((notice) => sendUnlessQueued(contract.queued, notice)),
  );

  return contract;
};

export interface CancellationNotice {
  id: string;
  title: string;
  conversationId: string;
  clientId: string;
  freelancerId: string | null;
  agencyId: string | null;
  notifyFor: ContractCancelledBy | null;
  notice?: ContractNotice;
}

const contractCancelledEventId = (contractId: string) =>
  uuidV5(`contract-cancelled:${contractId}`);

const cancellationNoticeInput = (
  contract: Omit<CancellationNotice, "notifyFor" | "notice">,
  notifyFor: ContractCancelledBy,
  createdAt: Date,
) => {
  const base = {
    eventId: contractCancelledEventId(contract.id),
    createdAt,
    metadata: { contractId: contract.id },
  };
  if (notifyFor === "TALENT") {
    return {
      ...base,
      type: "CONTRACT_DECLINED",
      recipientId: contract.clientId,
      agencyId: null,
      title: "Contract offer declined",
      message: `Your offer for “${contract.title}” was declined and your payment is being refunded.`,
      link: `/contracts?contractId=${contract.id}`,
    };
  }
  const recipientId = contract.agencyId ? null : contract.freelancerId;
  if (!contract.agencyId && !recipientId) return null;
  return {
    ...base,
    type: "CONTRACT_WITHDRAWN",
    recipientId,
    agencyId: contract.agencyId,
    title: "Contract offer withdrawn",
    message: `The client withdrew the offer for “${contract.title}”.`,
    link: `/messages?conversationId=${contract.conversationId}`,
  };
};

export const recordRefundWithNotice = (
  contract: Omit<CancellationNotice, "notifyFor" | "notice">,
  refundId: string | null,
  now: Date,
) =>
  db.transaction(async (transaction) => {
    const [recorded] = await markContractRefundedIfUnrecorded(
      transaction,
      contract.id,
      { refundId, now },
    );
    const notifyFor = recorded?.cancelledBy ?? null;
    if (!notifyFor) return { notifyFor: null, notice: null };
    const input = cancellationNoticeInput(contract, notifyFor, now);
    const notice = input ? await insertNotification(transaction, input) : null;
    return { notifyFor, notice };
  });

export const notifyCancellation = async (
  contract: CancellationNotice,
  actorId: string | undefined,
) => {
  if (!contract.notifyFor) return;
  await emitConversationUpdate(contract.conversationId, actorId);
  await pushContractNotice(contract.notice ?? null);
};

export const declineOffer = async (
  userId: string,
  contractId: string,
  requestedScope: "agency" | "default" | undefined,
) => {
  const scope = requestedScope === "agency" ? "agency" : "default";
  const agencyId =
    scope === "agency"
      ? await requireAgencyIdWithPermission(userId, "contract.accept")
      : null;
  const contract = await cancelPendingContract(contractId, {
    kind: "talent",
    freelancerId: userId,
    agencyId,
  });

  await notifyCancellation(contract, userId);

  return contract;
};

export const withdrawOffer = async (userId: string, contractId: string) => {
  const contract = await cancelPendingContract(contractId, {
    kind: "client",
    clientId: userId,
  });

  await notifyCancellation(contract, userId);

  return contract;
};

export const finishContractAsParty = async (
  userId: string,
  role: "client" | "freelancer",
  contractId: string,
  requestedScope: "agency" | "default" | undefined,
  rating: number,
  comment: string,
) => {
  const scope =
    role === "freelancer" && requestedScope === "agency" ? "agency" : "default";
  const agencyId =
    scope === "agency"
      ? await requireAgencyIdWithPermission(userId, "contract.finish")
      : null;

  const contract = await finishContractWithReview(
    contractId,
    userId,
    role,
    rating,
    comment,
    agencyId,
  );

  if (contract.conversationId && contract.newlyCompleted) {
    await emitConversationUpdate(contract.conversationId, userId);
  }
  await sendUnlessQueued(contract.queued, contract.notice);

  return contract;
};
