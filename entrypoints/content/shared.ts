import type { ComparisonStatusResult, PullRequestStatusResult } from "../../utils/protocol";

export type StatusResult = PullRequestStatusResult | ComparisonStatusResult;

export type StatusPresentation = {
  tone: "loading" | "success" | "muted" | "error";
  title: string;
  detail?: string;
  action?: "merge" | "open-options";
};

export type StatusViewState =
  | { kind: "loading" }
  | { kind: "error"; message: string; action?: StatusPresentation["action"] }
  | { kind: "loaded"; result: StatusResult };

export type MergeState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "error"; message: string };
