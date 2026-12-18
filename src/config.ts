export const PACKAGE_NAME = "@cleanslop/cli";
export const PACKAGE_VERSION = "0.2.3";
export const CLIENT_ID = "cleanslop-cli";
export const DEFAULT_ORIGIN = "https://cleanslop.com";
export const DEFAULT_WAIT_MS = 8 * 60 * 1000;
export const MIN_POLL_MS = 3000;
export const LONGPOLL_MAX_SEC = 45;
export const DEVICE_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:device_code";
export const USER_AGENT = `${CLIENT_ID}/${PACKAGE_VERSION}`;
/** What this CLI supports, sent on every request (`confirm-credits`: it can confirm scan prices). */
export const CLI_FEATURES = "confirm-credits";
export const CREDENTIALS_FILE = "credentials.json";
export const PENDING_LOGIN_FILE = "pending-login.json";
export const PENDING_SPEND_FILE = "pending-spend-request.json";
export const PENDING_PLAN_FILE = "pending-plan-request.json";
export const SKILL_MARKER_BEGIN = "<!-- cleanslop:begin v1 -->";
export const SKILL_MARKER_END = "<!-- cleanslop:end -->";
export const TOKEN_RE = /cslop_(?:agt|mat|mrt)_[A-Za-z0-9]+/g;
export const LINK_CLI_TIMEOUT_MS = 15_000;
/** `link-cli --version` only picks which sign-in is Recommended: never hold the question up. */
export const LINK_CLI_PROBE_TIMEOUT_MS = 2_000;
/**
 * Used when `link-cli` is not on PATH or is older than `LINK_CLI_MIN_VERSION`.
 * Pinned: the CLI parses its JSON.
 */
export const LINK_CLI_PACKAGE = "@stripe/link-cli@1.3.0";
/**
 * 1.1.0 added `--no-financial-insights` (login otherwise asks for balances and
 * transactions); 1.2.0 added `spend-request retrieve --next-action`. 1.3.0
 * (pinned above) needs nothing new from us; its `spend-request simulate`
 * samples feed `test/fixtures/link-simulation.json`.
 */
export const LINK_CLI_MIN_VERSION = "1.2.0";
export const LINK_CLI_NPX_TIMEOUT_MS = 180_000;
export const PACK_MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Same default as `AGENT_UPLOAD_MAX_COMPRESSED_BYTES` on the server. */
export const PACK_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
/** Same default as `AGENT_UPLOAD_MAX_EXTRACT_BYTES` on the server. */
export const PACK_MAX_TREE_BYTES = 1024 * 1024 * 1024;

export function defaultOrigin(): string {
  return DEFAULT_ORIGIN;
}

export function parseOrigin(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname && url.pathname !== "/") return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}
