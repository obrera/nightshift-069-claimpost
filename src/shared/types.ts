export type UserRole = "claimant" | "finder" | "moderator";
export type ItemStatus = "hold" | "open" | "resolved" | "under_review";
export type ClaimStatus = "approved" | "needs_info" | "rejected" | "submitted";
export type HoldStatus = "active" | "expired" | "picked_up";
export type ReminderState = "completed" | "overdue" | "pending" | "sent";
export type ConfidenceBand = "high" | "low" | "medium";
export type ReviewAction = "approve" | "reject" | "request_more_info";
export type ActivityTone = "accent" | "danger" | "neutral" | "success" | "warning";

export const SEEDED_PASSWORD = "nightshift069";

export interface SeededAccount {
  email: string;
  name: string;
  role: UserRole;
  title: string;
}

export const SEEDED_ACCOUNTS: SeededAccount[] = [
  {
    email: "obrera@claimpost.local",
    name: "Obrera",
    role: "moderator",
    title: "Night moderator",
  },
  {
    email: "riley@claimpost.local",
    name: "Riley Chen",
    role: "finder",
    title: "Venue intake desk",
  },
  {
    email: "sam@claimpost.local",
    name: "Sam Ortega",
    role: "claimant",
    title: "Claim packet submitter",
  },
  {
    email: "priya@claimpost.local",
    name: "Priya Das",
    role: "claimant",
    title: "Claim packet submitter",
  },
];

export interface SessionUser extends SeededAccount {
  id: number;
}

export interface FoundItemInput {
  title: string;
  category: string;
  venue: string;
  foundLocation: string;
  foundAt: string;
  color: string;
  brand: string;
  tags: string;
  description: string;
}

export interface FoundItem {
  id: number;
  code: string;
  title: string;
  category: string;
  venue: string;
  foundLocation: string;
  foundAt: string;
  color: string;
  brand: string;
  tags: string[];
  description: string;
  finderId: number;
  finderName: string;
  status: ItemStatus;
  claimCount: number;
  latestClaimBand: ConfidenceBand | null;
  latestClaimScore: number | null;
}

export interface ClaimEvidenceInput {
  categoryGuess: string;
  lastSeenLocation: string;
  lastSeenAt: string;
  colorGuess: string;
  brandGuess: string;
  tagGuess: string;
  uniqueMark: string;
  proofSummary: string;
  possessionStory: string;
  contactChannel: string;
  extraNote: string;
}

export interface ConfidenceBreakdown {
  key: string;
  label: string;
  maxPoints: number;
  note: string;
  points: number;
}

export interface ClaimRecord {
  id: number;
  code: string;
  itemId: number;
  itemCode: string;
  itemTitle: string;
  claimantId: number;
  claimantName: string;
  claimantEmail: string;
  status: ClaimStatus;
  createdAt: string;
  updatedAt: string;
  confidenceScore: number;
  confidenceBand: ConfidenceBand;
  evidence: ClaimEvidenceInput;
  reviewNote: string | null;
  lastReviewedByName: string | null;
  requestedHoldHours: number | null;
  breakdown: ConfidenceBreakdown[];
}

export interface ReviewQueueEntry {
  claimId: number;
  claimCode: string;
  itemId: number;
  itemCode: string;
  itemTitle: string;
  claimantName: string;
  status: ClaimStatus;
  confidenceScore: number;
  confidenceBand: ConfidenceBand;
  updatedAt: string;
  note: string;
}

export interface HoldRecord {
  id: number;
  code: string;
  itemId: number;
  claimId: number;
  itemCode: string;
  itemTitle: string;
  claimantName: string;
  deadlineAt: string;
  status: HoldStatus;
  reminderState: ReminderState;
  reminderSentAt: string | null;
  pickedUpAt: string | null;
  overdue: boolean;
  remainingLabel: string;
}

export interface ActivityEntry {
  id: string;
  actorName: string;
  actorRole: string;
  action: string;
  detail: string;
  createdAt: string;
  tone: ActivityTone;
}

export interface WorkspaceData {
  user: SessionUser;
  items: FoundItem[];
  claims: ClaimRecord[];
  holds: HoldRecord[];
  activity: ActivityEntry[];
  reviewQueue: ReviewQueueEntry[];
}

export interface ReviewRequest {
  action: ReviewAction;
  note: string;
  holdHours?: number;
}
