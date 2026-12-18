# Changelog

<!-- One `## x.y.z` section per npm release, written in the same change. The
release workflow drafts the GitHub release from the section for the version it
stages; a version with no section gets a draft with only the npm link. -->

## 0.2.3

- `/me` `github` tells the CLI whether this account can scan GitHub repos. A GitHub account that signed in with Link (`github: true`, `uploadFallback` on; `uploads` stays off so older CLIs do not auto-upload) still scans a pushed repo; `--upload` sends the local files. An account with no GitHub (`github: false`) uploads when `uploads` is on, and otherwise says uploads are not available and that signing in with GitHub uses a separate CleanSlop account — it won't add GitHub to this one. Older servers omit `github`: the CLI falls back to `user.githubLogin`.
- `scan --dry-run` lists a `Local upload preview:` and exits without `POST /scans` or an upload, including GitHub-capable accounts (a GitHub path used to start a real scan). It says nothing was uploaded or started, and when this account cannot upload, that it cannot. `--security` still refuses first when that profile is off.
- `credits buy --link` follows a Checkout URL from `GET /credits/offers` when Link packs are not on offer (a GitHub account signed in with Link), instead of "contact us". Done after that purchase reruns the scan that ran out of credits, or `cleanslop whoami` — not `credits buy` again. When a promo code is still possible, it asks buy-on-the-web or promo first; Buy on the web reruns `credits buy --link --no-promo` so Checkout can present the URL and wait.
- `whoami --json` includes `uploadFallback`.
- Claude Code skill: `--resume` reprinting an `approve` block has no Done question (wait for that command to exit). `reauth` means run the printed reconnect command (GitHub or Google), not only GitHub. An account with no GitHub (`github: false`) uploads; a GitHub account scans from GitHub even when signed in with Link. If Link packs are unavailable, follow any Checkout or billing question; stop only when none is offered.
- `cleanslop login --google` signs you up or in with Google, for people with neither a GitHub account nor Link. It prints the same approval link and code as `cleanslop login` (`--no-wait` and `--resume` work), and you sign in with Google on that page. Google accounts scan by uploading local files, and `cleanslop billing` emails a sign-in link to buy credits or a plan.
- When a command finds this machine not connected and the server offers Google (`GET /connect` lists `google` while Google login and uploads are on), the `connect_method` question adds Google (`cleanslop login --google --no-wait`). Outside a GitHub repo, Google is recommended over Link unless Stripe's link-cli is installed (`CLEANSLOP_LINK_CLI`, or `link-cli` on PATH, 1.2.0 or later; never the npx copy), and GitHub plus Google alone is enough to ask.
- `cleanslop whoami` labels a Google account "(Google)", as it labels a Link account "(Link)", and `--json` adds `signInWith`. `login --google` also prints "(Google)" when it connects.
- `--google` works only with `login`. A `--no-wait` Google login asks a `google_approval` question ("continue with Google"), remembers that it is a Google login for `--resume`, and an expired one says to run `cleanslop login --google` again for a new code. A denied login stops without that. `login --google --resume` refuses a pending GitHub login. A server with Google turned off exits 12, like one that predates it.
- `cleanslop billing`: when the server says the account can't get a sign-in link (`ineligible`), it exits 12 instead of suggesting the typed address, which could sign you in to a different account with the same email.
- The out-of-scans option for the website is "Credits or plan" (buy credits or subscribe), not "Monthly plan".
- `cleanslop billing` after a sent link no longer prints a page to type your address on: it says to check spam and run `cleanslop billing` again. When the server is rate limiting sign-in mail it exits 75 and says to try again in 15 minutes; when it can't send email it exits 1. Only a server too old to send the link gets the typed-address page.
- A denied login stops (exit 12) with no approval link, code or command to try again. An expired code says to run `cleanslop login` (or `--google`) again for a new one, without repeating the dead link; an already-used code points at `cleanslop whoami`. The Google approval's Done answer runs `cleanslop login --google --resume`, and `--resume` with nothing pending says which `--no-wait` command to run.
- `cleanslop billing --json` and `whoami --json` print `webBilling: {command: "cleanslop billing", emailMasked}`. Only an older server's typed-address fallback still includes `url`.
- A Link sign-in on a GitHub account (after `cleanslop link-identity`) still scans a pushed GitHub repo when uploads are off on the server.
- Claude Code skill: include the web link when the CLI printed one, otherwise the scan id and `cleanslop report <id>`. Never invent a missing web URL. The billing question's "Buy with Link instead" option is only when it is listed.
- When Link sign-in fails and the server offers Google, the `link_failed` question offers Google next to GitHub.
- Checking whether link-cli is installed gives up after 2 seconds instead of 15, so the connect question isn't held up.
- `login --resume` on a locally expired pending code uses `reauth` without the dead approval URL or code. It reprints the approval prompt only when the server still says the human hasn't decided; resuming an already-denied login stops without that prompt.

