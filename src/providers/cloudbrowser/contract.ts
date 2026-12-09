// The documented values used by both catalog schemas and response validation.
export const browserStatuses: readonly string[] = [
  "starting",
  "running",
  "pausing",
  "paused",
  "resuming",
  "restarting",
  "failed",
  "deleting",
];
export const browserTypes: readonly string[] = ["chrome", "edge", "chromium", "brave"];
export const plans: readonly string[] = ["free", "starter", "basic", "pro"];
