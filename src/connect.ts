import type { CliDeps } from "./deps.js";
import { CliError, EXIT_ACTION, type ActionQuestion, type NotConnectedError } from "./exit.js";
import { parseGithubRemote } from "./git.js";
import { asRecord, httpRequest } from "./http.js";
import { linkCliInstalled } from "./link.js";

export const LINK_LOGIN_COMMAND = "cleanslop login --link --no-wait";
export const GITHUB_LOGIN_COMMAND = "cleanslop login --no-wait";
export const GOOGLE_LOGIN_COMMAND = "cleanslop login --google --no-wait";

const LINK_DESCRIPTION =
  "No GitHub needed; scans this folder's files. Needs a Link account; US and Canada only.";
const GOOGLE_DESCRIPTION =
  "No GitHub needed; scans this folder's files. You sign in with Google in your browser.";

type Offered = { github: boolean; githubUploads: boolean; link: boolean; google: boolean };

const NONE: Offered = { github: false, githubUploads: false, link: false, google: false };

/**
 * What the server offers (`GET /connect`): Link only while Link sign-up is
 * public, Google only while Google login and uploads are on, and nothing
 * under `AGENT_CONNECT_CHOICE=off`. `githubUploads`: a GitHub sign-in can
 * also upload local files.
 */
async function offeredMethods(deps: CliDeps, origin: string): Promise<Offered> {
  try {
    const result = await httpRequest(deps, origin, "GET", "/api/agent/v1/connect");
    if (result.status !== 200) return NONE;
    const methods = asRecord(result.json)?.methods;
    const list = Array.isArray(methods) ? methods.map((m) => asRecord(m)) : [];
    const github = list.find((m) => m?.kind === "github");
    return {
      github: Boolean(github),
      githubUploads: github?.uploads === true,
      link: list.some((m) => m?.kind === "stripe_link"),
      google: list.some((m) => m?.kind === "google"),
    };
  } catch {
    return NONE;
  }
}

async function onGithub(deps: CliDeps): Promise<boolean> {
  const remote = await deps.git(["remote", "get-url", "origin"], deps.env.cwd());
  return remote.ok && parseGithubRemote(remote.stdout.trim()) !== null;
}

/** About the account, not this scan's source: the scan asks before a GitHub sign-in uploads. */
function githubDescription(onGithub: boolean, uploads: boolean): string {
  if (uploads) return "Scans what you've pushed to GitHub; can also scan this folder's files when you choose.";
  return onGithub
    ? "Scans what you've pushed to GitHub."
    : "Scans what you've pushed to GitHub. This folder isn't on GitHub yet, so you'd push it first.";
}

type ConnectOption = { value: string; name: string; description: string; run: string };

type Others = {
  link: boolean;
  google: boolean;
  /** link-cli is installed here (`linkCliInstalled`); only asked when it decides. */
  linkInstalled?: boolean;
};

/**
 * GitHub is recommended (and listed first) when this folder's origin is on
 * GitHub, where the person most likely already has a GitHub account.
 * Elsewhere Link is, unless Google is offered and link-cli isn't installed:
 * Link sign-up is US and Canada only, and someone without link-cli most
 * likely has no Link account. The rest follow in the order GitHub, Link, Google.
 */
function connectOptions(
  github: boolean,
  githubUploads: boolean,
  others: Others
): { recommended: ConnectOption; rest: ConnectOption[] } {
  const all: ConnectOption[] = [
    {
      value: "github",
      name: "GitHub",
      description: githubDescription(github, githubUploads),
      run: GITHUB_LOGIN_COMMAND,
    },
  ];
  if (others.link) {
    all.push({ value: "stripe_link", name: "Stripe Link", description: LINK_DESCRIPTION, run: LINK_LOGIN_COMMAND });
  }
  if (others.google) {
    all.push({ value: "google", name: "Google", description: GOOGLE_DESCRIPTION, run: GOOGLE_LOGIN_COMMAND });
  }
  const pick = github
    ? "github"
    : others.link && (others.linkInstalled || !others.google)
      ? "stripe_link"
      : others.google
        ? "google"
        : "github";
  const recommended = all.find((o) => o.value === pick)!;
  return { recommended, rest: all.filter((o) => o !== recommended) };
}