## 0.2.2

- When a scan would cost more than 4 credits, the `scan_credits` question has a third option: "Scan for N credits, don't ask again". It reruns with `--confirm-credits <credits> --dont-ask-again`, which starts the scan and turns off asking before scans over 4 credits on the account, like "Don't ask again" on cleanslop.com. Turn asking back on in Account. `--dont-ask-again` without `--confirm-credits` is a usage error.
- `cleanslop share [id]` makes a public link to a finished report, the same one Copy for LLM makes on cleanslop.com, for handing the report to someone else or another LLM. Anyone with the link can read the report for 24 hours, and it cannot be revoked. Without `--confirm` it only asks (exit 10, `CLEANSLOP_ACTION_REQUIRED: share_report`); with it, it prints a review prompt followed by the link (`--json`: `url`, `expiresAt`, `prompt`). While review is still running it exits 75 and prints the command to rerun, flags kept; when review stopped short it exits 12, and an expired scan exits 12 (also for `email`). `--confirm` and `--from-report` work only with `share`.
- A finished report's `fix_findings` question has a "Share a public link (24h)" option, and a finished report with nothing to fix ends with the `share_report` question instead of no question (its lead says when the CVE review was skipped). When review stopped short and only suspected findings remain, there is no question, and the report's Next steps say to verify them and ask before editing. "Show me first" now hands the agent a follow-up question (Apply them / Share / Stop) to ask after its plan, and "Not now" says the human can ask for a link later. Fix answers rescan with the same command you scanned with.
- Report questions read only the server's header line and summary, so a code snippet in a preview can't produce a question or a command.
- Claude Code skill and plugin 0.2.2: ask CleanSlop's questions with exactly their options, never your own, scheduled and recurring scans included; pass `--dont-ask-again` only when the human chose it. Make a share link only when the human chooses it or asks, and never post it anywhere yourself. When review stopped short, verify the suspected findings, tell the human what you found and ask before editing; never edit on your own.
- Questions: an agent whose question tool can't show option descriptions shows each option as 'Label — description' instead of dropping them.

## 0.2.1

- `cleanslop scan --security` starts a Security scan on any plan: a separate scan with its own checks and report. It is always full, costs half a full scan of the repo, and asks before charging over 4 credits like any scan. It prints `Security scan: a full scan with its own report.` Works for GitHub repos and uploads.
- `--security` checks first that the server runs Security scans, and stops without starting or charging anything when it doesn't (exit 12), instead of running a readiness scan.
- `--upload --security` reuses an earlier scan of the same files only when it was a Security scan, and a plain upload never reuses a Security scan.
- `--json` scans include `profile` (`quality` or `security`) when the server sends it.
- Claude Code skill: run a Security scan only when the human asks for one ("Security scan with cleanslop.com" is that ask). It costs 1 credit during launch pricing.
- `login --link` no longer sends the Terms date it was built with when you agree to the terms. The server records its own current Terms version.

## 0.2.0

