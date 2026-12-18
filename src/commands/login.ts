import { CLIENT_ID, DEVICE_GRANT_TYPE, PACKAGE_VERSION } from "../config.js";
import {
  deletePendingLogin,
  readPendingLogin,
  resolveOrigin,
  writePendingLogin,
} from "../credentials.js";
import { questionLines } from "../action.js";
import type { CliDeps } from "../deps.js";
import { doneQuestion } from "../done-question.js";
import {
  actionError,
  CliError,
  EXIT_ACTION,
  EXIT_OK,
  EXIT_POLICY,
  EXIT_UNEXPECTED,
  usageError,
} from "../exit.js";
import { detectAgentHint, gitToplevel, parseGithubRemote } from "../git.js";
import { asErrorBody, httpRequest } from "../http.js";
import { storeLoginToken } from "../token-rotation.js";
import type { DeviceStartResponse, DeviceTokenResponse, ParsedArgs } from "../types.js";
import { runLinkLogin } from "./link-login.js";

/** Matches server DEVICE_EXTEND_TTL_MS — first /connect view extends the code. */
export const DEVICE_POLL_GRACE_MS = 30 * 60 * 1000;

export function devicePollDeadline(expiresAt: number): number {
  return expiresAt + DEVICE_POLL_GRACE_MS;
}

async function repoHint(deps: CliDeps): Promise<string | undefined> {
  const top = await gitToplevel(deps, deps.env.cwd());
  if (!top) return undefined;
  const remote = await deps.git(["remote", "get-url", "origin"], top);
  if (!remote.ok) return undefined;
  return parseGithubRemote(remote.stdout)?.fullName;
}

export const LOGIN_RESUME_COMMAND = "cleanslop login --resume";
const GOOGLE_LOGIN_RESUME_COMMAND = "cleanslop login --google --resume";

type Provider = "github" | "google";

/** What to run to start this sign-in over. */
function restartCommand(provider: Provider): string {
  return provider === "google" ? "cleanslop login --google" : "cleanslop login";
}

/** `--no-wait` exits after printing, so it also asks the human to say when they approved. */
function printApproval(
  deps: CliDeps,
  device: {
    verificationUriComplete: string;
    userCode: string;
  },
  opts: { askDone?: boolean; provider?: Provider } = {}
): void {
  const google = opts.provider === "google";
  const url = device.verificationUriComplete;
  const code = device.userCode;
  deps.io.stderr(`${url}\n`);
  deps.io.stderr(`${code}\n`);
  const lines = [
    "CLEANSLOP_ACTION_REQUIRED: approve",
    "",
    `Ask the human to open ${url} and confirm code ${code}.`,
    "Do not open or approve it yourself.",
  ];
  if (opts.askDone) {
    lines.push(
      "",
      ...questionLines(
        doneQuestion({
          id: google ? "google_approval" : "github_approval",
          header: "Approve",
          question: google
            ? `Open ${url}, confirm code ${code}, continue with Google, and approve CleanSlop. Done?`
            : `Open ${url}, confirm code ${code}, and approve CleanSlop. Done?`,
          then: { run: google ? GOOGLE_LOGIN_RESUME_COMMAND : LOGIN_RESUME_COMMAND },
        })
      )
    );
  }
  deps.io.stderr(`${lines.join("\n")}\n`);
}

async function pollDeviceToken(
  deps: CliDeps,
  origin: string,
  device: {
    deviceCode: string;
    userCode: string;
    verificationUriComplete: string;
    interval: number;
    expiresAt: number;
    provider: Provider;
  },
  opts: { announcePending?: boolean } = {}
): Promise<number> {
  const restart = restartCommand(device.provider);
  let intervalMs = Math.max(3, device.interval) * 1000;
  const deadline = devicePollDeadline(device.expiresAt);
  let announced = !opts.announcePending;

  while (deps.clock.now() < deadline) {
    await deps.clock.sleep(intervalMs);
    let tokenRes;
    try {
      tokenRes = await httpRequest(deps, origin, "POST", "/oauth/token", {
        body: {
          grant_type: DEVICE_GRANT_TYPE,
          device_code: device.deviceCode,
          client_id: CLIENT_ID,
        },
      });
    } catch (err) {
      if (err instanceof CliError && err.exitCode === EXIT_UNEXPECTED) {
        continue;
      }
      throw err;
    }
    if (tokenRes.status >= 500) {
      continue;
    }
    const body = asErrorBody(tokenRes.json);
    const err = body.error;
    if (tokenRes.status >= 200 && tokenRes.status < 300) {
      const issued = tokenRes.json as DeviceTokenResponse | null;
      if (!issued || typeof issued.access_token !== "string") {
        throw new CliError("Token response was missing access_token.", EXIT_UNEXPECTED);
      }
      const login = issued.account?.github_login ?? null;
      await storeLoginToken(deps, origin, {
        token: issued.access_token,
        githubLogin: login,
        grantId: issued.grant_id ?? null,
      });
      deletePendingLogin(deps);
      const label = login
        ? `@${login}`
        : (issued.account?.email_masked ?? "your CleanSlop account");
      deps.io.stdout(`Connected as ${label}${device.provider === "google" ? " (Google)" : ""}\n`);
      return EXIT_OK;
    }
    if (err === "authorization_pending") {
      if (!announced) {
        printApproval(deps, {
          verificationUriComplete: device.verificationUriComplete,
          userCode: device.userCode,
        }, { provider: device.provider });
        announced = true;
      }
      continue;
    }
    if (err === "slow_down") {
      intervalMs += 5000;
      continue;
    }
    if (err === "access_denied") {
      deletePendingLogin(deps);
      // The human said no: stop. No link, and no command to try again.
      throw new CliError(
        "The human denied this sign-in. Nothing was connected. Don't start another sign-in unless they ask for one.",
        EXIT_POLICY
      );
    }
    if (err === "expired_token" || err === "invalid_grant") {
      deletePendingLogin(deps);
      // The old link and code are dead: say how to start over, without them.
      throw actionError(body.error_description ?? body.message ?? err, {
        kind: "reauth",
        humanPrompt:
          err === "expired_token"
            ? `The sign-in code expired before it was approved. Run \`${restart}\` again for a new one.`
            : `This sign-in code was already used, so this login can't finish. Run \`cleanslop whoami\` to see whether this machine is connected; if it isn't, run \`${restart}\`.`,
      });
    }
    throw new CliError(
      body.error_description ?? body.message ?? "Token poll failed.",
      EXIT_ACTION
    );
  }

  deletePendingLogin(deps);
  throw actionError("Device login timed out.", {
    kind: "reauth",
    humanPrompt: `The sign-in code expired before it was approved. Run \`${restart}\` again for a new one.`,
  });
}

