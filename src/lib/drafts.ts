export interface Draft {
  title: string;
  agentId: string;
  model: string;
  /** An existing branch the card was pointed at, or a name typed for a new one. */
  branch: string;
  newBranch: string;
  /** Off means the card runs on whatever branch the project has checked out. */
  switchBranch: boolean;
  useWorktree: boolean;
}

const KEY = "agent-board.draft.";

/**
 * A half-written card, kept per column so navigating away and back does not
 * throw away what someone was in the middle of typing.
 *
 * Every access is guarded: storage is unavailable in a private window and
 * throws outright in some embeddings, and losing a draft is not worth taking
 * the board down for.
 */
export function readDraft(groupId: string): Draft | null {
  try {
    const raw = localStorage.getItem(KEY + groupId);
    if (!raw) return null;
    const draft = JSON.parse(raw) as Partial<Draft>;
    if (typeof draft.title !== "string" || draft.title.trim() === "") return null;
    return {
      title: draft.title,
      agentId: draft.agentId ?? "",
      model: draft.model ?? "",
      branch: draft.branch ?? "",
      newBranch: draft.newBranch ?? "",
      switchBranch: draft.switchBranch ?? false,
      useWorktree: draft.useWorktree ?? false,
    };
  } catch {
    return null;
  }
}

export function writeDraft(groupId: string, draft: Draft): void {
  try {
    // Nothing typed is not a draft; keeping one would reopen an empty composer.
    if (draft.title.trim() === "") localStorage.removeItem(KEY + groupId);
    else localStorage.setItem(KEY + groupId, JSON.stringify(draft));
  } catch {
    // Storage is a convenience here, never a requirement.
  }
}

export function clearDraft(groupId: string): void {
  try {
    localStorage.removeItem(KEY + groupId);
  } catch {
    // As above.
  }
}