- Scans now cost scan credits: 4 credits per scan, and every balance, plan allowance and pack is shown ×4 (a 5-scan pack is 20 credits). Nothing costs more than before.
- `cleanslop whoami` shows your plan's monthly credits and your remaining credits when the server sends them; older servers still show scans.
- `cleanslop redeem` and `cleanslop credits buy --link` report what was added and your balance in credits.
- `--json` output keeps the old scan fields and adds `creditBalance` (whoami) and `creditsGranted` / `purchasedCredits` (redeem).
- When a scan would cost more than 4 credits, `cleanslop scan` stops before charging and asks (exit 10, `CLEANSLOP_QUESTION` id `scan_credits`): scan for that price, or stop. After a yes, rerun with `--confirm-credits <credits>`. A started scan prints the credits it holds ("Reserved 8 credits for this scan"); if it reads less, the difference comes back.
- Rescans are incremental: `cleanslop scan` builds on the last scan of the branch, or of the uploaded folder, and costs only the files changed since. It prints `Incremental scan building on <scan id>`, or `Full scan: <why>` when there is nothing to build on. `--full` rescans everything. `--json` scans include `incremental` and `parentScanId`.
- When nothing changed since the last scan, `cleanslop scan` stops before charging and asks (exit 10, `CLEANSLOP_QUESTION` id `scan_unchanged`): scan everything again with `--full`, or stop.
- Credit packs are described in credits, not scans: `p15 (60 credits, 48.00 USD, 0.80 USD per credit)`. The Link line item says the pack's credits too (it said its scans).
- `cleanslop whoami` says `a scan uses 1 to 20 by size` when the server prices scans by size, and still `a scan uses 4` while every scan costs 4.
- Every request sends `X-CleanSlop-CLI-Features: confirm-credits`, so the server knows this CLI can confirm scan prices even when it is a source build.
- Claude Code plugin 0.2.0: the skill tells the agent to ask before a scan over 4 credits and never to pass a price the human did not approve, and to use `--full` only when the human asks to rescan everything.
- The Claude Code plugin moved to [cleanslop/skills](https://github.com/cleanslop/skills), alongside the MCP Registry entry. Install it with `/plugin marketplace add cleanslop/skills`. The `cleanslop` marketplace in this repository now points there, so existing installs keep updating.

## 0.1.7

- Stripe Link sign-in no longer asks for your balances and transactions. link-cli 1.1 and later request them by default; the CLI now opts out with `--no-financial-insights`. A session that already granted them keeps them until `link-cli auth logout`.
- Needs link-cli 1.2.0 or later. An older `link-cli` on PATH is skipped for the bundled `npx @stripe/link-cli@1.3.0` (was 0.29.0), which opens browser links on Windows without going through `cmd`; a `CLEANSLOP_LINK_CLI` older than 1.2.0 is an error.
- link-cli always runs from the CLI's config folder, with the project's `node_modules/.bin` taken off PATH, so the repo you scan can't choose which link-cli or npm settings are used. Your existing Link session is shared and left as it is.
- 3D Secure and other Link verification steps now finish on the same payment. Before, the CLI dropped the payment and asked for a new one. It shows Link's message and link, and waits.
- A Link payment that fails stops at once with Link's reason and an offer to try again, instead of waiting out the approval timer.
- A credit-pack payment (the Link spend request and its token) now expires about 3 hours after it is created instead of 7 days. How long you have to approve it does not change. Monthly plans are unchanged.
- A payment Link already shows as charged is never paid again: a rerun finishes the original purchase, or says it already went through (or is still processing).
- If Link asks you to do something first (for example add a payment method), the CLI says so with Link's link, and starts a new payment only after you say Done.
- A Link step with no details yet keeps the same payment and keeps checking, instead of dropping it.
- A relative `CLEANSLOP_LINK_CLI` path is read from your working folder; prerelease link-cli builds count as older than 1.2.0.
- Prices show each currency's decimal places.

## 0.1.6

- Claude Code plugin 0.1.3: adds a README describing what the plugin runs and sends, and a description that covers the skill, the MCP server and the CLI, ahead of listing it in Anthropic's plugin directory.
- Plugin README: Stripe Link sign-ins upload the working tree on every scan without asking (only GitHub sign-ins ask first), what an upload leaves out, and that GitHub accounts buy on cleanslop.com while Link accounts approve in Link.
- Marketplace description matches the plugin's.
- README: npm version, license and Node version badges.
- No changes to the CLI itself.

## 0.1.5

- Claude Code plugin 0.1.2: adds an icon, author details and a privacy policy link. Existing installs pick it up with `claude plugin update cleanslop@cleanslop`.
- npm keywords, so the package shows up in npm search.
- No changes to the CLI itself.

## 0.1.4 - 2026-10-28

- Open source under the MIT license. Releases are now built from this repository and published with npm provenance.
- **Requires Node 22 or later** (was 20; Node 20 is end-of-life).
- This repository is also a Claude Code plugin marketplace: `/plugin marketplace add cleanslop/cli`.
- No changes to CLI commands or behaviour.

## 0.1.3 and earlier

Released before the source was public.
