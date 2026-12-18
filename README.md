# CleanSlop CLI

[![npm](https://img.shields.io/npm/v/@cleanslop/cli)](https://www.npmjs.com/package/@cleanslop/cli)
[![license](https://img.shields.io/npm/l/@cleanslop/cli)](LICENSE)
[![node](https://img.shields.io/node/v/@cleanslop/cli)](package.json)

Readiness scans from your coding agent. The CLI starts a [CleanSlop](https://cleanslop.com) scan of your repo, waits for it, and hands the report back so the agent can fix what it finds. Published as `@cleanslop/cli` (bin `cleanslop`).

- Setup guide and FAQ: <https://cleanslop.com/agents>
- Agent guide (Markdown): <https://cleanslop.com/agents.md>
- Prefer MCP? Install the remote server: <https://cleanslop.com/mcp>

## New in 0.2.3

- **Sign in with Google.** `cleanslop login --google` signs up or in with a Google account, for people with neither GitHub nor Link. You approve in the browser as usual; the account scans by uploading local files, and `cleanslop billing` emails a sign-in link to buy credits or a plan.

## New in 0.2.2

- **24-hour public share links.** `cleanslop share [id] --confirm` creates a read-only 24-hour link to a finished report (the same link Copy for LLM mints on cleanslop.com) after the human approves, and prints a ready-to-paste review prompt.

## New in 0.2.1

- **Security scans.** `cleanslop scan --security` runs a Security scan on any plan: its own checks and report, always full, at half a full scan's price.

## New in 0.2.0

- **Rescans check only what changed.** `cleanslop scan` builds on the last scan of the same branch, or of the same uploaded folder, and costs only the files changed since. It prints which scan it built on, or why it ran a full scan. `--full` scans everything again; when nothing changed, it asks before doing that.
- **Credits.** Balances, plans and packs are counted in credits. A scan priced over 4 credits stops before it is charged and asks; after a yes, rerun with `--confirm-credits <credits>`, plus `--dont-ask-again` when the human chose not to be asked again.
- **The Claude Code plugin moved** to [cleanslop/skills](https://github.com/cleanslop/skills).

Everything else is in [CHANGELOG.md](./CHANGELOG.md).

## Quick start

```bash
npx -y @cleanslop/cli scan
```

Run it from a GitHub checkout with `HEAD` pushed, or from a local project folder. Link-only and Google accounts upload local files automatically; GitHub accounts ask before uploading local changes. Then `npx -y @cleanslop/cli setup` installs the skill or rules for Claude Code, Cursor and Codex so your agent runs it for you.

Requires Node 22 or later (Node 20 is end-of-life; npm warns there). **Zero runtime dependencies.** Link commands shell out to `link-cli` 1.2.0 or later: `CLEANSLOP_LINK_CLI` (an older one is an error), else `link-cli` on `PATH` when it is new enough, else the pinned `npx @stripe/link-cli@1.3.0`. link-cli runs from the CLI's config folder with the project's `node_modules/.bin` off `PATH`, so the repo you scan can't choose it; uploads pack with a built-in tar writer.

## Commands

| Command | Purpose |
|---|---|
| `scan` (default) | Resolve the github.com origin + HEAD (or pack local files) and start a scan. It builds on the last scan of the branch (or of the uploaded folder) and costs only the files changed since. `--wait` waits for the report; `--full` scans everything again; `--security` runs a Security scan instead (any plan, its own report, half a full scan); `--upload` scans the local files instead of the pushed commit (after the human picks it); `--dry-run` previews the upload size, file count and examples of excluded files without uploading anything or starting a scan; `--confirm-credits <credits>` approves a price over 4 credits, only after the human says yes (`--dont-ask-again` with it also stops asking on this account); `--force` skips the same-commit dedupe |
| `login [--link [--agree] \| --google] [--no-wait \| --resume]` | RFC 8628 device flow. Prints `verification_uri_complete` and `user_code`. `--no-wait` stores the device code; `--resume` finishes it. `--link` signs up or signs in with Stripe Link through `link-cli` instead of GitHub; pass `--agree` only after the human says yes to the quoted terms question. `--google` keeps the device flow, and the human signs in with Google on the approval page; those accounts scan by uploading local files. Never prints the token. |
| `logout [--all]` | Revoke server-side, delete this origin's credentials, and drop its pending device login (GitHub or Google) and Link payment. `--all` revokes every saved origin's token and deletes all local CleanSlop data (Link's own session and `~/.link-cli` files stay; `link-cli auth logout` clears the session) |
| `whoami` | Connected `@login` (or the masked email, labelled "(Link)" or "(Google)"), token last4, plan with its monthly credits, and credits remaining (with what a scan costs). `--json` adds `creditBalance`, `github`, `uploadFallback`, and `signInWith` (`github`, `link` or `google`) |
| `status [id] [--wait]` | Poll scan status |
| `report [id] [--format md\|json] [--preview]` | Fetch `cleanslop.report.v1` (the whole list: `limit=250`). A final Markdown report with confirmed or needs-input findings is followed on stderr by a `fix_findings` question (Fix them / Show me first / Share a public link (24h) / Not now), and one with nothing to fix by a `share_report` question (only once review is complete); `scan` does the same. Exit stays 0. |
| `share [id] [--confirm] [--json]` | A public link to a finished report, the same one Copy for LLM makes on cleanslop.com: anyone with it can read the report for 24 hours, and it cannot be revoked. Without `--confirm` it only asks (exit 10, `share_report` question); with it, `POST /api/agent/v1/scans/{id}/share` and print a review prompt followed by the link (`--json`: `url`, `expiresAt`, `prompt`). While review is still running it exits 75 with the command to rerun; when review stopped short, or the scan's history expired, it exits 12. |
| `setup` | Idempotent skill/rules. Never logs in, never writes a token |
| `redeem <code>` | Redeem a promo (invite) code the human gave you for bonus credits (`POST /api/agent/v1/credits/redeem`). One code per account; `promo_invalid` / `promo_already_redeemed` exit 12 with an `ask_human` block. |
| `credits buy --link [--pack p5\|p15\|p40] [--no-promo] [--no-wait \| --resume]` | Link account: buys a one-time credit pack from a Link approval (`link-cli spend-request create`), then `POST /api/agent/v1/credits/purchases`. `--pack` is required without a terminal (the human picks); a terminal defaults to `p5`. `--no-promo` skips the promo-code choice. `--no-wait` prints what to approve and exits 10; `--resume` continues it, saved in `pending-spend-request.json`. When Link packs are not on offer (a GitHub account), it prints a Checkout URL (`/credits?from=agent`) instead and asks Done after they pay. |
| `billing` | Link or Google account: `POST /api/agent/v1/billing/sign-in-link` has the server email a sign-in link to the account's Link or Google address, where the human subscribes, buys credits or cancels a plan. The link opens this account even when another CleanSlop account uses the same address. Prints the masked address it went to and, if no mail arrives, to check spam and run `cleanslop billing` again. When the server is rate limiting sign-in mail it exits 75 (try again in 15 minutes); when it can't send email it exits 1. Only an older server (404, read `webBilling` from `GET /me`) gets the typed-address page. When the server says the account can't sign in by email (`ineligible`) it exits 12 without that page, since a typed address could reach another account. The CLI never sees the link. Exits 10 with an `ask_human` block; `--json` prints `{sent, expiresAt \| reason, webBilling: {command: "cleanslop billing", emailMasked}}`. Prints "Not available for this account" (exit 0) without `webBilling`. |
| `plan [starter\|pro\|max]` | Link account: starts a monthly plan paid each month from a recurring Link approval (`link-cli spend-request create --recurring-interval month`), then `POST /api/agent/v1/plans/purchases`. Without a plan name an agent gets a `link_plan` question (Starter, Pro, Max with monthly prices, Not now). Same `--no-wait` / `--resume` flow as `credits buy --link`, saved in its own `pending-plan-request.json`. When CleanSlop offers no Link plans it does what `billing` does. Prints "Started the CleanSlop … plan" (exit 0). Change or cancel the plan with `billing`. |

### Wait

- `--wait` defaults to **8 minutes** when no duration is given.
- `--wait 75m` is the Claude Code background budget.
- Durations: `30s`, `8m`, `1h`.
- Honour `pollAfterSec` (10 pending/first pass, 20 review, 30 past p90); never poll faster than 3 seconds. Print the ETA while waiting.
- At the deadline: exit **75** and print the ETA plus `cleanslop status <id> --wait`.

### Setup

Default is **user scope**:

| Agent | Path |
|---|---|
| Claude Code | `~/.claude/skills/cleanslop/SKILL.md` |
| Cursor | `~/.cursor/rules/cleanslop.mdc` |
| Codex | marker block in `~/.codex/AGENTS.md` |

`--project` writes `.cursor/rules/cleanslop.mdc` and an `AGENTS.md` marker in the current repo. `--dry-run` / non-TTY without `--yes` only print the plan. `--uninstall` removes the marker blocks / owned files.

Skill / Cursor rules / AGENTS snippet are generated from [`assets/skill-core.md`](./assets/skill-core.md). The Claude Code plugin's `SKILL.md` in [cleanslop/skills](https://github.com/cleanslop/skills) is rendered from the same file. Remote MCP is a separate install: see <https://cleanslop.com/mcp>.

## Credentials

- `$XDG_CONFIG_HOME/cleanslop/credentials.json` or `~/.config/cleanslop/` (Windows: `%APPDATA%\cleanslop\`)
- Directory `0700`, file `0600`
- Refuses to write inside the current git worktree
- `CLEANSLOP_TOKEN` and `CLEANSLOP_ORIGIN` override the file / default origin (`https://cleanslop.com`)
- The token is never printed; `whoami` shows last4

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done |
| 1 | Unexpected error |
| 2 | Usage or config |
| 10 | Human action (approve, install, reauth, or a question such as a scan price to confirm) |
| 11 | Payment (402) |
| 12 | Policy (waitlisted, beta, cap) |
| 13 | Source unavailable (dirty, unpushed, not github.com) |
| 20 | Scan failed server-side |
| 75 | Still running; resume command printed |

`CLEANSLOP_ACTION_REQUIRED` blocks go to stderr. Never open, approve, or pay. A block may end with a `CLEANSLOP_QUESTION:` JSON line (`id`, `header`, `question`, `options[]` with `value`, `label`, optional `description`, and `run` for the exact next command or `next` for a plain next step; neither means stop). Agents with a multiple-choice question tool (for example Claude Code's AskUserQuestion) should ask with it, using exactly those options, and never answer for the human. Consent questions never carry `--agree`.

## Claude Code plugin

The plugin, which bundles the skill and the remote MCP server, lives in [cleanslop/skills](https://github.com/cleanslop/skills):

```text
/plugin marketplace add cleanslop/skills
/plugin install cleanslop@cleanslop
```

The `cleanslop` marketplace in this repository still works; it now installs the plugin from cleanslop/skills.

## Development

```bash
npm ci
npm test
npm run build
node dist/index.js scan
```

`test/` uses `node:test` and c8 against a fake HTTP server. The coverage floor is 90% for lines, statements and functions, and 80% for branches. `npm test` also checks that the tree names no upstream-only hosts or paths (`scripts/check-public.mjs`).

This repository is a read-only mirror of the CLI's upstream source; see [CONTRIBUTING.md](./CONTRIBUTING.md) for how pull requests land. Each sync to `main` stages the next patch release (`scripts/release-version.mjs`) with npm provenance, and a maintainer approves it under Staged Packages on npmjs.com, then publishes the GitHub release drafted from [CHANGELOG.md](./CHANGELOG.md). Do not `npm publish` by hand.

## License

[MIT](./LICENSE)
