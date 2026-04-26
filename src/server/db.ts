import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import initSqlJs, { Database, SqlJsStatic } from "sql.js";
import {
  ActivityEntry,
  ActivityTone,
  ClaimEvidenceInput,
  ClaimRecord,
  ClaimStatus,
  ConfidenceBand,
  ConfidenceBreakdown,
  FoundItem,
  FoundItemInput,
  HoldRecord,
  ReminderState,
  ReviewAction,
  ReviewQueueEntry,
  SEEDED_ACCOUNTS,
  SEEDED_PASSWORD,
  SessionUser,
  WorkspaceData,
} from "../shared/types";

type DbValue = number | string | null;

type UserRow = {
  email: string;
  id: number;
  name: string;
  password_hash: string;
  role: string;
  title: string;
};

type ItemRow = {
  brand: string;
  category: string;
  color: string;
  created_at: string;
  description: string;
  finder_user_id: number;
  found_at: string;
  found_location: string;
  id: number;
  status: string;
  tags: string;
  title: string;
  updated_at: string;
  venue: string;
};

type ClaimRow = {
  brand_guess: string;
  category_guess: string;
  claimant_email: string;
  claimant_name: string;
  claimant_user_id: number;
  color_guess: string;
  confidence_band: string;
  confidence_breakdown: string;
  confidence_score: number;
  contact_channel: string;
  created_at: string;
  extra_note: string;
  id: number;
  item_id: number;
  item_title: string;
  last_reviewed_by: number | null;
  last_seen_at: string;
  last_seen_location: string;
  possession_story: string;
  proof_summary: string;
  requested_hold_hours: number | null;
  review_note: string | null;
  reviewer_name: string | null;
  status: string;
  tag_guess: string;
  unique_mark: string;
  updated_at: string;
};

type HoldRow = {
  claim_id: number;
  claimant_name: string;
  claimant_user_id: number;
  created_at: string;
  deadline_at: string;
  id: number;
  item_id: number;
  item_title: string;
  picked_up_at: string | null;
  reminder_sent_at: string | null;
  reminder_state: string;
  status: string;
  updated_at: string;
};

type ActivityRow = {
  action: string;
  actor_name: string;
  actor_role: string;
  created_at: string;
  detail: string;
  id: number;
  tone: string;
};

type ScoreResult = {
  band: ConfidenceBand;
  breakdown: ConfidenceBreakdown[];
  score: number;
};

const CURRENT_DB_PATH = path.join(process.cwd(), ".claimpost-data", "claimpost.sqlite");
const HOUR_MS = 1000 * 60 * 60;

const ITEM_STATUS_PRIORITY: Record<string, number> = {
  under_review: 0,
  hold: 1,
  open: 2,
  resolved: 3,
};

const CLAIM_STATUS_PRIORITY: Record<string, number> = {
  submitted: 0,
  needs_info: 1,
  approved: 2,
  rejected: 3,
};

export class AppDb {
  private constructor(
    private readonly db: Database,
    private readonly filePath: string,
    private readonly SQL: SqlJsStatic,
  ) {}

  static async create(): Promise<AppDb> {
    const SQL = await initSqlJs();
    fs.mkdirSync(path.dirname(CURRENT_DB_PATH), { recursive: true });

    const db = fs.existsSync(CURRENT_DB_PATH)
      ? new SQL.Database(fs.readFileSync(CURRENT_DB_PATH))
      : new SQL.Database();

    const appDb = new AppDb(db, CURRENT_DB_PATH, SQL);
    appDb.migrate();
    appDb.seed();
    appDb.persist();
    return appDb;
  }

  login(email: string, password: string): SessionUser | null {
    const normalizedEmail = email.trim().toLowerCase();
    const user = this.firstRow<UserRow>(
      `
        SELECT id, name, email, password_hash, role, title
        FROM users
        WHERE email = ?
      `,
      [normalizedEmail],
    );

    if (!user || user.password_hash !== hashPassword(password)) {
      return null;
    }

    return toSessionUser(user);
  }

  createSession(userId: number): string {
    const token = crypto.randomBytes(24).toString("hex");
    this.execute(
      `
        INSERT INTO sessions (token, user_id, created_at)
        VALUES (?, ?, ?)
      `,
      [token, userId, isoNow()],
    );
    this.persist();
    return token;
  }

  deleteSession(token: string): void {
    this.execute("DELETE FROM sessions WHERE token = ?", [token]);
    this.persist();
  }

  getUserBySession(token: string): SessionUser | null {
    const user = this.firstRow<UserRow>(
      `
        SELECT users.id, users.name, users.email, users.password_hash, users.role, users.title
        FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE sessions.token = ?
      `,
      [token],
    );

    return user ? toSessionUser(user) : null;
  }

