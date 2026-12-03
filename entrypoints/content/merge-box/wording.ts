import type { StatusViewState } from "../shared";

export type ItemPresentation = {
  description: string;
  enabled: boolean;
  onSelect: "select" | "open-options" | null;
};

export function presentItem(state: StatusViewState): ItemPresentation {
  if (state.kind === "loading") {
    return { description: "Checking fast-forward status…", enabled: false, onSelect: null };
  }
  if (state.kind === "error") {
    if (state.action === "open-options") {
      return {
        description: "Set up a GitHub token to fast-forward merge from here.",
        enabled: true,
        onSelect: "open-options",
      };
    }
    return { description: state.message, enabled: false, onSelect: null };
  }

  const { result } = state;
  const commits = `${result.aheadBy} commit${result.aheadBy === 1 ? "" : "s"}`;
  const possible = `The ${commits} from this branch will be fast-forwarded onto the base branch.`;
  const select = result.hasGitHubPersonalAccessToken ? "select" : "open-options";
  switch (result.status) {
    case "ff-possible":
      return { description: possible, enabled: true, onSelect: select };
    case "ff-possible-but-draft":
      return {
        description: `${possible} This pull request is still a draft.`,
        enabled: true,
        onSelect: select,
      };
    case "ff-possible-but-closed":
      return {
        description: `${possible} This pull request is not open.`,
        enabled: true,
        onSelect: select,
      };
    case "up-to-date":
      return {
        description: "The base branch is already up to date.",
        enabled: false,
        onSelect: null,
      };
    case "base-ahead":
    case "diverged":
      return {
        description: "Not possible: the base branch has commits that are not in this branch.",
        enabled: false,
        onSelect: null,
      };
    case "closed":
      return { description: "This pull request is not open.", enabled: false, onSelect: null };
    case "unknown":
      return {
        description: "GitHub did not return a comparison state this extension understands.",
        enabled: false,
        onSelect: null,
      };
  }
}

// "Bypass rules and merge (rebase)" -> "... (fast-forward)".
export function fastForwardLabel(nativeLabel: string | null, methodLabel: string): string {
  const text = (nativeLabel ?? "").replace(/\s+/g, " ").trim();
  const method = /\((merge|squash|rebase)\)$/i;
  return method.test(text) ? text.replace(method, "(fast-forward)") : methodLabel;
}

export function confirmLabel(label: string): string {
  return `Confirm ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

export function describeFastForward(nativeDescription: string | null): string {
  const text = (nativeDescription ?? "").replace(/\s+/g, " ").trim();
  const base = text.match(/ into (.+?)\.?$/)?.[1] ?? "the base branch";
  const bypass = /\bbypass/i.test(text) ? "bypass rules and " : "";
  return `This will ${bypass}fast-forward ${base} to your changes, without creating any new commits.`;
}