export async function runLogin(
  deps: CliDeps,
  args: ParsedArgs
): Promise<number> {
  if (args.link) {
    return runLinkLogin(deps, args);
  }
  if (args.noWait && args.resume) {
    throw usageError("Use either --no-wait or --resume, not both.");
  }

  const origin = resolveOrigin(deps);

  if (args.resume) {
    const pending = readPendingLogin(deps);
    if (!pending || pending.origin !== origin) {
      throw actionError("No pending device login for this origin.", {
        kind: "approve",
        humanPrompt: `Run \`${restartCommand(args.google ? "google" : "github")} --no-wait\` and ask the human to approve the code.`,
      });
    }
    const provider: Provider = pending.provider === "google" ? "google" : "github";
    if (args.google && provider !== "google") {
      throw actionError("The pending login is a GitHub sign-in, not Google.", {
        kind: "approve",
        humanPrompt:
          "Run `cleanslop login --resume` to finish it, or `cleanslop login --google --no-wait` to start a Google sign-in instead.",
      });
    }
    if (deps.clock.now() >= devicePollDeadline(pending.expiresAt)) {
      deletePendingLogin(deps);
      throw actionError("The pending device code expired.", {
        kind: "reauth",
        humanPrompt: `The sign-in code expired before it was approved. Run \`${restartCommand(provider)}\` again for a new one.`,
      });
    }
    return pollDeviceToken(
      deps,
      origin,
      {
        deviceCode: pending.deviceCode,
        userCode: pending.userCode,
        verificationUriComplete: pending.verificationUriComplete,
        interval: pending.interval,
        expiresAt: pending.expiresAt,
        provider,
      },
      { announcePending: true }
    );
  }

  const started = await httpRequest(
    deps,
    origin,
    "POST",
    "/oauth/device_authorization",
    {
      body: {
        client_id: CLIENT_ID,
        client: { name: CLIENT_ID, version: PACKAGE_VERSION },
        agent: detectAgentHint(deps.env),
        host: deps.env.hostname().slice(0, 64),
        repo: await repoHint(deps),
        ...(args.google ? { provider: "google" } : {}),
      },
    }
  );
  if (started.status >= 400) {
    const body = asErrorBody(started.json);
    // Google off here: the same policy refusal as a server that predates it.
    if (args.google && started.status === 400 && body.error === "invalid_request") {
      throw new CliError(
        `Google sign-in isn't available on ${origin}. Nothing was changed.`,
        EXIT_POLICY
      );
    }
    throw new CliError(
      body.message ?? body.error_description ?? "Could not start device login.",
      started.status === 503 ? EXIT_UNEXPECTED : EXIT_ACTION
    );
  }
  const device = started.json as DeviceStartResponse | null;
  if (
    !device ||
    typeof device.device_code !== "string" ||
    typeof device.user_code !== "string" ||
    typeof device.verification_uri_complete !== "string"
  ) {
    throw new CliError("Device authorization response was invalid.", EXIT_UNEXPECTED);
  }
  // A server from before `--google` ignores it and would show a GitHub page.
  if (args.google && device.provider !== "google") {
    throw new CliError(
      `Google sign-in isn't available on ${origin} yet. Nothing was changed.`,
      EXIT_POLICY
    );
  }

  const provider: Provider = args.google ? "google" : "github";
  const intervalSec = Math.max(3, Number(device.interval) || 5);
  const expiresSec = Number(device.expires_in);
  const ttlSec = Number.isFinite(expiresSec) ? expiresSec : 600;
  const expiresAt = deps.clock.now() + ttlSec * 1000;

  printApproval(
    deps,
    {
      verificationUriComplete: device.verification_uri_complete,
      userCode: device.user_code,
    },
    { askDone: args.noWait, provider }
  );

  if (args.noWait) {
    await writePendingLogin(deps, {
      version: 1,
      origin,
      deviceCode: device.device_code,
      userCode: device.user_code,
      verificationUriComplete: device.verification_uri_complete,
      expiresAt,
      interval: intervalSec,
      ...(provider === "google" ? { provider } : {}),
    });
    return EXIT_ACTION;
  }

  return pollDeviceToken(deps, origin, {
    deviceCode: device.device_code,
    userCode: device.user_code,
    verificationUriComplete: device.verification_uri_complete,
    interval: intervalSec,
    expiresAt,
    provider,
  });
}
