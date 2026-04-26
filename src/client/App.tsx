import { FormEvent, useEffect, useState } from "react";
import {
  ClaimEvidenceInput,
  ClaimRecord,
  FoundItem,
  FoundItemInput,
  HoldRecord,
  ReviewAction,
  SEEDED_ACCOUNTS,
  SEEDED_PASSWORD,
  SessionUser,
  WorkspaceData,
} from "../shared/types";

const ITEM_STATUS_FILTERS = ["all", "open", "under_review", "hold", "resolved"] as const;
const HOLD_HOURS = [24, 48, 72] as const;

type ItemStatusFilter = (typeof ITEM_STATUS_FILTERS)[number];

const EMPTY_ITEM_FORM = (): FoundItemInput => ({
  title: "",
  category: "bag",
  venue: "",
  foundLocation: "",
  foundAt: toDateTimeLocal(new Date().toISOString()),
  color: "",
  brand: "",
  tags: "",
  description: "",
});

const EMPTY_CLAIM_FORM = (item?: FoundItem | null): ClaimEvidenceInput => ({
  categoryGuess: item?.category ?? "",
  lastSeenLocation: item?.foundLocation ?? "",
  lastSeenAt: toDateTimeLocal(item?.foundAt ?? new Date().toISOString()),
  colorGuess: item?.color ?? "",
  brandGuess: item?.brand ?? "",
  tagGuess: item?.tags.join(", ") ?? "",
  uniqueMark: "",
  proofSummary: "",
  possessionStory: "",
  contactChannel: "",
  extraNote: "",
});

