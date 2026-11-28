export const tableOwners: Record<string, string> = {
  accountRole: "auth",
  accounts: "auth",

  client_metadata: "client",

  freelancer_metadata: "freelancer",
  freelancer_portfolios: "freelancer",

  agency_metadata: "agency",
  agency_portfolios: "agency",
  agency_members: "agency",
  agency_invitations: "agency",

  job_posts: "jobs",
  freelancer_saved_job_posts: "jobs",

  connects: "connects",
  connects_history: "connects",
  connects_purchase_history: "connects",

  proposals: "proposals",

  conversations: "messaging",
  messages: "messaging",
  conversation_participants: "messaging",
  message_attachments: "messaging",

  meetings: "meetings",

  notifications: "notification-store",

  outbox_events: "outbox",
  stripe_events: "stripe-events",

  contractStatus: "contracts",
  contractMilestoneStatus: "contracts",
  contracts: "contracts",
  contract_milestones: "contracts",
  freelancer_earning: "contracts",
  agency_earning: "contracts",
  earning_history: "contracts",
  client_spents: "contracts",
  reviews: "contracts",

  payout_history: "payouts",
};
