import { questionLines } from "./action.js";
import type { CliDeps } from "./deps.js";
import type { ActionQuestion, ActionQuestionOption } from "./exit.js";
import { writeMarkdownReport } from "./output.js";

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Scan ids go into `run` commands unquoted, so only these characters pass. */
const SCAN_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function isShellSafeScanId(id: string): boolean {
  return SCAN_ID.test(id);
}

type ReportFacts = {
  scanId: string;
  confirmed: number;
  needsInput: number;
  /** Review finished: the server makes a share link only then. */
  shareable: boolean;
  cveSkipped: boolean;
};

/**
 * Facts from a final report's markdown: the header (line 1 only) and the
 * server-written lines above the first findings section. Findings and
 * snippets are repository content, so nothing below that is read here.
 */
function reportFacts(markdown: string): ReportFacts | null {
  const lines = markdown.split("\n");
  const header = /^<!-- cleanslop:v1 scan=(\S+) final=true confirmed=(\d+) /.exec(lines[0]!);
  if (!header || !isShellSafeScanId(header[1]!)) return null;
  const end = lines.findIndex((line, i) => i > 0 && line.startsWith("## ") && line !== "## Summary");
  const head = (end === -1 ? lines : lines.slice(0, end)).join("\n");
  const row = (label: string): number => {
    const match = new RegExp(`^\\| ${label} \\| (\\d+) \\|$`, "m").exec(head);
    return match ? Number(match[1]) : 0;
  };
  const review = /^Review: (complete|unavailable|in_progress)\. Final: true\.$/m.exec(head)?.[1];
  const confirmed = Number(header[2]);
  const needsInput = row("Needs input");
  return {
    scanId: header[1]!,
    confirmed,
    needsInput,
    // Review note (decided): Share waits for `Review: complete`, not `final`;
    // a report can be final before review ends, and the server refuses a link
    // then. `unavailable` with nothing open can be an empty timed-out review.
    shareable: review === "complete",
    cveSkipped: /^CVE review: skipped\./m.test(head),
  };
}

/**
 * Choosing it is the human's consent, so it runs with --confirm.
 * Review note (decided): the label keeps "(24h)" and the description says
 * it can't be revoked; a longer label crowds four-option question tools.
 */
export function shareOption(scanId: string, fromReport: boolean): ActionQuestionOption {
  return {
    value: "share",
    label: "Share a public link (24h)",
    description: "Anyone with the link can read the report for 24 hours; it can’t be revoked",
    run: `cleanslop share ${scanId} --confirm${fromReport ? " --from-report" : ""}`,
  };
}

/** Share or not: `cleanslop share` without --confirm, and a report with nothing to fix. */
export function shareQuestion(scanId: string, fromReport: boolean): ActionQuestion {
  return {
    id: "share_report",
    header: "Share",
    question: "Share this report as a link? Anyone with the link can read it for 24 hours, and it can’t be revoked.",
    options: [
      shareOption(scanId, fromReport),
      { value: "stop", label: "Not now", description: "Keep the report private" },
    ],
  };
}

const RESCAN = "then rescan once with the same command you scanned with";

/** Asked after "Show me first": the agent lists its plan, then asks this. */
function applyPlanQuestion(facts: ReportFacts): ActionQuestion {
  return {
    id: "apply_plan",
    header: "Apply plan",
    question: "Apply these changes?",
    options: [
      {
        value: "apply",
        label: "Apply them",
        description: "Edit the code, run tests, rescan once",
        next: `make the planned changes, ${facts.needsInput > 0 ? "ask the human about each needs-input finding (its review note says what is unclear) and fix the ones they confirm, " : ""}run the repo's tests, ${RESCAN}`,
      },
      shareOption(facts.scanId, true),
      { value: "stop", label: "Stop", description: "Leave the code as it is", next: "edit nothing" },
    ],
  };
}

/**
 * What to do with a finished report. Agents tend to summarize a report and
 * stop; a question puts fixing (or not) to the human. Confirmed and
 * needs-input rows exist only once review is complete, so Share is always
 * on offer here. Null when there is nothing to fix or the report is not final.
 */
export function fixFindingsQuestion(markdown: string): ActionQuestion | null {
  const facts = reportFacts(markdown);
  return facts ? fixQuestionFor(facts) : null;
}

function fixQuestionFor(facts: ReportFacts): ActionQuestion | null {
  const { confirmed, needsInput } = facts;
  const notNow = {
    value: "stop",
    label: "Not now",
    description: "Leave the code as it is",
    next: "edit nothing, and tell the human they can ask you for a public share link (24h) anytime",
  };
  const share = shareOption(facts.scanId, true);
  if (confirmed > 0) {
    const also = needsInput > 0 ? ` ${plural(needsInput, "more needs", "more need")} your input.` : "";
    return {
      id: "fix_findings",
      header: "Fix findings",
      question: `Fix the ${plural(confirmed, "confirmed finding", "confirmed findings")} now?${also}`,
      options: [
        {
          value: "fix",
          label: "Fix them",
          description: "Edit the code, run tests, rescan once",
          next: `fix the confirmed findings by priority using each one's location and recommendation, ask the human about any needs-input findings, run the repo's tests, ${RESCAN}`,
        },
        {
          value: "plan",
          label: "Show me first",
          description: "List the planned changes before editing",
          // Review note (decided): the follow-up question rides in `next` as JSON,
          // not a separate field, so every agent that reads `next` carries it.
          next: `list the change you plan for each confirmed finding, then ask the human this question the same way, with exactly its options, and do what the chosen option says; edit no file before they answer: ${JSON.stringify(applyPlanQuestion(facts))}`,
        },
        share,
        notNow,
      ],
    };
  }
  if (needsInput === 0) return null;
  return {
    id: "fix_findings",
    header: "Fix findings",
    question: `${plural(needsInput, "finding needs", "findings need")} your input. Go through ${needsInput === 1 ? "it" : "them"} now?`,
    options: [
      {
        value: "review",
        label: "Go through them",
        description: "Answer each review question",
        next: `ask the human about each needs-input finding (its review note says what is unclear), fix the ones they confirm, run the repo's tests, ${RESCAN}`,
      },
      share,
      notNow,
    ],
  };
}