export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceData | null>(null);
  const [booting, setBooting] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [selectedClaimId, setSelectedClaimId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ItemStatusFilter>("all");
  const [loginState, setLoginState] = useState({
    email: SEEDED_ACCOUNTS[0]?.email ?? "",
    password: SEEDED_PASSWORD,
  });
  const [itemForm, setItemForm] = useState<FoundItemInput>(EMPTY_ITEM_FORM());
  const [claimForm, setClaimForm] = useState<ClaimEvidenceInput>(EMPTY_CLAIM_FORM());
  const [reviewAction, setReviewAction] = useState<ReviewAction>("approve");
  const [reviewNote, setReviewNote] = useState("");
  const [holdHours, setHoldHours] = useState<number>(48);

  useEffect(() => {
    void bootstrap();
  }, []);

  const items = workspace?.items ?? [];
  const claims = workspace?.claims ?? [];
  const holds = workspace?.holds ?? [];

  const filteredItems = items.filter((item) => {
    const matchesStatus = statusFilter === "all" ? true : item.status === statusFilter;
    const haystack = [
      item.code,
      item.title,
      item.category,
      item.venue,
      item.foundLocation,
      item.color,
      item.brand,
      item.tags.join(" "),
      item.description,
    ]
      .join(" ")
      .toLowerCase();

    return matchesStatus && haystack.includes(searchQuery.trim().toLowerCase());
  });

  const selectedItem =
    (selectedItemId ? items.find((item) => item.id === selectedItemId) : undefined) ??
    filteredItems[0] ??
    items[0] ??
    null;
  const visibleItemClaims = selectedItem ? claims.filter((claim) => claim.itemId === selectedItem.id) : [];
  const defaultClaim =
    workspace?.user.role === "moderator"
      ? visibleItemClaims.find((claim) => claim.status === "submitted" || claim.status === "needs_info") ??
        visibleItemClaims[0] ??
        null
      : visibleItemClaims.find((claim) => claim.claimantId === workspace?.user.id) ?? null;
  const focusedClaim =
    (selectedClaimId ? claims.find((claim) => claim.id === selectedClaimId) : undefined) ?? defaultClaim ?? null;
  const focusedHold = focusedClaim ? holds.find((hold) => hold.claimId === focusedClaim.id) ?? null : null;
  const editableOwnClaim =
    focusedClaim &&
    focusedClaim.claimantId === workspace?.user.id &&
    focusedClaim.status !== "approved" &&
    focusedClaim.status !== "rejected"
      ? focusedClaim
      : null;

  useEffect(() => {
    if (!selectedItem && !focusedClaim) {
      return;
    }

    if (editableOwnClaim) {
      setClaimForm(toClaimForm(editableOwnClaim));
      return;
    }

    setClaimForm(EMPTY_CLAIM_FORM(selectedItem));
  }, [editableOwnClaim, focusedClaim, selectedItem, workspace?.user.id]);

  useEffect(() => {
    setReviewAction("approve");
    setReviewNote(focusedClaim?.reviewNote ?? "");
    setHoldHours(focusedClaim?.requestedHoldHours ?? 48);
  }, [focusedClaim?.id]);

  async function bootstrap(): Promise<void> {
    setBooting(true);
    setError(null);

    try {
      const session = await requestJson<{ user: SessionUser | null }>("/api/session");
      if (!session.user) {
        setWorkspace(null);
        setSelectedItemId(null);
        setSelectedClaimId(null);
        return;
      }

      const nextWorkspace = await requestJson<WorkspaceData>("/api/workspace");
      applyWorkspace(nextWorkspace);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBooting(false);
    }
  }

  function applyWorkspace(nextWorkspace: WorkspaceData, preferredItemId?: number | null, preferredClaimId?: number | null): void {
    setWorkspace(nextWorkspace);

    const nextItemId =
      preferredItemId && nextWorkspace.items.some((item) => item.id === preferredItemId)
        ? preferredItemId
        : selectedItemId && nextWorkspace.items.some((item) => item.id === selectedItemId)
          ? selectedItemId
          : nextWorkspace.reviewQueue[0]?.itemId ?? nextWorkspace.items[0]?.id ?? null;

    const nextClaimId =
      preferredClaimId && nextWorkspace.claims.some((claim) => claim.id === preferredClaimId)
        ? preferredClaimId
        : selectedClaimId && nextWorkspace.claims.some((claim) => claim.id === selectedClaimId)
          ? selectedClaimId
          : nextWorkspace.user.role === "moderator"
            ? nextWorkspace.reviewQueue[0]?.claimId ?? null
            : nextWorkspace.claims.find((claim) => claim.itemId === nextItemId && claim.claimantId === nextWorkspace.user.id)?.id ??
              null;

    setSelectedItemId(nextItemId);
    setSelectedClaimId(nextClaimId);
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy("login");
    setError(null);

    try {
      await requestJson("/api/login", {
        body: JSON.stringify(loginState),
        headers: {
          "Content-Type": "application/json",
        },
        method: "POST",
      });
      const nextWorkspace = await requestJson<WorkspaceData>("/api/workspace");
      applyWorkspace(nextWorkspace);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBooting(false);
      setBusy(null);
    }
  }

  async function handleLogout(): Promise<void> {
    setBusy("logout");
    setError(null);

    try {
      await requestJson("/api/logout", {
        method: "POST",
      });
      setWorkspace(null);
      setSelectedItemId(null);
      setSelectedClaimId(null);
      setClaimForm(EMPTY_CLAIM_FORM());
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateItem(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy("item");
    setError(null);

    try {
      const payload = serializeItemForm(itemForm);
      const nextWorkspace = await requestJson<WorkspaceData>("/api/items", {
        body: JSON.stringify(payload),
        headers: {
          "Content-Type": "application/json",
        },
        method: "POST",
      });
      applyWorkspace(nextWorkspace, nextWorkspace.items[0]?.id ?? null, null);
      setItemForm(EMPTY_ITEM_FORM());
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateClaim(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!selectedItem) {
      return;
    }

    setBusy("claim");
    setError(null);

    try {
      const nextWorkspace = await requestJson<WorkspaceData>("/api/claims", {
        body: JSON.stringify({
          itemId: selectedItem.id,
          ...serializeClaimForm(claimForm),
        }),
        headers: {
          "Content-Type": "application/json",
        },
        method: "POST",
      });
      const ownClaim = nextWorkspace.claims.find(
        (claim) => claim.itemId === selectedItem.id && claim.claimantId === nextWorkspace.user.id,
      );
      applyWorkspace(nextWorkspace, selectedItem.id, ownClaim?.id ?? null);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleUpdateClaim(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!focusedClaim) {
      return;
    }

    setBusy("claim-update");
    setError(null);

    try {
      const nextWorkspace = await requestJson<WorkspaceData>(`/api/claims/${focusedClaim.id}`, {
        body: JSON.stringify(serializeClaimForm(claimForm)),
        headers: {
          "Content-Type": "application/json",
        },
        method: "PUT",
      });
      applyWorkspace(nextWorkspace, focusedClaim.itemId, focusedClaim.id);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleReview(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!focusedClaim) {
      return;
    }

    setBusy("review");
    setError(null);

    try {
      const nextWorkspace = await requestJson<WorkspaceData>(`/api/claims/${focusedClaim.id}/review`, {
        body: JSON.stringify({
          action: reviewAction,
          note: reviewNote,
          holdHours,
        }),
        headers: {
          "Content-Type": "application/json",
        },
        method: "POST",
      });
      applyWorkspace(nextWorkspace, focusedClaim.itemId, null);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleReminder(holdId: number, itemId: number, claimId: number): Promise<void> {
    setBusy(`reminder-${holdId}`);
    setError(null);

    try {
      const nextWorkspace = await requestJson<WorkspaceData>(`/api/holds/${holdId}/reminder`, {
        method: "POST",
      });
      applyWorkspace(nextWorkspace, itemId, claimId);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handlePickup(holdId: number, itemId: number): Promise<void> {
    setBusy(`pickup-${holdId}`);
    setError(null);

    try {
      const nextWorkspace = await requestJson<WorkspaceData>(`/api/holds/${holdId}/pickup`, {
        method: "POST",
      });
      applyWorkspace(nextWorkspace, itemId, null);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  if (booting) {
    return (
      <div className="app-shell boot-shell">
        <div className="boot-card">
          <p className="eyebrow">ClaimPost</p>
          <h1>Loading the night queue…</h1>
          <p>Recovering the lost-and-found board, claim packets, and pickup holds from durable storage.</p>
        </div>
      </div>
    );
  }

  if (!workspace) {
    return (
      <div className="app-shell login-shell">
        <div className="login-hero">
          <p className="eyebrow">Nightshift build 069</p>
          <h1>ClaimPost</h1>
          <p className="hero-copy">
            Lost-and-found resolution for community venues, built around a triage inbox and evidence review queue.
          </p>
          <div className="hero-badges">
            <span>searchable board</span>
            <span>claim scoring</span>
            <span>pickup holds</span>
          </div>
        </div>

        <div className="login-panel">
          <form className="form-panel" onSubmit={handleLogin}>
            <div className="section-heading">
              <p className="eyebrow">Seeded access</p>
              <h2>Sign into the queue</h2>
            </div>

            <label className="field">
              <span>Email</span>
              <input
                value={loginState.email}
                onChange={(event) => setLoginState((current) => ({ ...current, email: event.target.value }))}
                autoComplete="username"
              />
            </label>

            <label className="field">
              <span>Password</span>
              <input
                type="password"
                value={loginState.password}
                onChange={(event) => setLoginState((current) => ({ ...current, password: event.target.value }))}
                autoComplete="current-password"
              />
            </label>

            <button className="primary-button" disabled={busy === "login"} type="submit">
              {busy === "login" ? "Opening queue…" : "Enter ClaimPost"}
            </button>

            {error ? <p className="error-text">{error}</p> : null}
            <p className="micro-copy">
              All seeded accounts use the password <code>{SEEDED_PASSWORD}</code>.
            </p>
          </form>

          <div className="seed-grid">
            {SEEDED_ACCOUNTS.map((account) => (
              <button
                key={account.email}
                className="seed-card"
                onClick={() => setLoginState({ email: account.email, password: SEEDED_PASSWORD })}
                type="button"
              >
                <span className="seed-role">{account.role}</span>
                <strong>{account.name}</strong>
                <span>{account.email}</span>
                <small>{account.title}</small>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const userOwnClaim = editableOwnClaim;
  const canSubmitClaim = workspace.user.role === "claimant" && selectedItem && selectedItem.status !== "hold" && selectedItem.status !== "resolved";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Inbox-first lost-and-found resolution</p>
          <h1>ClaimPost</h1>
        </div>
        <div className="topbar-meta">
          <div className="user-chip">
            <strong>{workspace.user.name}</strong>
            <span>
              {workspace.user.role} · {workspace.user.title}
            </span>
          </div>
          <button className="ghost-button" disabled={busy === "logout"} onClick={() => void handleLogout()} type="button">
            Log out
          </button>
        </div>
      </header>

      {error ? <div className="error-banner">{error}</div> : null}

      <main className="workspace-grid">
        <section className="pane board-pane">
          <div className="section-heading">
            <p className="eyebrow">Found-item board</p>
            <h2>Search intake</h2>
          </div>

          <label className="field search-field">
            <span>Search</span>
            <input
              placeholder="Bag, stage-left, Olympus, brass pin…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </label>

          <div className="filter-row">
            {ITEM_STATUS_FILTERS.map((filter) => (
              <button
                key={filter}
                className={filter === statusFilter ? "filter-chip active" : "filter-chip"}
                onClick={() => setStatusFilter(filter)}
                type="button"
              >
                {filter.replace("_", " ")}
              </button>
            ))}
          </div>

          <div className="scroll-stack">
            {filteredItems.map((item) => (
              <button
                key={item.id}
                className={selectedItem?.id === item.id ? "item-card active" : "item-card"}
                onClick={() => {
                  setSelectedItemId(item.id);
                  setSelectedClaimId(
                    workspace.user.role === "moderator"
                      ? workspace.reviewQueue.find((entry) => entry.itemId === item.id)?.claimId ?? null
                      : workspace.claims.find((claim) => claim.itemId === item.id && claim.claimantId === workspace.user.id)?.id ??
                          null,
                  );
                }}
                type="button"
              >
                <div className="item-card-top">
                  <span className="code-tag">{item.code}</span>
                  <StatusPill status={item.status} />
                </div>
                <strong>{item.title}</strong>
                <p>{item.venue}</p>
                <small>
                  {item.foundLocation} · {formatDate(item.foundAt)}
                </small>
                <div className="item-card-bottom">
                  <span>{item.category}</span>
                  <span>{item.claimCount} claim{item.claimCount === 1 ? "" : "s"}</span>
                  {item.latestClaimScore !== null ? (
                    <span className={`score-tag ${item.latestClaimBand}`}>{item.latestClaimScore}%</span>
                  ) : (
                    <span className="score-tag muted">no score yet</span>
                  )}
                </div>
              </button>
            ))}
            {filteredItems.length === 0 ? (
              <div className="empty-panel">
                <h3>No board matches</h3>
                <p>Try a broader search or switch the intake status filter.</p>
              </div>
            ) : null}
          </div>

          {workspace.user.role !== "claimant" ? (
            <form className="form-panel compact-panel" onSubmit={handleCreateItem}>
              <div className="section-heading">
                <p className="eyebrow">Finder intake</p>
                <h3>Log a found item</h3>
              </div>

              <div className="field-grid two-up">
                <label className="field">
                  <span>Title</span>
                  <input
                    value={itemForm.title}
                    onChange={(event) => setItemForm((current) => ({ ...current, title: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>Category</span>
                  <input
                    value={itemForm.category}
                    onChange={(event) => setItemForm((current) => ({ ...current, category: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>Venue</span>
                  <input
                    value={itemForm.venue}
                    onChange={(event) => setItemForm((current) => ({ ...current, venue: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>Found At</span>
                  <input
                    type="datetime-local"
                    value={itemForm.foundAt}
                    onChange={(event) => setItemForm((current) => ({ ...current, foundAt: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>Found Location</span>
                  <input
                    value={itemForm.foundLocation}
                    onChange={(event) => setItemForm((current) => ({ ...current, foundLocation: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>Color / Brand</span>
                  <div className="split-input">
                    <input
                      placeholder="Color"
                      value={itemForm.color}
                      onChange={(event) => setItemForm((current) => ({ ...current, color: event.target.value }))}
                    />
                    <input
                      placeholder="Brand"
                      value={itemForm.brand}
                      onChange={(event) => setItemForm((current) => ({ ...current, brand: event.target.value }))}
                    />
                  </div>
                </label>
              </div>

              <label className="field">
                <span>Tags</span>
                <input
                  placeholder="silver buckle, transit pass, notebook"
                  value={itemForm.tags}
                  onChange={(event) => setItemForm((current) => ({ ...current, tags: event.target.value }))}
                />
              </label>

              <label className="field">
                <span>Description</span>
                <textarea
                  rows={3}
                  value={itemForm.description}
                  onChange={(event) => setItemForm((current) => ({ ...current, description: event.target.value }))}
                />
              </label>

              <button className="primary-button" disabled={busy === "item"} type="submit">
                {busy === "item" ? "Logging item…" : "Add to board"}
              </button>
            </form>
          ) : null}
        </section>

        <section className="pane detail-pane">
          {selectedItem ? (
            <>
              <div className="detail-hero">
                <div>
                  <p className="eyebrow">Item dossier</p>
                  <h2>{selectedItem.title}</h2>
                </div>
                <div className="detail-badges">
                  <span className="code-tag">{selectedItem.code}</span>
                  <StatusPill status={selectedItem.status} />
                </div>
              </div>

              <div className="meta-strip">
                <span>{selectedItem.venue}</span>
                <span>{selectedItem.foundLocation}</span>
                <span>{formatDate(selectedItem.foundAt)}</span>
              </div>

              <div className="detail-grid">
                <div className="detail-card">
                  <h3>Intake evidence</h3>
                  <dl className="detail-list">
                    <div>
                      <dt>Color</dt>
                      <dd>{selectedItem.color}</dd>
                    </div>
                    <div>
                      <dt>Brand</dt>
                      <dd>{selectedItem.brand}</dd>
                    </div>
                    <div>
                      <dt>Finder</dt>
                      <dd>{selectedItem.finderName}</dd>
                    </div>
                    <div>
                      <dt>Tags</dt>
                      <dd>{selectedItem.tags.join(", ")}</dd>
                    </div>
                  </dl>
                  <p className="detail-copy">{selectedItem.description}</p>
                </div>

                {focusedClaim ? (
                  <div className="detail-card emphasis-card">
                    <div className="claim-header">
                      <div>
                        <p className="eyebrow">Claim packet</p>
                        <h3>{focusedClaim.code}</h3>
                      </div>
                      <div className="claim-score">
                        <div className={`score-orb ${focusedClaim.confidenceBand}`}>
                          <strong>{focusedClaim.confidenceScore}</strong>
                          <span>{focusedClaim.confidenceBand}</span>
                        </div>
                      </div>
                    </div>

                    <div className="claim-meta">
                      <span>{focusedClaim.claimantName}</span>
                      <span>{statusLabel(focusedClaim.status)}</span>
                      <span>{formatDate(focusedClaim.updatedAt)}</span>
                    </div>

                    {focusedClaim.reviewNote ? (
                      <div className={`review-note ${focusedClaim.status}`}>
                        <strong>Review note</strong>
                        <p>{focusedClaim.reviewNote}</p>
                      </div>
                    ) : null}

                    <div className="evidence-grid">
                      <EvidenceRow label="Category guess" value={focusedClaim.evidence.categoryGuess} />
                      <EvidenceRow label="Last seen" value={focusedClaim.evidence.lastSeenLocation} />
                      <EvidenceRow label="Timestamp" value={formatDate(focusedClaim.evidence.lastSeenAt)} />
                      <EvidenceRow label="Color guess" value={focusedClaim.evidence.colorGuess} />
                      <EvidenceRow label="Brand guess" value={focusedClaim.evidence.brandGuess} />
                      <EvidenceRow label="Tags" value={focusedClaim.evidence.tagGuess} />
                      <EvidenceRow label="Unique mark" value={focusedClaim.evidence.uniqueMark} />
                      <EvidenceRow label="Proof" value={focusedClaim.evidence.proofSummary} />
                      <EvidenceRow label="Possession story" value={focusedClaim.evidence.possessionStory} />
                      <EvidenceRow label="Contact" value={focusedClaim.evidence.contactChannel} />
                    </div>

                    <div className="breakdown-panel">
                      {focusedClaim.breakdown.map((entry) => (
                        <div key={entry.key} className="breakdown-row">
                          <div className="breakdown-labels">
                            <strong>{entry.label}</strong>
                            <span>
                              {entry.points}/{entry.maxPoints}
                            </span>
                          </div>
                          <div className="breakdown-bar">
                            <div
                              className="breakdown-fill"
                              style={{ width: `${(entry.points / entry.maxPoints) * 100}%` }}
                            />
                          </div>
                          <small>{entry.note}</small>
                        </div>
                      ))}
                    </div>

                    {workspace.user.role === "moderator" ? (
                      <form className="form-panel review-panel" onSubmit={handleReview}>
                        <div className="section-heading">
                          <p className="eyebrow">Moderator action</p>
                          <h3>Resolve this packet</h3>
                        </div>

                        <label className="field">
                          <span>Action</span>
                          <select value={reviewAction} onChange={(event) => setReviewAction(event.target.value as ReviewAction)}>
                            <option value="approve">Approve</option>
                            <option value="request_more_info">Request more info</option>
                            <option value="reject">Reject</option>
                          </select>
                        </label>

                        {reviewAction === "approve" ? (
                          <label className="field">
                            <span>Pickup hold window</span>
                            <select value={String(holdHours)} onChange={(event) => setHoldHours(Number(event.target.value))}>
                              {HOLD_HOURS.map((value) => (
                                <option key={value} value={value}>
                                  {value} hours
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : null}

                        <label className="field">
                          <span>Moderator note</span>
                          <textarea rows={4} value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} />
                        </label>

                        <button className="primary-button" disabled={busy === "review"} type="submit">
                          {busy === "review" ? "Submitting review…" : "Apply review action"}
                        </button>
                      </form>
                    ) : null}
                  </div>
                ) : (
                  <div className="detail-card empty-panel">
                    <h3>No claim packet selected</h3>
                    <p>
                      {workspace.user.role === "moderator"
                        ? "Choose a queue item on the right to open its evidence packet."
                        : "This board item does not have one of your claim packets yet."}
                    </p>
                  </div>
                )}
              </div>

              {workspace.user.role === "claimant" ? (
                <form className="form-panel claim-form" onSubmit={userOwnClaim ? handleUpdateClaim : handleCreateClaim}>
                  <div className="section-heading">
                    <p className="eyebrow">{userOwnClaim ? "Packet follow-up" : "Claim submission"}</p>
                    <h3>{userOwnClaim ? "Refresh your evidence" : "Build a claim packet"}</h3>
                  </div>

                  <div className="field-grid two-up">
                    <label className="field">
                      <span>Item type</span>
                      <input
                        value={claimForm.categoryGuess}
                        onChange={(event) => setClaimForm((current) => ({ ...current, categoryGuess: event.target.value }))}
                      />
                    </label>
                    <label className="field">
                      <span>Last seen time</span>
                      <input
                        type="datetime-local"
                        value={claimForm.lastSeenAt}
                        onChange={(event) => setClaimForm((current) => ({ ...current, lastSeenAt: event.target.value }))}
                      />
                    </label>
                    <label className="field">
                      <span>Last seen location</span>
                      <input
                        value={claimForm.lastSeenLocation}
                        onChange={(event) =>
                          setClaimForm((current) => ({ ...current, lastSeenLocation: event.target.value }))
                        }
                      />
                    </label>
                    <label className="field">
                      <span>Contact</span>
                      <input
                        placeholder="Signal, SMS, email"
                        value={claimForm.contactChannel}
                        onChange={(event) =>
                          setClaimForm((current) => ({ ...current, contactChannel: event.target.value }))
                        }
                      />
                    </label>
                    <label className="field">
                      <span>Color guess</span>
                      <input
                        value={claimForm.colorGuess}
                        onChange={(event) => setClaimForm((current) => ({ ...current, colorGuess: event.target.value }))}
                      />
                    </label>
                    <label className="field">
                      <span>Brand guess</span>
                      <input
                        value={claimForm.brandGuess}
                        onChange={(event) => setClaimForm((current) => ({ ...current, brandGuess: event.target.value }))}
                      />
                    </label>
                  </div>

                  <label className="field">
                    <span>Tags and remembered contents</span>
                    <input
                      placeholder="brass pin, blue strap, notebook, transit pass"
                      value={claimForm.tagGuess}
                      onChange={(event) => setClaimForm((current) => ({ ...current, tagGuess: event.target.value }))}
                    />
                  </label>

                  <label className="field">
                    <span>Unique mark</span>
                    <textarea
                      rows={2}
                      value={claimForm.uniqueMark}
                      onChange={(event) => setClaimForm((current) => ({ ...current, uniqueMark: event.target.value }))}
                    />
                  </label>

                  <label className="field">
                    <span>Proof summary</span>
                    <textarea
                      rows={3}
                      value={claimForm.proofSummary}
                      onChange={(event) =>
                        setClaimForm((current) => ({ ...current, proofSummary: event.target.value }))
                      }
                    />
                  </label>

                  <label className="field">
                    <span>Possession story</span>
                    <textarea
                      rows={3}
                      value={claimForm.possessionStory}
                      onChange={(event) =>
                        setClaimForm((current) => ({ ...current, possessionStory: event.target.value }))
                      }
                    />
                  </label>

                  <label className="field">
                    <span>Extra note</span>
                    <textarea
                      rows={2}
                      value={claimForm.extraNote}
                      onChange={(event) => setClaimForm((current) => ({ ...current, extraNote: event.target.value }))}
                    />
                  </label>

                  {!canSubmitClaim && !userOwnClaim ? (
                    <p className="micro-copy">This item is currently unavailable because it is on hold or already resolved.</p>
                  ) : null}

                  <button className="primary-button" disabled={busy === "claim" || busy === "claim-update" || (!userOwnClaim && !canSubmitClaim)} type="submit">
                    {userOwnClaim
                      ? busy === "claim-update"
                        ? "Resubmitting packet…"
                        : "Resubmit evidence"
                      : busy === "claim"
                        ? "Submitting packet…"
                        : "Submit claim packet"}
                  </button>
                </form>
              ) : workspace.user.role === "finder" ? (
                <div className="form-panel claim-form">
                  <div className="section-heading">
                    <p className="eyebrow">Finder context</p>
                    <h3>Claim traffic on this intake</h3>
                  </div>
                  {visibleItemClaims.length > 0 ? (
                    <div className="finder-claim-list">
                      {visibleItemClaims.map((claim) => (
                        <button
                          key={claim.id}
                          className={focusedClaim?.id === claim.id ? "queue-card active" : "queue-card"}
                          onClick={() => setSelectedClaimId(claim.id)}
                          type="button"
                        >
                          <div className="queue-card-top">
                            <strong>{claim.code}</strong>
                            <span className={`score-tag ${claim.confidenceBand}`}>{claim.confidenceScore}%</span>
                          </div>
                          <p>{claim.claimantName}</p>
                          <small>{statusLabel(claim.status)}</small>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="detail-copy">No claim packets have hit this intake yet.</p>
                  )}
                </div>
              ) : null}
            </>
          ) : (
            <div className="empty-panel fill-panel">
              <h2>No item selected</h2>
              <p>Start with the found-item board on the left.</p>
            </div>
          )}
        </section>

        <section className="pane queue-pane">
          <div className="section-heading">
            <p className="eyebrow">{workspace.user.role === "moderator" ? "Review queue" : "My queue"}</p>
            <h2>{workspace.user.role === "moderator" ? "Evidence triage" : "Claim and hold watch"}</h2>
          </div>

          <div className="queue-section">
            <div className="section-heading compact">
              <p className="eyebrow">Claims</p>
              <h3>{workspace.user.role === "moderator" ? "Packets needing action" : "Visible packets"}</h3>
            </div>

            <div className="scroll-stack short">
              {(workspace.user.role === "moderator" ? workspace.reviewQueue : workspace.claims).map((entry) => {
                const claim = "claimId" in entry ? workspace.claims.find((candidate) => candidate.id === entry.claimId) : entry;
                if (!claim) {
                  return null;
                }

                return (
                  <button
                    key={claim.id}
                    className={focusedClaim?.id === claim.id ? "queue-card active" : "queue-card"}
                    onClick={() => {
                      setSelectedItemId(claim.itemId);
                      setSelectedClaimId(claim.id);
                    }}
                    type="button"
                  >
                    <div className="queue-card-top">
                      <strong>{claim.code}</strong>
                      <span className={`score-tag ${claim.confidenceBand}`}>{claim.confidenceScore}%</span>
                    </div>
                    <p>{claim.itemTitle}</p>
                    <small>
                      {claim.claimantName} · {statusLabel(claim.status)}
                    </small>
                  </button>
                );
              })}
              {(workspace.user.role === "moderator" ? workspace.reviewQueue.length === 0 : workspace.claims.length === 0) ? (
                <div className="empty-panel">
                  <h3>Queue is clear</h3>
                  <p>No packets are waiting in this view right now.</p>
                </div>
              ) : null}
            </div>
          </div>

          <div className="queue-section">
            <div className="section-heading compact">
              <p className="eyebrow">Pickup holds</p>
              <h3>Deadline watch</h3>
            </div>

            <div className="scroll-stack short">
              {holds.map((hold) => (
                <div key={hold.id} className={hold.overdue ? "hold-card overdue" : "hold-card"}>
                  <div className="queue-card-top">
                    <strong>{hold.code}</strong>
                    <StatusPill status={hold.status} reminderState={hold.reminderState} />
                  </div>
                  <p>{hold.itemTitle}</p>
                  <small>
                    {hold.claimantName} · {hold.remainingLabel}
                  </small>
                  {workspace.user.role === "moderator" && hold.status === "active" ? (
                    <div className="hold-actions">
                      <button
                        className="ghost-button"
                        disabled={busy === `reminder-${hold.id}`}
                        onClick={() => void handleReminder(hold.id, hold.itemId, hold.claimId)}
                        type="button"
                      >
                        {busy === `reminder-${hold.id}` ? "Sending…" : "Send reminder"}
                      </button>
                      <button
                        className="primary-button"
                        disabled={busy === `pickup-${hold.id}`}
                        onClick={() => void handlePickup(hold.id, hold.itemId)}
                        type="button"
                      >
                        {busy === `pickup-${hold.id}` ? "Closing…" : "Mark picked up"}
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}
              {holds.length === 0 ? (
                <div className="empty-panel">
                  <h3>No holds</h3>
                  <p>Approved claims will create timed pickup holds here.</p>
                </div>
              ) : null}
            </div>
          </div>

          <div className="queue-section">
            <div className="section-heading compact">
              <p className="eyebrow">Activity</p>
              <h3>Recent actions</h3>
            </div>
            <div className="activity-list">
              {workspace.activity.map((entry) => (
                <div key={entry.id} className={`activity-row ${entry.tone}`}>
                  <div className="activity-dot" />
                  <div>
                    <strong>
                      {entry.actorName} · {entry.actorRole}
                    </strong>
                    <p>{entry.detail}</p>
                    <small>{formatDate(entry.createdAt)}</small>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {focusedHold ? (
            <div className="form-panel compact-panel">
              <div className="section-heading compact">
                <p className="eyebrow">Focused hold</p>
                <h3>{focusedHold.code}</h3>
              </div>
              <p className="detail-copy">
                {focusedHold.itemTitle} for {focusedHold.claimantName}
              </p>
              <small>
                Deadline {formatDate(focusedHold.deadlineAt)} · {focusedHold.remainingLabel}
              </small>
            </div>
          ) : null}
        </section>
      </main>
    </div>
  );
}

function EvidenceRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="evidence-row">
      <strong>{label}</strong>
      <p>{value}</p>
    </div>
  );
}

function StatusPill({
  status,
  reminderState,
}: {
  status: string;
  reminderState?: HoldRecord["reminderState"];
}) {
  const label = reminderState && status === "active" ? `${status.replace("_", " ")} · ${reminderState}` : status.replace("_", " ");

  return <span className={`status-pill ${status} ${reminderState ?? ""}`}>{label}</span>;
}

async function requestJson<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(payload?.error ?? `Request failed with ${response.status}`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function serializeItemForm(input: FoundItemInput): FoundItemInput {
  return {
    ...input,
    foundAt: toIso(input.foundAt),
  };
}

function serializeClaimForm(input: ClaimEvidenceInput): ClaimEvidenceInput {
  return {
    ...input,
    lastSeenAt: toIso(input.lastSeenAt),
  };
}

function toClaimForm(claim: ClaimRecord): ClaimEvidenceInput {
  return {
    ...claim.evidence,
    lastSeenAt: toDateTimeLocal(claim.evidence.lastSeenAt),
  };
}

function toIso(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

function toDateTimeLocal(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const offset = date.getTimezoneOffset();
  const localDate = new Date(date.getTime() - offset * 60 * 1000);
  return localDate.toISOString().slice(0, 16);
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function statusLabel(status: string): string {
  switch (status) {
    case "under_review":
      return "under review";
    case "needs_info":
      return "needs more info";
    case "picked_up":
      return "picked up";
    default:
      return status;
  }
}
