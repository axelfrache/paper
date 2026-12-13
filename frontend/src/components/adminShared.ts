import { APIError } from "../lib/api";

/** Runs an admin action, reloads the lists and reports a refusal in the console banner. */
export type AdminRunner = (
  action: () => Promise<unknown>,
  after?: () => void,
) => Promise<void>;

export function adminMessage(caught: unknown, fallback: string) {
  return caught instanceof APIError ? caught.message : fallback;
}