  getWorkspace(userId: number): WorkspaceData {
    this.ensureOverdueHolds();

    const user = this.requireUser(userId);
    const itemRows = this.allRows<ItemRow>(
      `
        SELECT *
        FROM found_items
      `,
    );
    const claimRows = this.allRows<ClaimRow>(
      `
        SELECT
          claims.id,
          claims.item_id,
          claims.claimant_user_id,
          claims.status,
          claims.created_at,
          claims.updated_at,
          claims.category_guess,
          claims.last_seen_location,
          claims.last_seen_at,
          claims.color_guess,
          claims.brand_guess,
          claims.tag_guess,
          claims.unique_mark,
          claims.proof_summary,
          claims.possession_story,
          claims.contact_channel,
          claims.extra_note,
          claims.confidence_score,
          claims.confidence_band,
          claims.confidence_breakdown,
          claims.review_note,
          claims.last_reviewed_by,
          claims.requested_hold_hours,
          claimants.name AS claimant_name,
          claimants.email AS claimant_email,
          reviewers.name AS reviewer_name,
          found_items.title AS item_title
        FROM claims
        JOIN users AS claimants ON claimants.id = claims.claimant_user_id
        JOIN found_items ON found_items.id = claims.item_id
        LEFT JOIN users AS reviewers ON reviewers.id = claims.last_reviewed_by
      `,
    );
    const holdRows = this.allRows<HoldRow>(
      `
        SELECT
          holds.id,
          holds.item_id,
          holds.claim_id,
          holds.status,
          holds.deadline_at,
          holds.reminder_state,
          holds.reminder_sent_at,
          holds.picked_up_at,
          holds.created_at,
          holds.updated_at,
          claims.claimant_user_id,
          claimants.name AS claimant_name,
          found_items.title AS item_title
        FROM holds
        JOIN claims ON claims.id = holds.claim_id
        JOIN users AS claimants ON claimants.id = claims.claimant_user_id
        JOIN found_items ON found_items.id = holds.item_id
      `,
    );
    const activityRows = this.allRows<ActivityRow>(
      `
        SELECT
          activity_events.id,
          activity_events.action,
          activity_events.detail,
          activity_events.created_at,
          activity_events.tone,
          users.name AS actor_name,
          users.role AS actor_role
        FROM activity_events
        JOIN users ON users.id = activity_events.actor_user_id
        ORDER BY activity_events.created_at DESC
        LIMIT 28
      `,
    );

    const itemsById = new Map<number, ItemRow>(itemRows.map((item) => [item.id, item]));
    const visibleClaims = claimRows.filter((claim) => {
      if (user.role === "moderator") {
        return true;
      }

      const item = itemsById.get(claim.item_id);
      return claim.claimant_user_id === user.id || item?.finder_user_id === user.id;
    });
    const visibleHolds = holdRows.filter((hold) => {
      if (user.role === "moderator") {
        return true;
      }

      const item = itemsById.get(hold.item_id);
      return hold.claimant_user_id === user.id || item?.finder_user_id === user.id;
    });

    const claimCountByItem = new Map<number, number>();
    const latestClaimByItem = new Map<number, ClaimRow>();

    for (const claim of claimRows) {
      claimCountByItem.set(claim.item_id, (claimCountByItem.get(claim.item_id) ?? 0) + 1);

      const previous = latestClaimByItem.get(claim.item_id);
      if (!previous || Date.parse(claim.updated_at) > Date.parse(previous.updated_at)) {
        latestClaimByItem.set(claim.item_id, claim);
      }
    }

    const items = itemRows
      .map<FoundItem>((item) => ({
        id: item.id,
        code: formatItemCode(item.id),
        title: item.title,
        category: item.category,
        venue: item.venue,
        foundLocation: item.found_location,
        foundAt: item.found_at,
        color: item.color,
        brand: item.brand,
        tags: parseJsonArray(item.tags),
        description: item.description,
        finderId: item.finder_user_id,
        finderName: this.requireUser(item.finder_user_id).name,
        status: item.status as FoundItem["status"],
        claimCount: claimCountByItem.get(item.id) ?? 0,
        latestClaimBand: (latestClaimByItem.get(item.id)?.confidence_band as ConfidenceBand | undefined) ?? null,
        latestClaimScore: latestClaimByItem.get(item.id)?.confidence_score ?? null,
      }))
      .sort((left, right) => {
        const statusDelta =
          (ITEM_STATUS_PRIORITY[left.status] ?? Number.MAX_SAFE_INTEGER) -
          (ITEM_STATUS_PRIORITY[right.status] ?? Number.MAX_SAFE_INTEGER);

        if (statusDelta !== 0) {
          return statusDelta;
        }

        return Date.parse(right.foundAt) - Date.parse(left.foundAt);
      });

    const claims = visibleClaims
      .map<ClaimRecord>((claim) => ({
        id: claim.id,
        code: formatClaimCode(claim.id),
        itemId: claim.item_id,
        itemCode: formatItemCode(claim.item_id),
        itemTitle: claim.item_title,
        claimantId: claim.claimant_user_id,
        claimantName: claim.claimant_name,
        claimantEmail: claim.claimant_email,
        status: claim.status as ClaimStatus,
        createdAt: claim.created_at,
        updatedAt: claim.updated_at,
        confidenceScore: claim.confidence_score,
        confidenceBand: claim.confidence_band as ConfidenceBand,
        evidence: {
          categoryGuess: claim.category_guess,
          lastSeenLocation: claim.last_seen_location,
          lastSeenAt: claim.last_seen_at,
          colorGuess: claim.color_guess,
          brandGuess: claim.brand_guess,
          tagGuess: claim.tag_guess,
          uniqueMark: claim.unique_mark,
          proofSummary: claim.proof_summary,
          possessionStory: claim.possession_story,
          contactChannel: claim.contact_channel,
          extraNote: claim.extra_note,
        },
        reviewNote: claim.review_note,
        lastReviewedByName: claim.reviewer_name,
        requestedHoldHours: claim.requested_hold_hours,
        breakdown: parseBreakdown(claim.confidence_breakdown),
      }))
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));

    const holds = visibleHolds
      .map<HoldRecord>((hold) => {
        const overdue = hold.status === "active" && Date.parse(hold.deadline_at) < Date.now();

        return {
          id: hold.id,
          code: formatHoldCode(hold.id),
          itemId: hold.item_id,
          claimId: hold.claim_id,
          itemCode: formatItemCode(hold.item_id),
          itemTitle: hold.item_title,
          claimantName: hold.claimant_name,
          deadlineAt: hold.deadline_at,
          status: hold.status as HoldRecord["status"],
          reminderState: hold.reminder_state as ReminderState,
          reminderSentAt: hold.reminder_sent_at,
          pickedUpAt: hold.picked_up_at,
          overdue,
          remainingLabel: formatRemainingLabel(
            hold.deadline_at,
            hold.status as HoldRecord["status"],
            hold.picked_up_at,
          ),
        };
      })
      .sort((left, right) => {
        const leftRank = left.status === "active" ? (left.overdue ? 0 : 1) : 2;
        const rightRank = right.status === "active" ? (right.overdue ? 0 : 1) : 2;

        if (leftRank !== rightRank) {
          return leftRank - rightRank;
        }

        return Date.parse(left.deadlineAt) - Date.parse(right.deadlineAt);
      });

    const activity = activityRows.map<ActivityEntry>((activityRow) => ({
      id: `event-${activityRow.id}`,
      actorName: activityRow.actor_name,
      actorRole: titleizeRole(activityRow.actor_role),
      action: activityRow.action,
      detail: activityRow.detail,
      createdAt: activityRow.created_at,
      tone: activityRow.tone as ActivityTone,
    }));

    const reviewQueue =
      user.role === "moderator"
        ? claims
            .filter((claim) => claim.status === "submitted" || claim.status === "needs_info")
            .map<ReviewQueueEntry>((claim) => ({
              claimId: claim.id,
              claimCode: claim.code,
              itemId: claim.itemId,
              itemCode: claim.itemCode,
              itemTitle: claim.itemTitle,
              claimantName: claim.claimantName,
              status: claim.status,
              confidenceScore: claim.confidenceScore,
              confidenceBand: claim.confidenceBand,
              updatedAt: claim.updatedAt,
              note:
                claim.reviewNote ??
                (claim.confidenceBand === "high"
                  ? "Strong evidence packet waiting on moderator action."
                  : "Needs a careful check across the evidence fields."),
            }))
            .sort((left, right) => {
              const statusDelta =
                (CLAIM_STATUS_PRIORITY[left.status] ?? Number.MAX_SAFE_INTEGER) -
                (CLAIM_STATUS_PRIORITY[right.status] ?? Number.MAX_SAFE_INTEGER);

              if (statusDelta !== 0) {
                return statusDelta;
              }

              if (right.confidenceScore !== left.confidenceScore) {
                return right.confidenceScore - left.confidenceScore;
              }

              return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
            })
        : [];

    return {
      user,
      items,
      claims,
      holds,
      activity,
      reviewQueue,
    };
  }

  createFoundItem(userId: number, input: FoundItemInput): WorkspaceData {
    const user = this.requireUser(userId);
    if (user.role === "claimant") {
      throw new Error("Claimants cannot log found items.");
    }

    const normalized = normalizeFoundItemInput(input);
    assertFoundItemInput(normalized);

    const now = isoNow();
    const tags = JSON.stringify(parseTagText(normalized.tags));
    this.execute(
      `
        INSERT INTO found_items (
          title,
          category,
          venue,
          found_location,
          found_at,
          color,
          brand,
          tags,
          description,
          finder_user_id,
          status,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
      `,
      [
        normalized.title,
        normalized.category,
        normalized.venue,
        normalized.foundLocation,
        normalized.foundAt,
        normalized.color,
        normalized.brand,
        tags,
        normalized.description,
        userId,
        now,
        now,
      ],
    );
    const itemId = this.lastInsertRowId();

    this.addActivity(
      userId,
      "logged intake",
      `${user.name} logged ${normalized.title} into the ClaimPost board from ${normalized.venue}.`,
      "accent",
      {
        itemId,
      },
    );
    this.persist();
    return this.getWorkspace(userId);
  }

  createClaim(userId: number, itemId: number, input: ClaimEvidenceInput): WorkspaceData {
    const user = this.requireUser(userId);
    const item = this.requireItem(itemId);

    if (item.finder_user_id === userId) {
      throw new Error("You cannot claim an item you logged into intake.");
    }

    if (item.status === "resolved") {
      throw new Error("This item has already been resolved.");
    }

    if (item.status === "hold") {
      throw new Error("This item is already on pickup hold.");
    }

    const normalized = normalizeEvidenceInput(input);
    assertEvidenceInput(normalized);

    const existingClaim = this.firstRow<{ id: number }>(
      `
        SELECT id
        FROM claims
        WHERE claimant_user_id = ? AND item_id = ? AND status IN ('submitted', 'needs_info', 'approved')
      `,
      [userId, itemId],
    );

    if (existingClaim) {
      throw new Error("You already have an active claim packet for this item.");
    }

    const score = scoreClaim(item, normalized);
    const now = isoNow();

    this.execute(
      `
        INSERT INTO claims (
          item_id,
          claimant_user_id,
          status,
          created_at,
          updated_at,
          category_guess,
          last_seen_location,
          last_seen_at,
          color_guess,
          brand_guess,
          tag_guess,
          unique_mark,
          proof_summary,
          possession_story,
          contact_channel,
          extra_note,
          confidence_score,
          confidence_band,
          confidence_breakdown,
          review_note,
          last_reviewed_by,
          requested_hold_hours
        )
        VALUES (?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
      `,
      [
        itemId,
        userId,
        now,
        now,
        normalized.categoryGuess,
        normalized.lastSeenLocation,
        normalized.lastSeenAt,
        normalized.colorGuess,
        normalized.brandGuess,
        normalized.tagGuess,
        normalized.uniqueMark,
        normalized.proofSummary,
        normalized.possessionStory,
        normalized.contactChannel,
        normalized.extraNote,
        score.score,
        score.band,
        JSON.stringify(score.breakdown),
      ],
    );
    const claimId = this.lastInsertRowId();
    this.refreshItemStatus(itemId);

    this.addActivity(
      userId,
      "submitted claim",
      `${user.name} filed ${formatClaimCode(claimId)} on ${item.title} with a ${score.score}% evidence score.`,
      toneFromBand(score.band),
      {
        claimId,
        itemId,
      },
    );
    this.persist();
    return this.getWorkspace(userId);
  }

  updateClaimEvidence(userId: number, claimId: number, input: ClaimEvidenceInput): WorkspaceData {
    const user = this.requireUser(userId);
    const claim = this.requireClaim(claimId);

    if (claim.claimant_user_id !== userId) {
      throw new Error("You can only update your own claim packets.");
    }

    if (claim.status === "approved" || claim.status === "rejected") {
      throw new Error("This claim can no longer be changed.");
    }

    const item = this.requireItem(claim.item_id);
    const normalized = normalizeEvidenceInput(input);
    assertEvidenceInput(normalized);
    const score = scoreClaim(item, normalized);
    const now = isoNow();

    this.execute(
      `
        UPDATE claims
        SET
          status = 'submitted',
          updated_at = ?,
          category_guess = ?,
          last_seen_location = ?,
          last_seen_at = ?,
          color_guess = ?,
          brand_guess = ?,
          tag_guess = ?,
          unique_mark = ?,
          proof_summary = ?,
          possession_story = ?,
          contact_channel = ?,
          extra_note = ?,
          confidence_score = ?,
          confidence_band = ?,
          confidence_breakdown = ?
        WHERE id = ?
      `,
      [
        now,
        normalized.categoryGuess,
        normalized.lastSeenLocation,
        normalized.lastSeenAt,
        normalized.colorGuess,
        normalized.brandGuess,
        normalized.tagGuess,
        normalized.uniqueMark,
        normalized.proofSummary,
        normalized.possessionStory,
        normalized.contactChannel,
        normalized.extraNote,
        score.score,
        score.band,
        JSON.stringify(score.breakdown),
        claimId,
      ],
    );
    this.refreshItemStatus(claim.item_id);

    this.addActivity(
      userId,
      "updated packet",
      `${user.name} refreshed the evidence on ${formatClaimCode(claimId)} and pushed it back into the review queue.`,
      "accent",
      {
        claimId,
        itemId: claim.item_id,
      },
    );
    this.persist();
    return this.getWorkspace(userId);
  }

  reviewClaim(userId: number, claimId: number, action: ReviewAction, note: string, holdHours = 48): WorkspaceData {
    const moderator = this.requireUser(userId);
    if (moderator.role !== "moderator") {
      throw new Error("Only moderators can review claim packets.");
    }

    const claim = this.requireClaim(claimId);
    const item = this.requireItem(claim.item_id);
    const now = isoNow();
    const reviewNote = note.trim() || defaultReviewNote(action);

    if (action === "approve") {
      const boundedHours = [24, 48, 72].includes(holdHours) ? holdHours : 48;

      this.execute(
        `
          UPDATE claims
          SET status = 'approved', updated_at = ?, review_note = ?, last_reviewed_by = ?, requested_hold_hours = ?
          WHERE id = ?
        `,
        [now, reviewNote, userId, boundedHours, claimId],
      );
      this.execute(
        `
          UPDATE claims
          SET status = 'rejected', updated_at = ?, review_note = 'Another claim packet was approved for pickup.', last_reviewed_by = ?
          WHERE item_id = ? AND id <> ? AND status IN ('submitted', 'needs_info')
        `,
        [now, userId, claim.item_id, claimId],
      );
      const deadlineAt = new Date(Date.now() + boundedHours * HOUR_MS).toISOString();
      this.execute(
        `
          INSERT INTO holds (
            item_id,
            claim_id,
            status,
            deadline_at,
            reminder_state,
            reminder_sent_at,
            picked_up_at,
            created_at,
            updated_at
          )
          VALUES (?, ?, 'active', ?, 'pending', NULL, NULL, ?, ?)
        `,
        [claim.item_id, claimId, deadlineAt, now, now],
      );
      const holdId = this.lastInsertRowId();

      this.addActivity(
        userId,
        "approved claim",
        `${moderator.name} approved ${formatClaimCode(claimId)} for ${item.title} and opened a ${boundedHours}h pickup hold.`,
        "success",
        {
          claimId,
          holdId,
          itemId: claim.item_id,
        },
      );
    } else if (action === "request_more_info") {
      this.execute(
        `
          UPDATE claims
          SET status = 'needs_info', updated_at = ?, review_note = ?, last_reviewed_by = ?, requested_hold_hours = NULL
          WHERE id = ?
        `,
        [now, reviewNote, userId, claimId],
      );

      this.addActivity(
        userId,
        "requested more info",
        `${moderator.name} requested more evidence on ${formatClaimCode(claimId)} for ${item.title}.`,
        "warning",
        {
          claimId,
          itemId: claim.item_id,
        },
      );
    } else {
      this.execute(
        `
          UPDATE claims
          SET status = 'rejected', updated_at = ?, review_note = ?, last_reviewed_by = ?, requested_hold_hours = NULL
          WHERE id = ?
        `,
        [now, reviewNote, userId, claimId],
      );

      this.addActivity(
        userId,
        "rejected claim",
        `${moderator.name} rejected ${formatClaimCode(claimId)} for ${item.title}.`,
        "danger",
        {
          claimId,
          itemId: claim.item_id,
        },
      );
    }

    this.refreshItemStatus(claim.item_id);
    this.persist();
    return this.getWorkspace(userId);
  }

  sendHoldReminder(userId: number, holdId: number): WorkspaceData {
    const moderator = this.requireUser(userId);
    if (moderator.role !== "moderator") {
      throw new Error("Only moderators can send hold reminders.");
    }

    const hold = this.requireHold(holdId);
    if (hold.status !== "active") {
      throw new Error("This hold is no longer active.");
    }

    const now = isoNow();
    const overdue = Date.parse(hold.deadline_at) < Date.now();
    const reminderState: ReminderState = overdue ? "overdue" : "sent";

    this.execute(
      `
        UPDATE holds
        SET reminder_state = ?, reminder_sent_at = ?, updated_at = ?
        WHERE id = ?
      `,
      [reminderState, now, now, holdId],
    );

    this.addActivity(
      userId,
      overdue ? "sent overdue ping" : "sent reminder",
      overdue
        ? `${moderator.name} sent an overdue pickup reminder for ${hold.item_title}.`
        : `${moderator.name} sent a pickup reminder for ${hold.item_title}.`,
      overdue ? "warning" : "accent",
      {
        claimId: hold.claim_id,
        holdId,
        itemId: hold.item_id,
      },
    );

    this.persist();
    return this.getWorkspace(userId);
  }

  completePickup(userId: number, holdId: number): WorkspaceData {
    const moderator = this.requireUser(userId);
    if (moderator.role !== "moderator") {
      throw new Error("Only moderators can close pickup holds.");
    }

    const hold = this.requireHold(holdId);
    if (hold.status !== "active") {
      throw new Error("This hold is no longer active.");
    }

    const now = isoNow();
    this.execute(
      `
        UPDATE holds
        SET status = 'picked_up', reminder_state = 'completed', picked_up_at = ?, updated_at = ?
        WHERE id = ?
      `,
      [now, now, holdId],
    );
    this.execute(
      `
        UPDATE found_items
        SET status = 'resolved', updated_at = ?
        WHERE id = ?
      `,
      [now, hold.item_id],
    );

    this.addActivity(
      userId,
      "closed pickup",
      `${moderator.name} marked ${hold.item_title} as picked up and closed ${formatHoldCode(holdId)}.`,
      "success",
      {
        claimId: hold.claim_id,
        holdId,
        itemId: hold.item_id,
      },
    );

    this.persist();
    return this.getWorkspace(userId);
  }

  private requireUser(userId: number): SessionUser {
    const user = this.firstRow<UserRow>(
      `
        SELECT id, name, email, password_hash, role, title
        FROM users
        WHERE id = ?
      `,
      [userId],
    );

    if (!user) {
      throw new Error("User not found.");
    }

    return toSessionUser(user);
  }

  private requireItem(itemId: number): ItemRow {
    const item = this.firstRow<ItemRow>("SELECT * FROM found_items WHERE id = ?", [itemId]);
    if (!item) {
      throw new Error("Item not found.");
    }

    return item;
  }

  private requireClaim(claimId: number): ClaimRow {
    const claim = this.firstRow<ClaimRow>(
      `
        SELECT
          claims.id,
          claims.item_id,
          claims.claimant_user_id,
          claims.status,
          claims.created_at,
          claims.updated_at,
          claims.category_guess,
          claims.last_seen_location,
          claims.last_seen_at,
          claims.color_guess,
          claims.brand_guess,
          claims.tag_guess,
          claims.unique_mark,
          claims.proof_summary,
          claims.possession_story,
          claims.contact_channel,
          claims.extra_note,
          claims.confidence_score,
          claims.confidence_band,
          claims.confidence_breakdown,
          claims.review_note,
          claims.last_reviewed_by,
          claims.requested_hold_hours,
          claimants.name AS claimant_name,
          claimants.email AS claimant_email,
          reviewers.name AS reviewer_name,
          found_items.title AS item_title
        FROM claims
        JOIN users AS claimants ON claimants.id = claims.claimant_user_id
        JOIN found_items ON found_items.id = claims.item_id
        LEFT JOIN users AS reviewers ON reviewers.id = claims.last_reviewed_by
        WHERE claims.id = ?
      `,
      [claimId],
    );

    if (!claim) {
      throw new Error("Claim not found.");
    }

    return claim;
  }

  private requireHold(holdId: number): HoldRow {
    const hold = this.firstRow<HoldRow>(
      `
        SELECT
          holds.id,
          holds.item_id,
          holds.claim_id,
          holds.status,
          holds.deadline_at,
          holds.reminder_state,
          holds.reminder_sent_at,
          holds.picked_up_at,
          holds.created_at,
          holds.updated_at,
          claims.claimant_user_id,
          claimants.name AS claimant_name,
          found_items.title AS item_title
        FROM holds
        JOIN claims ON claims.id = holds.claim_id
        JOIN users AS claimants ON claimants.id = claims.claimant_user_id
        JOIN found_items ON found_items.id = holds.item_id
        WHERE holds.id = ?
      `,
      [holdId],
    );

    if (!hold) {
      throw new Error("Hold not found.");
    }

    return hold;
  }

  private addActivity(
    actorUserId: number,
    action: string,
    detail: string,
    tone: ActivityTone,
    refs: { claimId?: number; holdId?: number; itemId?: number } = {},
    createdAt = isoNow(),
  ): void {
    this.execute(
      `
        INSERT INTO activity_events (
          actor_user_id,
          item_id,
          claim_id,
          hold_id,
          action,
          detail,
          tone,
          created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [actorUserId, refs.itemId ?? null, refs.claimId ?? null, refs.holdId ?? null, action, detail, tone, createdAt],
    );
  }

  private refreshItemStatus(itemId: number): void {
    const now = isoNow();
    const activeHold = this.firstRow<{ id: number }>(
      `
        SELECT id
        FROM holds
        WHERE item_id = ? AND status = 'active'
        LIMIT 1
      `,
      [itemId],
    );
    const pickedUpHold = this.firstRow<{ id: number }>(
      `
        SELECT id
        FROM holds
        WHERE item_id = ? AND status = 'picked_up'
        LIMIT 1
      `,
      [itemId],
    );
    const pendingClaim = this.firstRow<{ id: number }>(
      `
        SELECT id
        FROM claims
        WHERE item_id = ? AND status IN ('submitted', 'needs_info')
        LIMIT 1
      `,
      [itemId],
    );

    const nextStatus = activeHold ? "hold" : pickedUpHold ? "resolved" : pendingClaim ? "under_review" : "open";

    this.execute(
      `
        UPDATE found_items
        SET status = ?, updated_at = ?
        WHERE id = ?
      `,
      [nextStatus, now, itemId],
    );
  }

  private ensureOverdueHolds(): void {
    const overdueIds = this.allRows<{ id: number }>(
      `
        SELECT id
        FROM holds
        WHERE status = 'active' AND deadline_at < ? AND reminder_state <> 'completed'
      `,
      [isoNow()],
    );

    if (overdueIds.length === 0) {
      return;
    }

    const now = isoNow();
    for (const row of overdueIds) {
      this.execute(
        `
          UPDATE holds
          SET reminder_state = 'overdue', updated_at = ?
          WHERE id = ?
        `,
        [now, row.id],
      );
    }
    this.persist();
  }

  private seed(): void {
    const userCount = this.firstRow<{ count: number }>("SELECT COUNT(*) AS count FROM users");
    if ((userCount?.count ?? 0) > 0) {
      return;
    }

    for (const account of SEEDED_ACCOUNTS) {
      this.execute(
        `
          INSERT INTO users (name, email, password_hash, role, title, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `,
        [account.name, account.email, hashPassword(SEEDED_PASSWORD), account.role, account.title, "2026-04-25T20:30:00Z"],
      );
    }

    const usersByEmail = new Map<string, SessionUser>(
      SEEDED_ACCOUNTS.map((account) => [account.email, this.requireUserByEmail(account.email)]),
    );
    const obrera = usersByEmail.get("obrera@claimpost.local")!;
    const riley = usersByEmail.get("riley@claimpost.local")!;
    const sam = usersByEmail.get("sam@claimpost.local")!;
    const priya = usersByEmail.get("priya@claimpost.local")!;

    const bagId = this.seedItem(
      riley.id,
      {
        title: "Matte black messenger bag",
        category: "bag",
        venue: "Northlight Hall",
        foundLocation: "Atrium coat rail by volunteer check-in",
        foundAt: "2026-04-25T21:15:00Z",
        color: "matte black",
        brand: "Topo Designs",
        tags: "silver buckle, spiral notebook, transit pass",
        description: "Soft-sided messenger with a bright orange pen tucked into the inner sleeve.",
      },
      "2026-04-25T21:17:00Z",
    );
    const earbudsId = this.seedItem(
      riley.id,
      {
        title: "Pearl earbud case",
        category: "electronics",
        venue: "Northlight Hall",
        foundLocation: "Stage-left cable run",
        foundAt: "2026-04-25T23:05:00Z",
        color: "white pearl",
        brand: "Apple",
        tags: "silicone sleeve, initials mk, lavender sticker",
        description: "Small wireless earbud case with a faint scuff near the hinge.",
      },
      "2026-04-25T23:08:00Z",
    );
    const bottleId = this.seedItem(
      riley.id,
      {
        title: "Teal steel water bottle",
        category: "bottle",
        venue: "Canopy Courtyard",
        foundLocation: "Rooftop bench near projector cart",
        foundAt: "2026-04-26T00:20:00Z",
        color: "teal",
        brand: "Hydro Flask",
        tags: "climbing stickers, dented lid, carabiner loop",
        description: "Insulated bottle with two climbing stickers and a dent along the lid ridge.",
      },
      "2026-04-26T00:22:00Z",
    );
    const scarfId = this.seedItem(
      riley.id,
      {
        title: "Burgundy wool scarf",
        category: "accessory",
        venue: "Northlight Hall",
        foundLocation: "Community desk lamp shelf",
        foundAt: "2026-04-24T19:40:00Z",
        color: "burgundy",
        brand: "Unknown",
        tags: "brass moon pin, cedar scent, hand-stitched edge",
        description: "Soft scarf with a brass moon pin clipped into the fold.",
      },
      "2026-04-24T19:44:00Z",
    );
    const cameraId = this.seedItem(
      riley.id,
      {
        title: "Silver film camera",
        category: "camera",
        venue: "Workshop Annex",
        foundLocation: "Edit suite stool by outlet strip",
        foundAt: "2026-04-25T18:35:00Z",
        color: "silver",
        brand: "Olympus",
        tags: "blue strap, label tape, half-used roll",
        description: "Compact film camera with worn label tape and a blue woven strap.",
      },
      "2026-04-25T18:37:00Z",
    );

    const bagClaimId = this.seedClaim(
      bagId,
      sam.id,
      {
        categoryGuess: "bag",
        lastSeenLocation: "Atrium coat rail by volunteer check-in",
        lastSeenAt: "2026-04-25T21:00:00Z",
        colorGuess: "black",
        brandGuess: "Topo Designs",
        tagGuess: "silver buckle, spiral notebook, transit pass",
        uniqueMark: "Orange pen inside the sleeve pocket.",
        proofSummary: "I can identify the notebook cover and the initials on the transit card.",
        possessionStory: "I dropped it after helping stack chairs and moved back to the stage before noticing.",
        contactChannel: "Signal: sam-ortega",
        extraNote: "Available for pickup tomorrow morning.",
      },
      {
        createdAt: "2026-04-25T21:58:00Z",
        reviewedBy: obrera.id,
        reviewNote: "Evidence packet matches the intake notes. Open a 48h hold.",
        status: "approved",
      },
    );
    const bagHoldId = this.seedHold(
      bagId,
      bagClaimId,
      {
        createdAt: "2026-04-25T22:11:00Z",
        deadlineAt: "2026-04-27T18:00:00Z",
        reminderState: "pending",
        status: "active",
      },
    );

    const earbudsClaimId = this.seedClaim(
      earbudsId,
      priya.id,
      {
        categoryGuess: "earbuds",
        lastSeenLocation: "Near the front row seats",
        lastSeenAt: "2026-04-25T22:40:00Z",
        colorGuess: "white",
        brandGuess: "Apple",
        tagGuess: "silicone case",
        uniqueMark: "The case has a sticker, but I don't remember the color.",
        proofSummary: "I can describe the fit of the sleeve if prompted.",
        possessionStory: "I set it down before helping with the projector switch.",
        contactChannel: "SMS: 555-0140",
        extraNote: "Happy to answer follow-up questions.",
      },
      {
        createdAt: "2026-04-25T23:28:00Z",
        reviewedBy: obrera.id,
        reviewNote: "Need the sticker color or the initials under the sleeve before releasing.",
        status: "needs_info",
      },
    );

    const cameraRejectedClaimId = this.seedClaim(
      cameraId,
      priya.id,
      {
        categoryGuess: "camera",
        lastSeenLocation: "Workshop lobby table",
        lastSeenAt: "2026-04-25T15:00:00Z",
        colorGuess: "black",
        brandGuess: "Canon",
        tagGuess: "tripod, SD card",
        uniqueMark: "Might have a cracked screen.",
        proofSummary: "I bought it at a flea market a few years ago.",
        possessionStory: "I think I left it somewhere near the workshop.",
        contactChannel: "Signal: priya-d",
        extraNote: "No extra proof right now.",
      },
      {
        createdAt: "2026-04-25T19:20:00Z",
        reviewedBy: obrera.id,
        reviewNote: "Details do not line up with the intake description.",
        status: "rejected",
      },
    );

    const cameraClaimId = this.seedClaim(
      cameraId,
      sam.id,
      {
        categoryGuess: "camera",
        lastSeenLocation: "Edit suite stool by outlet strip",
        lastSeenAt: "2026-04-25T18:20:00Z",
        colorGuess: "silver",
        brandGuess: "Olympus",
        tagGuess: "blue strap, label tape, half-used roll",
        uniqueMark: "The label tape says 'set b' in black marker.",
        proofSummary: "I can name the film stock and the scratch along the rewind knob.",
        possessionStory: "I left it charging my phone on the stool while exporting stills.",
        contactChannel: "Signal: sam-ortega",
        extraNote: "Can pick up tonight if approved.",
      },
      {
        createdAt: "2026-04-25T20:40:00Z",
        status: "submitted",
      },
    );

    const scarfClaimId = this.seedClaim(
      scarfId,
      priya.id,
      {
        categoryGuess: "scarf",
        lastSeenLocation: "Community desk lamp shelf",
        lastSeenAt: "2026-04-24T19:20:00Z",
        colorGuess: "burgundy",
        brandGuess: "Unknown",
        tagGuess: "brass moon pin, cedar scent",
        uniqueMark: "There is hand stitching at one end.",
        proofSummary: "I can identify the moon pin and the woven edge pattern.",
        possessionStory: "I left it on the desk while checking out zines.",
        contactChannel: "SMS: 555-0198",
        extraNote: "Please hold if still available.",
      },
      {
        createdAt: "2026-04-24T20:05:00Z",
        reviewedBy: obrera.id,
        reviewNote: "Approved, but pickup is overdue and needs a reminder ping.",
        status: "approved",
      },
    );
    const scarfHoldId = this.seedHold(
      scarfId,
      scarfClaimId,
      {
        createdAt: "2026-04-24T20:10:00Z",
        deadlineAt: "2026-04-25T15:00:00Z",
        reminderState: "overdue",
        reminderSentAt: "2026-04-25T18:30:00Z",
        status: "active",
      },
    );

    this.addActivity(
      riley.id,
      "logged intake",
      "Riley Chen logged the messenger bag into ClaimPost from Northlight Hall intake.",
      "accent",
      { itemId: bagId },
      "2026-04-25T21:17:00Z",
    );
    this.addActivity(
      sam.id,
      "submitted claim",
      `Sam Ortega filed ${formatClaimCode(bagClaimId)} on the messenger bag with a high-confidence packet.`,
      "success",
      { itemId: bagId, claimId: bagClaimId },
      "2026-04-25T21:58:00Z",
    );
    this.addActivity(
      obrera.id,
      "approved claim",
      `Obrera approved ${formatClaimCode(bagClaimId)} and opened ${formatHoldCode(bagHoldId)} for pickup.`,
      "success",
      { itemId: bagId, claimId: bagClaimId, holdId: bagHoldId },
      "2026-04-25T22:11:00Z",
    );
    this.addActivity(
      priya.id,
      "submitted claim",
      `Priya Das filed ${formatClaimCode(earbudsClaimId)} for the earbud case.`,
      "accent",
      { itemId: earbudsId, claimId: earbudsClaimId },
      "2026-04-25T23:28:00Z",
    );
    this.addActivity(
      obrera.id,
      "requested more info",
      `Obrera sent ${formatClaimCode(earbudsClaimId)} back for more evidence on the earbud case.`,
      "warning",
      { itemId: earbudsId, claimId: earbudsClaimId },
      "2026-04-25T23:40:00Z",
    );
    this.addActivity(
      obrera.id,
      "rejected claim",
      `Obrera rejected ${formatClaimCode(cameraRejectedClaimId)} after the camera details failed matching.`,
      "danger",
      { itemId: cameraId, claimId: cameraRejectedClaimId },
      "2026-04-25T19:33:00Z",
    );
    this.addActivity(
      sam.id,
      "submitted claim",
      `Sam Ortega filed ${formatClaimCode(cameraClaimId)} and pushed the camera into the moderator queue.`,
      "accent",
      { itemId: cameraId, claimId: cameraClaimId },
      "2026-04-25T20:40:00Z",
    );
    this.addActivity(
      obrera.id,
      "sent overdue ping",
      `Obrera marked ${formatHoldCode(scarfHoldId)} overdue and sent a reminder for the burgundy scarf.`,
      "warning",
      { itemId: scarfId, claimId: scarfClaimId, holdId: scarfHoldId },
      "2026-04-25T18:30:00Z",
    );

    for (const itemId of [bagId, earbudsId, bottleId, scarfId, cameraId]) {
      this.refreshItemStatus(itemId);
    }
  }

  private seedItem(finderUserId: number, input: FoundItemInput, createdAt: string): number {
    const normalized = normalizeFoundItemInput(input);
    this.execute(
      `
        INSERT INTO found_items (
          title,
          category,
          venue,
          found_location,
          found_at,
          color,
          brand,
          tags,
          description,
          finder_user_id,
          status,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
      `,
      [
        normalized.title,
        normalized.category,
        normalized.venue,
        normalized.foundLocation,
        normalized.foundAt,
        normalized.color,
        normalized.brand,
        JSON.stringify(parseTagText(normalized.tags)),
        normalized.description,
        finderUserId,
        createdAt,
        createdAt,
      ],
    );
    return this.lastInsertRowId();
  }

  private seedClaim(
    itemId: number,
    claimantUserId: number,
    evidence: ClaimEvidenceInput,
    options: {
      createdAt: string;
      reviewedBy?: number;
      reviewNote?: string;
      status: ClaimStatus;
    },
  ): number {
    const item = this.requireItem(itemId);
    const normalized = normalizeEvidenceInput(evidence);
    const score = scoreClaim(item, normalized);

    this.execute(
      `
        INSERT INTO claims (
          item_id,
          claimant_user_id,
          status,
          created_at,
          updated_at,
          category_guess,
          last_seen_location,
          last_seen_at,
          color_guess,
          brand_guess,
          tag_guess,
          unique_mark,
          proof_summary,
          possession_story,
          contact_channel,
          extra_note,
          confidence_score,
          confidence_band,
          confidence_breakdown,
          review_note,
          last_reviewed_by,
          requested_hold_hours
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        itemId,
        claimantUserId,
        options.status,
        options.createdAt,
        options.createdAt,
        normalized.categoryGuess,
        normalized.lastSeenLocation,
        normalized.lastSeenAt,
        normalized.colorGuess,
        normalized.brandGuess,
        normalized.tagGuess,
        normalized.uniqueMark,
        normalized.proofSummary,
        normalized.possessionStory,
        normalized.contactChannel,
        normalized.extraNote,
        score.score,
        score.band,
        JSON.stringify(score.breakdown),
        options.reviewNote ?? null,
        options.reviewedBy ?? null,
        options.status === "approved" ? 48 : null,
      ],
    );

    return this.lastInsertRowId();
  }

  private seedHold(
    itemId: number,
    claimId: number,
    options: {
      createdAt: string;
      deadlineAt: string;
      reminderSentAt?: string;
      reminderState: ReminderState;
      status: HoldRecord["status"];
    },
  ): number {
    this.execute(
      `
        INSERT INTO holds (
          item_id,
          claim_id,
          status,
          deadline_at,
          reminder_state,
          reminder_sent_at,
          picked_up_at,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `,
      [
        itemId,
        claimId,
        options.status,
        options.deadlineAt,
        options.reminderState,
        options.reminderSentAt ?? null,
        options.createdAt,
        options.createdAt,
      ],
    );

    return this.lastInsertRowId();
  }

  private requireUserByEmail(email: string): SessionUser {
    const row = this.firstRow<UserRow>(
      `
        SELECT id, name, email, password_hash, role, title
        FROM users
        WHERE email = ?
      `,
      [email],
    );

    if (!row) {
      throw new Error(`Seed user missing: ${email}`);
    }

    return toSessionUser(row);
  }

  private migrate(): void {
    this.execute(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    this.execute(`
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    this.execute(`
      CREATE TABLE IF NOT EXISTS found_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        venue TEXT NOT NULL,
        found_location TEXT NOT NULL,
        found_at TEXT NOT NULL,
        color TEXT NOT NULL,
        brand TEXT NOT NULL,
        tags TEXT NOT NULL,
        description TEXT NOT NULL,
        finder_user_id INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    this.execute(`
      CREATE TABLE IF NOT EXISTS claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL,
        claimant_user_id INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        category_guess TEXT NOT NULL,
        last_seen_location TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        color_guess TEXT NOT NULL,
        brand_guess TEXT NOT NULL,
        tag_guess TEXT NOT NULL,
        unique_mark TEXT NOT NULL,
        proof_summary TEXT NOT NULL,
        possession_story TEXT NOT NULL,
        contact_channel TEXT NOT NULL,
        extra_note TEXT NOT NULL,
        confidence_score INTEGER NOT NULL,
        confidence_band TEXT NOT NULL,
        confidence_breakdown TEXT NOT NULL,
        review_note TEXT,
        last_reviewed_by INTEGER,
        requested_hold_hours INTEGER
      )
    `);
    this.execute(`
      CREATE TABLE IF NOT EXISTS holds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL,
        claim_id INTEGER NOT NULL,
        status TEXT NOT NULL,
        deadline_at TEXT NOT NULL,
        reminder_state TEXT NOT NULL,
        reminder_sent_at TEXT,
        picked_up_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    this.execute(`
      CREATE TABLE IF NOT EXISTS activity_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_user_id INTEGER NOT NULL,
        item_id INTEGER,
        claim_id INTEGER,
        hold_id INTEGER,
        action TEXT NOT NULL,
        detail TEXT NOT NULL,
        tone TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
  }

  private execute(sql: string, params: DbValue[] = []): void {
    const statement = this.db.prepare(sql);
    try {
      statement.run(params);
    } finally {
      statement.free();
    }
  }

  private allRows<T>(sql: string, params: DbValue[] = []): T[] {
    const statement = this.db.prepare(sql, params);
    const rows: T[] = [];

    try {
      while (statement.step()) {
        rows.push(statement.getAsObject() as T);
      }
      return rows;
    } finally {
      statement.free();
    }
  }

  private firstRow<T>(sql: string, params: DbValue[] = []): T | null {
    const statement = this.db.prepare(sql, params);

    try {
      if (!statement.step()) {
        return null;
      }
      return statement.getAsObject() as T;
    } finally {
      statement.free();
    }
  }

  private lastInsertRowId(): number {
    return this.firstRow<{ id: number }>("SELECT last_insert_rowid() AS id")?.id ?? 0;
  }

  private persist(): void {
    fs.writeFileSync(this.filePath, Buffer.from(this.db.export()));
  }
}

function scoreClaim(item: ItemRow, evidence: ClaimEvidenceInput): ScoreResult {
  const itemText = [item.tags, item.description, item.title, item.found_location, item.venue].join(" ");
  const breakdown: ConfidenceBreakdown[] = [
    scoreExactish("category", "Category", evidence.categoryGuess, item.category, 14),
    scoreExactish("location", "Location", evidence.lastSeenLocation, `${item.found_location} ${item.venue}`, 18),
    scoreDateWindow(item.found_at, evidence.lastSeenAt, 16),
    scoreExactish("color", "Color", evidence.colorGuess, item.color, 10),
    scoreExactish("brand", "Brand", evidence.brandGuess, item.brand, 12),
    scoreOverlap("tags", "Tags", `${evidence.tagGuess} ${evidence.uniqueMark}`, item.tags, 18),
    scoreProof(
      `${evidence.uniqueMark} ${evidence.proofSummary} ${evidence.possessionStory} ${evidence.extraNote}`,
      itemText,
      12,
    ),
  ];

  const score = breakdown.reduce((sum, entry) => sum + entry.points, 0);
  const band: ConfidenceBand = score >= 80 ? "high" : score >= 55 ? "medium" : "low";

  return {
    score,
    band,
    breakdown,
  };
}

function scoreExactish(
  key: string,
  label: string,
  leftValue: string,
  rightValue: string,
  maxPoints: number,
): ConfidenceBreakdown {
  if (!leftValue.trim()) {
    return {
      key,
      label,
      maxPoints,
      note: "No answer provided.",
      points: 0,
    };
  }

  const left = normalizeText(leftValue);
  const right = normalizeText(rightValue);
  if (!left || !right) {
    return {
      key,
      label,
      maxPoints,
      note: "Missing comparison data.",
      points: 0,
    };
  }

  const exact = left === right || left.includes(right) || right.includes(left);
  if (exact) {
    return {
      key,
      label,
      maxPoints,
      note: "Direct match.",
      points: maxPoints,
    };
  }

  const overlap = tokenSimilarity(leftValue, rightValue);
  const points =
    overlap >= 0.7
      ? Math.round(maxPoints * 0.8)
      : overlap >= 0.45
        ? Math.round(maxPoints * 0.55)
        : overlap >= 0.25
          ? Math.round(maxPoints * 0.3)
          : 0;

  return {
    key,
    label,
    maxPoints,
    note: points > 0 ? "Partial token overlap." : "No meaningful match.",
    points,
  };
}

function scoreOverlap(key: string, label: string, leftValue: string, rightValue: string, maxPoints: number): ConfidenceBreakdown {
  const overlap = tokenSimilarity(leftValue, rightValue);
  const points =
    overlap >= 0.7
      ? maxPoints
      : overlap >= 0.5
        ? Math.round(maxPoints * 0.75)
        : overlap >= 0.3
          ? Math.round(maxPoints * 0.5)
          : overlap >= 0.15
            ? Math.round(maxPoints * 0.25)
            : 0;

  return {
    key,
    label,
    maxPoints,
    note:
      points > 0
        ? "Distinctive tokens overlap with the intake tags."
        : "Distinctive tags did not line up with intake tags.",
    points,
  };
}

function scoreProof(proofText: string, itemText: string, maxPoints: number): ConfidenceBreakdown {
  const overlap = tokenSimilarity(proofText, itemText);
  const richness = tokenize(proofText).length;

  const points =
    overlap >= 0.55
      ? maxPoints
      : overlap >= 0.3
        ? Math.round(maxPoints * 0.7)
        : richness >= 18
          ? Math.round(maxPoints * 0.35)
          : richness >= 10
            ? Math.round(maxPoints * 0.2)
            : 0;

  return {
    key: "proof",
    label: "Proof",
    maxPoints,
    note:
      points >= Math.round(maxPoints * 0.7)
        ? "Narrative includes strong distinguishing detail."
        : points > 0
          ? "Some narrative detail was provided."
          : "Not enough proof detail yet.",
    points,
  };
}

function scoreDateWindow(foundAt: string, lastSeenAt: string, maxPoints: number): ConfidenceBreakdown {
  const foundMs = Date.parse(foundAt);
  const seenMs = Date.parse(lastSeenAt);

  if (Number.isNaN(foundMs) || Number.isNaN(seenMs)) {
    return {
      key: "date",
      label: "Date Window",
      maxPoints,
      note: "Missing a usable timestamp.",
      points: 0,
    };
  }

  const diffHours = Math.abs(foundMs - seenMs) / HOUR_MS;
  const points =
    diffHours <= 6 ? maxPoints : diffHours <= 24 ? 13 : diffHours <= 72 ? 9 : diffHours <= 120 ? 5 : 0;

  return {
    key: "date",
    label: "Date Window",
    maxPoints,
    note:
      diffHours <= 24
        ? "Time window lines up with the intake timestamp."
        : points > 0
          ? "Time window is plausible but loose."
          : "Time window is too far from intake.",
    points,
  };
}

function parseBreakdown(value: string): ConfidenceBreakdown[] {
  try {
    const parsed = JSON.parse(value) as ConfidenceBreakdown[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as string[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseTagText(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[,\n]/)
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  );
}

function normalizeFoundItemInput(input: FoundItemInput): FoundItemInput {
  return {
    title: input.title.trim(),
    category: input.category.trim().toLowerCase(),
    venue: input.venue.trim(),
    foundLocation: input.foundLocation.trim(),
    foundAt: input.foundAt.trim(),
    color: input.color.trim(),
    brand: input.brand.trim(),
    tags: input.tags.trim(),
    description: input.description.trim(),
  };
}

function normalizeEvidenceInput(input: ClaimEvidenceInput): ClaimEvidenceInput {
  return {
    categoryGuess: input.categoryGuess.trim(),
    lastSeenLocation: input.lastSeenLocation.trim(),
    lastSeenAt: input.lastSeenAt.trim(),
    colorGuess: input.colorGuess.trim(),
    brandGuess: input.brandGuess.trim(),
    tagGuess: input.tagGuess.trim(),
    uniqueMark: input.uniqueMark.trim(),
    proofSummary: input.proofSummary.trim(),
    possessionStory: input.possessionStory.trim(),
    contactChannel: input.contactChannel.trim(),
    extraNote: input.extraNote.trim(),
  };
}

function assertFoundItemInput(input: FoundItemInput): void {
  if (!input.title || !input.category || !input.venue || !input.foundLocation || !input.foundAt) {
    throw new Error("Title, category, venue, found location, and found time are required.");
  }

  if (Number.isNaN(Date.parse(input.foundAt))) {
    throw new Error("Found time must be a valid date.");
  }
}

function assertEvidenceInput(input: ClaimEvidenceInput): void {
  if (
    !input.categoryGuess ||
    !input.lastSeenLocation ||
    !input.lastSeenAt ||
    !input.colorGuess ||
    !input.brandGuess ||
    !input.tagGuess ||
    !input.uniqueMark ||
    !input.proofSummary ||
    !input.possessionStory ||
    !input.contactChannel
  ) {
    throw new Error("Every evidence field except the extra note is required.");
  }

  if (Number.isNaN(Date.parse(input.lastSeenAt))) {
    throw new Error("Last seen time must be a valid date.");
  }
}

function tokenSimilarity(left: string, right: string): number {
  const leftTokens = new Set(tokenize(left));
  const rightTokens = new Set(tokenize(right));

  if (leftTokens.size === 0 || rightTokens.size === 0) {
    return 0;
  }

  let overlap = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) {
      overlap += 1;
    }
  }

  return overlap / Math.max(leftTokens.size, rightTokens.size);
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function hashPassword(password: string): string {
  return crypto.createHash("sha256").update(password).digest("hex");
}

function isoNow(): string {
  return new Date().toISOString();
}

function toSessionUser(row: UserRow): SessionUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role as SessionUser["role"],
    title: row.title,
  };
}

function defaultReviewNote(action: ReviewAction): string {
  switch (action) {
    case "approve":
      return "Packet clears review. Start the pickup hold.";
    case "request_more_info":
      return "Need one more distinctive detail before approving.";
    default:
      return "Packet does not sufficiently match the intake record.";
  }
}

function toneFromBand(band: ConfidenceBand): ActivityTone {
  if (band === "high") {
    return "success";
  }
  if (band === "medium") {
    return "accent";
  }
  return "warning";
}

function titleizeRole(role: string): string {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function formatItemCode(id: number): string {
  return `FP-${String(id).padStart(3, "0")}`;
}

function formatClaimCode(id: number): string {
  return `CP-${String(id).padStart(3, "0")}`;
}

function formatHoldCode(id: number): string {
  return `HD-${String(id).padStart(3, "0")}`;
}

function formatRemainingLabel(deadlineAt: string, status: HoldRecord["status"], pickedUpAt: string | null): string {
  if (status === "picked_up") {
    return pickedUpAt ? `picked up ${formatRelativeDistance(Math.abs(Date.now() - Date.parse(pickedUpAt)))} ago` : "picked up";
  }

  if (status === "expired") {
    return "expired";
  }

  const diffMs = Date.parse(deadlineAt) - Date.now();
  if (diffMs >= 0) {
    return `${formatRelativeDistance(diffMs)} left`;
  }

  return `overdue by ${formatRelativeDistance(Math.abs(diffMs))}`;
}

function formatRelativeDistance(diffMs: number): string {
  const hours = Math.round(diffMs / HOUR_MS);
  if (hours < 24) {
    return `${hours}h`;
  }

  const days = Math.round(hours / 24);
  return `${days}d`;
}