export function connectQuestion(
  github: boolean,
  githubUploads = false,
  others: Others = { link: true, google: false }
): ActionQuestion {
  const { recommended, rest } = connectOptions(github, githubUploads, others);
  const option = (o: ConnectOption, label: string) => ({
    value: o.value,
    label,
    description: o.description,
    run: o.run,
  });
  return {
    id: "connect_method",
    header: "Connect",
    question: "How should CleanSlop connect?",
    options: [
      option(recommended, `${recommended.name} (Recommended)`),
      ...rest.map((o) => option(o, o.name)),
    ],
  };
}

/**
 * Not connected: ask how to connect (see `connectOptions` for which is
 * recommended) when the server offers GitHub and Link or Google; otherwise,
 * or if the server cannot say, keep the plain login block.
 */
export async function withConnectChoice(
  deps: CliDeps,
  err: NotConnectedError
): Promise<CliError> {
  const offered = await offeredMethods(deps, err.origin);
  if (!offered.github || !(offered.link || offered.google)) return err;
  const github = await onGithub(deps);
  const others: Others = {
    ...offered,
    // Only outside GitHub, and only when Link and Google compete.
    linkInstalled: !github && offered.link && offered.google ? await linkCliInstalled(deps) : false,
  };
  const { recommended, rest } = connectOptions(github, offered.githubUploads, others);
  const lines = [
    `${recommended.name} (recommended; ${recommended.description}) runs \`${recommended.run}\``,
    ...rest.map((o) => `${o.name} (${o.description}) runs \`${o.run}\``),
  ];
  return new CliError(err.message, EXIT_ACTION, {
    kind: "ask_human",
    humanPrompt: `This machine isn't connected to CleanSlop yet. Ask the human how to connect: ${lines.join("; ")}. If they already said which, use that without asking.`,
    question: connectQuestion(github, offered.githubUploads, others),
  });
}

/**
 * A link-cli failure during `login --link` (no action of its own) offers
 * GitHub, and Google when the server offers it, since Link may simply be
 * unavailable to this person (Link sign-up is US and Canada only).
 */
export async function offerOthersAfterLinkFailure(
  deps: CliDeps,
  origin: string,
  err: unknown
): Promise<never> {
  if (!(err instanceof CliError) || err.action) throw err;
  const google = (await offeredMethods(deps, origin)).google;
  const others = google
    ? `with GitHub (\`${GITHUB_LOGIN_COMMAND}\`) or Google (\`${GOOGLE_LOGIN_COMMAND}\`)`
    : `with GitHub: run \`${GITHUB_LOGIN_COMMAND}\``;
  throw new CliError(err.message, err.exitCode, {
    kind: "ask_human",
    humanPrompt: `Link sign-in failed (the error is below). If Link isn't available to the human (Link sign-up is US and Canada only), connect ${others} instead.`,
    question: {
      id: "link_failed",
      header: "Connect",
      question: google
        ? "Link sign-in failed. Connect another way?"
        : "Link sign-in failed. Connect with GitHub instead?",
      options: [
        {
          value: "github",
          label: "Use GitHub",
          description: "Sign in with GitHub instead",
          run: GITHUB_LOGIN_COMMAND,
        },
        ...(google
          ? [
              {
                value: "google",
                label: "Use Google",
                description: "Sign in with Google instead",
                run: GOOGLE_LOGIN_COMMAND,
              },
            ]
          : []),
        { value: "retry", label: "Try Link again", run: LINK_LOGIN_COMMAND },
      ],
    },
  });
}
