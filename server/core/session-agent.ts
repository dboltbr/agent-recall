import type { Session } from "./release-status.ts";
import type { Harness } from "./types.ts";

/**
 * The agent of this harness and host whose timeline gets the card, or null. A pusher of another
 * harness goes through `resolve`: a Paseo agent on the OpenCode provider commits as
 * `opencode/<instance>/<ses_…>` when its shell has no `PASEO_AGENT_ID`.
 */
export async function pusherAgent(
  pusher: Session,
  harness: Harness,
  host: string,
  resolve?: (session: Session) => Promise<string | null>,
): Promise<string | null> {
  if (pusher.harness === harness) return pusher.host === host ? pusher.id : null;
  return (await resolve?.(pusher).catch(() => null)) ?? null;
}
