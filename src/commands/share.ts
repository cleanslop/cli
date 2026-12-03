import { requireToken, resolveOrigin } from "../credentials.js";
import type { CliDeps } from "../deps.js";
import { CliError, EXIT_ACTION, EXIT_OK, EXIT_POLICY, EXIT_RUNNING, EXIT_UNEXPECTED, usageError } from "../exit.js";
import { asErrorBody, httpRequest, requireOk } from "../http.js";
import { writeJson } from "../output.js";
import { isShellSafeScanId, shareQuestion } from "../report-question.js";
import type { ParsedArgs } from "../types.js";
import { resolveScanId } from "./report.js";

type ShareBody = { url: string; expiresAt: string; prompt: string };

function isShareBody(json: unknown): json is ShareBody {
  const body = json as Partial<ShareBody> | null;
  return (
    typeof body?.url === "string" &&
    typeof body.expiresAt === "string" &&
    typeof body.prompt === "string"
  );
}

/**
 * `cleanslop share [id] --confirm`: the public link web Copy for LLM makes.
 * Without --confirm it only asks; the human's yes adds it.
 */
export async function runShare(deps: CliDeps, args: ParsedArgs): Promise<number> {
  const origin = resolveOrigin(deps);
  const creds = requireToken(deps, origin);
  const scanId = resolveScanId(deps, origin, args.id);
  // The id goes into the question's `run` command.
  if (!isShellSafeScanId(scanId)) throw usageError(`Not a scan id: ${scanId}`);

  // Review note (decided): without --confirm it asks before checking the
  // scan, so a yes can still end in "not ready". Report questions offer
  // Share only when it would work; a server dry run is a follow-up.
  if (!args.confirm) {
    throw new CliError(
      "Ask the human first: anyone with the link can read the report for 24 hours.",
      EXIT_ACTION,
      {
        kind: "share_report",
        humanPrompt:
          "A share link lets anyone who has it read this report for 24 hours, and it cannot be revoked.",
        question: shareQuestion(scanId, args.fromReport),
      }
    );
  }

  const result = await httpRequest(
    deps,
    origin,
    "POST",
    `/api/agent/v1/scans/${encodeURIComponent(scanId)}/share`,
    {
      token: creds.token,
      body: { trigger: args.fromReport ? "end_of_report" : "direct" },
    }
  );
  const error = asErrorBody(result.json);
  if (result.status === 409 && error.error === "report_not_ready") {
    const rerun = `cleanslop share ${scanId} --confirm${args.fromReport ? " --from-report" : ""}${args.json ? " --json" : ""}`;
    const message = error.message ?? "Review is still running.";
    // Review gave up waiting: the scan is final, so waiting on it won't help.
    if (error.action?.kind === "ask_human") {
      throw new CliError(`If the human asks again later, run:\n  ${rerun}`, EXIT_POLICY, {
        kind: "ask_human",
        humanPrompt: error.action.humanPrompt ?? message,
      });
    }
    throw new CliError(`Once review finishes, run:\n  ${rerun}`, EXIT_RUNNING, {
      kind: "wait",
      humanPrompt: message,
    });
  }
  requireOk(result);
  if (!isShareBody(result.json)) {
    throw new CliError("Unexpected response from the share endpoint.", EXIT_UNEXPECTED);
  }
  const body = result.json;
  if (args.json) {
    writeJson(deps, body);
    return EXIT_OK;
  }
  deps.io.stdout(`${body.prompt}\n`);
  deps.io.stderr(
    `Give the human the prompt and link above as is. The link works until ${body.expiresAt}. Never post it anywhere yourself.\n`
  );
  return EXIT_OK;
}