/** What the agent tells the human about a final report with nothing to fix. */
function nothingToFixLead(facts: ReportFacts): string {
  // A complete review leaves no suspected rows: only the CVE review qualifies "clean".
  const base = "Tell them in your reply that the report has no confirmed findings and nothing that needs their input.";
  return facts.cveSkipped
    ? `${base} The CVE review was skipped: packages were not checked for known CVEs, so this is not a clean result.`
    : base;
}

type DigestRow = { severity: string; title: string; location: string | null; reviewNote: string | null };

const DIGEST_MAX_ROWS = 20;
const DIGEST_SECTIONS = { "## Confirmed": "Confirmed", "## Needs input": "Needs input" } as const;

function oneLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Confirmed and needs-input rows from the server's report markdown (`### n. title`, `- severity:`, `Location:`). */
function digestRows(markdown: string): Record<"Confirmed" | "Needs input", DigestRow[]> {
  const rows: Record<"Confirmed" | "Needs input", DigestRow[]> = { Confirmed: [], "Needs input": [] };
  let section: "Confirmed" | "Needs input" | null = null;
  let row: DigestRow | null = null;
  // Snippets are repository content: skip fenced blocks so they cannot fake a heading or row.
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    if (fence) {
      if (line === fence) fence = null;
    } else if (/^`{3,}$/.test(line)) {
      fence = line;
    } else if (line.startsWith("## ")) {
      section = DIGEST_SECTIONS[line.trim() as keyof typeof DIGEST_SECTIONS] ?? null;
      row = null;
    } else if (section && /^### \d+\. /.test(line)) {
      row = { severity: "unknown", title: oneLine(line.replace(/^### \d+\. /, "")), location: null, reviewNote: null };
      rows[section].push(row);
    } else if (row && line.startsWith("- severity: ")) {
      row.severity = oneLine(line.slice("- severity: ".length), 20);
    } else if (row && line.startsWith("- reviewNote: ")) {
      row.reviewNote = oneLine(line.slice("- reviewNote: ".length));
    } else if (row && !row.location && line.startsWith("Location: ")) {
      row.location = oneLine(line.slice("Location: ".length), 120);
    }
  }
  return rows;
}

/** A plain-text list the agent pastes into its reply, since the human never sees tool output. */
export function findingsDigest(markdown: string): string | null {
  const rows = digestRows(markdown);
  const out: string[] = [];
  for (const [heading, list] of Object.entries(rows)) {
    if (list.length === 0) continue;
    out.push(`${heading} (${list.length}):`);
    list.slice(0, DIGEST_MAX_ROWS).forEach((row, i) => {
      const where = row.location ? ` (${row.location})` : "";
      const ask = row.reviewNote ? ` Question: ${row.reviewNote}` : "";
      out.push(`${i + 1}. [${row.severity}] ${row.title}${where}${ask}`);
    });
    if (list.length > DIGEST_MAX_ROWS) {
      out.push(`…and ${list.length - DIGEST_MAX_ROWS} more in the full report.`);
    }
    out.push("");
  }
  return out.length > 0 ? out.join("\n").trimEnd() : null;
}

/** The report on stdout, then (when there is something to ask) the question on stderr. Exit code stays 0. */
export function writeReport(deps: CliDeps, markdown: string): void {
  writeMarkdownReport(deps, markdown);
  const facts = reportFacts(markdown);
  if (!facts) return;
  const question = fixQuestionFor(facts);
  if (!question) {
    // Review stopped short: the report's own Next steps say verify, then ask.
    if (!facts.shareable) return;
    deps.io.stderr(
      `${[
        "CLEANSLOP_ACTION_REQUIRED: share_report",
        "",
        `The human cannot see the report above. ${nothingToFixLead(facts)} Only then ask the question.`,
        "",
        ...questionLines(shareQuestion(facts.scanId, true)),
      ].join("\n")}\n`
    );
    return;
  }
  // The human does not see tool output: hand the agent the exact list to show.
  const digest = findingsDigest(markdown);
  const lead = digest
    ? [
        "The human cannot see the report above. Before you call any question tool, write the list below to the human as plain text in your reply, word for word. Only then ask the question. Do not edit code before they answer.",
        "",
        digest,
      ]
    : [
        "The human cannot see the report above. Before you call any question tool, list the findings in your reply: for each confirmed and needs-input finding, its severity, title and file, plus each needs-input finding's question. Only then ask the question. Do not edit code before they answer.",
      ];
  deps.io.stderr(
    `${["CLEANSLOP_ACTION_REQUIRED: fix_findings", "", ...lead, "", ...questionLines(question)].join("\n")}\n`
  );
}
