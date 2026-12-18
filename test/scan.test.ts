import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, test } from "node:test";
import { createDefaultDeps } from "../src/deps.js";
import { credentialsPath, pendingSpendPath, writePendingSpend } from "../src/credentials.js";
import { runCli } from "../src/main.js";
import { startFakeServer, type FakeState } from "./fake-server.js";
import {
  TEST_TOKEN,
  assertNoToken,
  gitStub,
  makeDeps,
  questionFrom,
  tempHome,
} from "./helpers.js";

const FAKE_LINK_CLI = join(
  dirname(fileURLToPath(import.meta.url)),
  "fake-link-cli.mjs"
);
chmodSync(FAKE_LINK_CLI, 0o755);

const linkEnvKeys = [
  "FAKE_LINK_MODE",
  "FAKE_LINK_STATE",
  "FAKE_SPEND_REQUEST_ID",
  "FAKE_SPEND_STATUS",
  "FAKE_SPEND_RESOLUTION",
  "FAKE_SPT",
] as const;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()?.();
  }
  for (const key of linkEnvKeys) delete process.env[key];
});

function sptOutOfScansBody(
  origin: string,
  packs: Array<{ pack: "p5" | "p15" | "p40"; amount: number; best?: true }> = [
    { pack: "p5", amount: 1000 },
  ],
  promo = false,
  webBilling = false
) {
  return {
    error: "out_of_scans",
    message: "This account is out of scans.",
    action: {
      kind: "ask_human",
      humanPrompt:
        "Ask the human which CleanSlop credit pack to buy with Link: p5 (20 credits, 10.00 USD, 0.50 USD per credit). If they pick one, run `cleanslop credits buy --link --pack <pack> --no-wait`, relay its approval prompt (Link notifies their Link app; there is usually no link), and after they approve run `cleanslop credits buy --link --resume`. Then rerun the scan.",
    },
    payment: {
      methods: packs.map((pack) => ({
        kind: "stripe_spt",
        pack: pack.pack,
        amount: pack.amount,
        currency: "usd",
        networkId: "profile_from_402",
        purchaseUrl: `${origin}/api/agent/v1/credits/purchases`,
        ...(pack.best ? { best: true } : {}),
      })),
      ...(promo
        ? { promo: { command: "cleanslop redeem <code>", mcpTool: "promo_redeem" } }
        : {}),
      ...(webBilling ? { webBilling: WEB_BILLING(origin) } : {}),
    },
  };
}

const WEB_BILLING = (origin: string) => ({
  url: `${origin}/signin/email`,
  emailMasked: "s***@p***.io",
});
const MONTHLY_PLAN = {
  value: "web_billing",
  label: "Credits or plan",
  description: "Buy credits or subscribe on the CleanSlop website",
  run: "cleanslop billing",
};

function readLinkState(path: string): {
  creates: number;
  lastAmount?: string | null;
  lastNetworkId?: string | null;
  lastTest?: boolean;
  lastCreateStatus?: string | null;
} {
  return JSON.parse(readFileSync(path, "utf8")) as {
    creates: number;
    lastAmount?: string | null;
    lastNetworkId?: string | null;
    lastTest?: boolean;
    lastCreateStatus?: string | null;
  };
}

async function connected(origin: string, home: string) {
  const setup = makeDeps({ origin, home });
  assert.equal(await runCli(["login"], setup.deps), 0);
  return setup;
}

test("scan happy path prints markdown and --json prints one document", async () => {
  const fake = await startFakeServer();
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);

  const md = makeDeps({ origin: fake.origin, home, git: gitStub() });
  const mdCode = await runCli(["scan"], md.deps);
  assert.equal(mdCode, 0);
  assert.match(md.cap.out(), /<!-- cleanslop:v1 scan=scan_1/);
  assert.match(md.cap.out(), /A finding/);
  assert.equal(fake.state.created.length, 1);
  const body = fake.state.created[0] as {
    remote: string;
    commitSha: string;
    branch: string;
  };
  assert.equal(body.remote, "https://github.com/acme/app.git");
  assert.equal(body.commitSha, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(body.branch, "main");
  assertNoToken(md.cap.out() + md.cap.err());

  const js = makeDeps({ origin: fake.origin, home, git: gitStub() });
  const jsCode = await runCli(["scan", "--json", "--force"], js.deps);
  assert.equal(jsCode, 0);
  const parsed = JSON.parse(js.cap.out()) as {
    scan: { id: string };
    report: { schema: string };
  };
  assert.equal(parsed.scan.id, "scan_1");
  assert.equal(parsed.report.schema, "cleanslop.report.v1");
  assertNoToken(js.cap.out() + js.cap.err());
});

test("dirty or unpushed HEAD exits 13 with ACTION_REQUIRED", async () => {
  const fake = await startFakeServer();
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);

  const dirty = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub({ dirty: true }),
  });
  assert.equal(await runCli(["scan"], dirty.deps), 13);
  assert.match(dirty.cap.err(), /CLEANSLOP_ACTION_REQUIRED: ask_human/);
  assert.match(dirty.cap.err(), /commit and push/);
  assert.equal(questionFrom(dirty.cap.err())?.id, "push_first");

  const unpushed = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub({ unpushed: true }),
  });
  assert.equal(await runCli(["scan"], unpushed.deps), 13);
  assert.match(unpushed.cap.err(), /CLEANSLOP_ACTION_REQUIRED/);

  const base = gitStub();
  const untracked = makeDeps({
    origin: fake.origin,
    home,
    git: async (args) => {
      const key = args.join(" ");
      if (key === "status --porcelain") {
        return {
          ok: true,
          stdout: "?? untracked.txt\n",
          stderr: "",
          code: 0,
        };
      }
      return base(args);
    },
  });
  assert.equal(await runCli(["scan"], untracked.deps), 13);
});

test("origin not on github.com exits 13", async () => {
  const fake = await startFakeServer();
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub({ remote: "https://gitlab.com/acme/app.git" }),
  });
  assert.equal(await runCli(["scan"], deps), 13);
  assert.match(cap.err(), /github.com/);
});

test("409 already_scanned asks whether to run a full scan", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 409,
      body: {
        error: "already_scanned",
        message: "Nothing changed since the scan this one would build on.",
        action: {
          kind: "ask_human",
          humanPrompt: "Nothing changed since the last scan. Scan everything again anyway?",
        },
      },
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const asked = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], asked.deps), 10);
  const question = questionFrom(asked.cap.err());
  assert.equal(question?.id, "scan_unchanged");
  assert.deepEqual(
    question?.options.map((o) => [o.value, o.next ?? null]),
    [
      ["full", "run the same cleanslop command again, with --full added"],
      ["stop", null],
    ]
  );
});

test("409 credits_confirmation_required asks, and --confirm-credits / --dont-ask-again send the choice", async () => {
  const priced = {
    error: "credits_confirmation_required",
    message: "This scan costs 8 credits. Ask the human, then start it again with confirmCredits: 8.",
    action: { kind: "ask_human", humanPrompt: "This repo is L: 8 credits. Continue?" },
    credits: 8,
    tier: "L",
  };
  const fake = await startFakeServer((state) => {
    state.scanError = { status: 409, body: priced };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);

  const asked = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], asked.deps), 10);
  assert.match(asked.cap.err(), /CLEANSLOP_ACTION_REQUIRED: ask_human/);
  const question = questionFrom(asked.cap.err());
  assert.equal(question?.id, "scan_credits");
  assert.equal(question?.question, "This repo is L: 8 credits. Continue?");
  assert.deepEqual(
    question?.options.map((o) => [o.label, o.next ?? null]),
    [
      ["Scan for 8 credits", "run the same cleanslop command again, with --confirm-credits 8 added"],
      [
        "Scan for 8 credits, don't ask again",
        "run the same cleanslop command again, with --confirm-credits 8 --dont-ask-again added",
      ],
      ["Not now", null],
    ]
  );

  // Without a price there is nothing to approve: the prompt alone.
  fake.state.scanError = { status: 409, body: { ...priced, credits: undefined } };
  const bare = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], bare.deps), 10);
  assert.equal(questionFrom(bare.cap.err()), null);

  fake.state.scanError = null;
  for (const [reserved, line] of [
    [8, /Reserved 8 credits for this scan/],
    [1, /Reserved 1 credit for this scan/],
  ] as const) {
    fake.state.scanReserved = reserved;
    const approved = makeDeps({ origin: fake.origin, home, git: gitStub() });
    assert.equal(await runCli(["scan", "--confirm-credits", "8"], approved.deps), 0);
    assert.equal((fake.state.created.at(-1) as { confirmCredits?: number }).confirmCredits, 8);
    assert.equal((fake.state.created.at(-1) as { dontAskAgain?: boolean }).dontAskAgain, undefined);
    assert.match(approved.cap.err(), line);
  }
  // "Don't ask again" rides along with the approved price.
  const dontAsk = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(
    await runCli(["scan", "--confirm-credits", "8", "--dont-ask-again"], dontAsk.deps),
    0
  );
  assert.deepEqual(
    [fake.state.created.at(-1)].map((b) => {
      const body = b as { confirmCredits?: number; dontAskAgain?: boolean };
      return [body.confirmCredits, body.dontAskAgain];
    }),
    [[8, true]]
  );
  // Nothing held (a joined or same-commit scan): no line.
  fake.state.scanReserved = 0;
  const joined = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], joined.deps), 0);
  assert.doesNotMatch(joined.cap.err(), /Reserved/);
  assert.equal((fake.state.created.at(-1) as { confirmCredits?: number }).confirmCredits, undefined);

  const bad = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan", "--confirm-credits", "eight"], bad.deps), 2);
  assert.match(bad.cap.err(), /--confirm-credits must be a whole number of credits/);
  // On its own it would approve nothing.
  const alone = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan", "--dont-ask-again"], alone.deps), 2);
  assert.match(alone.cap.err(), /--dont-ask-again goes with --confirm-credits/);
});

test("--full asks for a full scan; the start says what it builds on or why it is full", async () => {
  const fake = await startFakeServer();
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const run = async (argv: string[], extra: Record<string, unknown> | null) => {
    fake.state.scanStartExtra = extra;
    const { deps, cap } = makeDeps({ origin: fake.origin, home, git: gitStub() });
    assert.equal(await runCli(argv, deps), 0);
    return { err: cap.err(), body: fake.state.created.at(-1) as { mode?: string } };
  };

  const full = await run(["scan", "--full"], { fullScanReason: "requested" });
  assert.equal(full.body.mode, "full");
  assert.match(full.err, /Full scan: a full scan was asked for\./);

  const plain = await run(["scan"], { fullScanReason: "no_parent" });
  assert.equal(plain.body.mode, undefined);
  assert.match(plain.err, /Full scan: no earlier scan to build on\./);

  const unknown = await run(["scan"], { fullScanReason: "something_new" });
  assert.match(unknown.err, /Full scan: something_new\./);

  const incremental = await run(["scan"], {
    fullScanReason: null,
    scan: { ...fake.state.scan, incremental: true, parentScanId: "scan_0" },
  });
  assert.match(incremental.err, /Incremental scan building on scan_0\./);

  // A joined or deduped scan, or an older server: no line.
  for (const extra of [{ created: false, fullScanReason: "no_parent" }, null]) {
    const quiet = await run(["scan"], extra);
    assert.doesNotMatch(quiet.err, /Incremental scan|Full scan/);
  }
});

test("--security starts a Security scan and says so", async () => {
  const fake = await startFakeServer();
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  fake.state.scanStartExtra = {
    fullScanReason: null,
    scan: { ...fake.state.scan, profile: "security" },
  };
  const started = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan", "--security"], started.deps), 0);
  const body = fake.state.created.at(-1) as { profile?: string; mode?: string };
  assert.equal(body.profile, "security");
  assert.equal(body.mode, undefined);
  assert.match(started.cap.err(), /Security scan: a full scan with its own report\./);
  assert.doesNotMatch(started.cap.err(), /Full scan:|Incremental scan/);

  fake.state.scanStartExtra = null;
  const plain = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], plain.deps), 0);
  assert.equal((fake.state.created.at(-1) as { profile?: string }).profile, undefined);

  // A server without Security scans (older, or turned off) would run a
  // readiness scan instead: refused before anything starts.
  for (const securityScans of [null, false]) {
    fake.state.securityScans = securityScans;
    const before = fake.state.created.length;
    const refused = makeDeps({ origin: fake.origin, home, git: gitStub() });
    assert.equal(await runCli(["scan", "--security"], refused.deps), 12);
    assert.match(
      refused.cap.err(),
      /Security scans aren't available on .* yet\. Nothing was started or charged\./
    );
    assert.equal(fake.state.created.length, before);
  }
});

test("scan --upload --security reuses only a Security scan of the same files", async () => {
  const fake = await startFakeServer((state) => {
    state.uploads = true;
    state.github = false;
    state.login = null;
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ toplevel: repo }),
    execFile: createDefaultDeps().execFile,
  });
  const reply = (profile: string | undefined) => ({
    status: 200,
    body: {
      scan: { ...fake.state.scan, id: `scan_${profile ?? "old"}`, source: "upload", profile },
      created: false,
      deduped: true,
      charged: null,
    },
  });

  // The pre-check asks for the Security profile, and a matching scan is reused.
  fake.state.reuseReply = reply("security");
  assert.equal(await runCli(["scan", "--security"], deps), 0, cap.err());
  assert.equal((fake.state.reuses.at(-1) as { profile?: string }).profile, "security");
  assert.match(cap.err(), /reusing it without uploading/);
  assert.equal(fake.state.uploaded.length, 0);

  // A readiness scan (or one from a server that names no profile) never stands in for it.
  for (const profile of ["quality", undefined]) {
    fake.state.reuseReply = reply(profile);
    assert.equal(await runCli(["scan", "--security"], deps), 0, cap.err());
  }
  assert.equal(fake.state.uploaded.length, 2);
  assert.equal((fake.state.created.at(-1) as { profile?: string }).profile, "security");

  // And a Security scan never stands in for a readiness scan.
  fake.state.reuseReply = reply("security");
  assert.equal(await runCli(["scan"], deps), 0, cap.err());
  assert.equal((fake.state.reuses.at(-1) as { profile?: string }).profile, undefined);
  assert.equal(fake.state.uploaded.length, 3);
});

test("402 out_of_scans exits 11 with ACTION_REQUIRED top-up", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: {
        error: "out_of_scans",
        message: "No scans remaining.",
        action: {
          kind: "open_url",
          url: "https://app.cleanslop.com/credits?from=agent",
          humanPrompt: "Ask the human to buy more scans.",
        },
      },
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const { deps, cap } = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], deps), 11);
  assert.match(cap.err(), /CLEANSLOP_ACTION_REQUIRED: top-up/);
  assert.match(cap.err(), /credits\?from=agent/);
  const question = questionFrom(cap.err());
  assert.equal(question?.id, "web_checkout");
  assert.match(question?.question ?? "", /credits\?from=agent/);
  assert.deepEqual(
    question?.options.map((o) => [o.label, o.next ?? null]),
    [
      ["Done", "rerun the scan"],
      ["Not now", null],
    ]
  );
  assertNoToken(cap.out() + cap.err());
});

test("402 out_of_scans with a promo still possible asks checkout, promo, or not now", async () => {
  const promo = { command: "cleanslop redeem <code>", mcpTool: "promo_redeem" };
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: {
        error: "out_of_scans",
        message: "No scans remaining.",
        action: {
          kind: "open_url",
          url: "https://app.cleanslop.com/credits?from=agent",
          humanPrompt: "Ask the human to buy more scans.",
        },
        payment: { methods: [], promo },
      },
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const web = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], web.deps), 11);
  const question = questionFrom(web.cap.err());
  assert.equal(question?.id, "top_up_method");
  assert.equal(question?.header, "Add scans");
  assert.deepEqual(
    question?.options.map((o) => o.value),
    ["checkout", "promo", "none"]
  );
  assert.match(question?.options[1]?.next ?? "", /`cleanslop redeem <code>` with exactly what they type/);

  // Link grant with payments off: no checkout URL, so promo or stop.
  fake.state.scanError = {
    status: 402,
    body: {
      error: "out_of_scans",
      message: "No scans remaining.",
      action: { kind: "ask_human", humanPrompt: "Contact CleanSlop for credits." },
      payment: { methods: [], promo },
    },
  };
  const contact = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], contact.deps), 11);
  assert.deepEqual(
    questionFrom(contact.cap.err())?.options.map((o) => o.value),
    ["promo", "none"]
  );
});

test("401 revoked exits 10", async () => {
  const fake = await startFakeServer();
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  fake.state.scanError = {
    status: 401,
    body: { error: "token_revoked", message: "This token was revoked." },
  };
  const { deps, cap } = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], deps), 10);
  assert.match(cap.err(), /CLEANSLOP_ACTION_REQUIRED: reauth/);
});

test("repo_not_connected exits 10 with install link", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 404,
      body: {
        error: "repo_not_connected",
        message: "Install the GitHub App.",
        action: {
          kind: "open_url",
          url: "https://app.cleanslop.com/agent/install?repo=acme%2Fapp",
          humanPrompt: "Ask the human to install the CleanSlop GitHub App.",
        },
      },
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const { deps, cap } = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], deps), 10);
  assert.match(cap.err(), /CLEANSLOP_ACTION_REQUIRED: install/);
  assert.match(cap.err(), /agent\/install/);
  const question = questionFrom(cap.err());
  assert.equal(question?.id, "github_install");
  assert.match(question?.question ?? "", /agent\/install\?repo=acme%2Fapp/);
});

test("report_not_ready with --wait exits 75 and prints resume", async () => {
  const fake = await startFakeServer((state) => {
    state.scan.status = "running";
    state.scan.final = false;
    state.scan.pollAfterSec = 10;
    state.scan.progress = { phase: "harness", label: "Analyzing" };
    state.reportError = {
      status: 409,
      body: {
        error: "report_not_ready",
        message: "This scan is not finished yet.",
        action: { kind: "wait", retryAfterSec: 10 },
      },
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    defaultWaitMs: 50,
    minPollMs: 10,
  });
  const code = await runCli(["scan", "--wait", "50"], deps);
  assert.equal(code, 75);
  assert.match(cap.err(), /cleanslop status scan_1 --wait/);
});

test("CLEANSLOP_TOKEN override never writes that token in stdout", async () => {
  const fake = await startFakeServer();
  cleanups.push(fake.close);
  const home = tempHome();
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_TOKEN: TEST_TOKEN },
  });
  assert.equal(await runCli(["whoami"], deps), 0);
  assert.match(cap.out(), /…abcd|token …abcd/);
  assert.doesNotMatch(cap.out(), new RegExp(TEST_TOKEN));
  assert.equal(deps.fs.exists(credentialsPath(deps)), false);
});

function seedPackTree(home: string) {
  mkdirSync(join(home, "src"), { recursive: true });
  writeFileSync(join(home, "src", "app.ts"), "export const n = 1;\n");
}

async function dryRunScan(
  seed?: (state: FakeState) => void,
  extraArgs: string[] = []
) {
  const fake = await startFakeServer(seed);
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ toplevel: repo }),
    execFile: createDefaultDeps().execFile,
  });
  const code = await runCli(["scan", "--dry-run", ...extraArgs], deps);
  return { code, cap, fake };
}

test("scan --dry-run with uploads lists the pack and does not upload", async () => {
  const { code, cap, fake } = await dryRunScan((state) => {
    state.uploads = true;
    state.github = false;
    state.login = null;
  });
  assert.equal(code, 0, cap.err());
  assert.match(cap.err(), /Local upload preview:/);
  assert.match(cap.err(), /Nothing was uploaded or started/);
  assert.match(cap.err(), /src\/app.ts|1 files/);
  assert.equal(fake.state.uploaded.length, 0);
  assert.equal(fake.state.created.length, 0);
  assertNoToken(cap.out() + cap.err());
});

test("scan --dry-run on a GitHub account lists the pack and does not start a scan", async () => {
  const { code, cap, fake } = await dryRunScan();
  assert.equal(code, 0, cap.err());
  assert.match(cap.err(), /Local upload preview:/);
  assert.match(cap.err(), /Nothing was uploaded or started/);
  assert.match(cap.err(), /Local file uploads aren't enabled for this agent/);
  assert.equal(fake.state.created.length, 0);
  assert.equal(fake.state.uploaded.length, 0);
  assertNoToken(cap.out() + cap.err());
});

test("scan --dry-run --security still refuses when Security scans are off", async () => {
  const { code, cap, fake } = await dryRunScan(
    (state) => {
      state.securityScans = false;
    },
    ["--security"]
  );
  assert.equal(code, 12, cap.err());
  assert.match(cap.err(), /Security scans aren't available/);
  assert.doesNotMatch(cap.err(), /Local upload preview:/);
  assert.equal(fake.state.created.length, 0);
  assert.equal(fake.state.uploaded.length, 0);
});

test("scan --dry-run on a bridged Link+GitHub account does not POST a GitHub scan", async () => {
  const { code, cap, fake } = await dryRunScan((state) => {
    state.uploads = true;
    state.github = true;
  });
  assert.equal(code, 0, cap.err());
  assert.match(cap.err(), /Local upload preview:/);
  assert.match(cap.err(), /Nothing was uploaded or started/);
  assert.doesNotMatch(cap.err(), /Local file uploads aren't enabled for this agent/);
  assert.equal(fake.state.created.length, 0);
  assert.equal(fake.state.uploaded.length, 0);
  assert.doesNotMatch(cap.err(), /Uploading:/);
  assertNoToken(cap.out() + cap.err());
});

test("scan uploads when /me.uploads is true and skips dirty push checks", async () => {
  const fake = await startFakeServer((state) => {
    state.uploads = true;
    state.github = false;
    state.login = null;
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ toplevel: repo, dirty: true }),
    execFile: createDefaultDeps().execFile,
  });
  const code = await runCli(["scan"], deps);
  assert.equal(code, 0, cap.err());
  assert.match(cap.err(), /Uploading:/);
  assert.equal(fake.state.uploaded.length, 1);
  assert.equal(fake.state.created.length, 1);
  const body = fake.state.created[0] as { uploadId?: string };
  assert.equal(body.uploadId, "upl_1");
  assert.match(cap.out(), /<!-- cleanslop:v1 scan=scan_1/);
  assertNoToken(cap.out() + cap.err());
});

async function fallbackScan(
  argv: string[],
  git: Parameters<typeof gitStub>[0],
  setup?: Parameters<typeof startFakeServer>[0]
) {
  const fake = await startFakeServer((state) => {
    state.uploadFallback = true;
    setup?.(state);
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ toplevel: repo, ...git }),
    execFile: createDefaultDeps().execFile,
  });
  const code = await runCli(argv, deps);
  return { code, cap, fake };
}

test("GitHub grant with uploadFallback asks before uploading a folder that isn't on GitHub", async () => {
  for (const git of [
    { remote: "https://gitlab.com/acme/app.git" },
    { worktree: false },
    { noCommits: true },
  ]) {
    const asked = await fallbackScan(["scan"], git);
    assert.equal(asked.code, 13, asked.cap.err());
    const question = questionFrom(asked.cap.err());
    assert.equal(question?.id, "upload_local");
    assert.deepEqual(
      question?.options.map((o) => o.value),
      ["upload", "stop"]
    );
    assert.match(question?.options[0]?.next ?? "", /--upload, and keep --upload on later scans/);
    assert.equal(asked.fake.state.uploaded.length, 0);

    const { code, cap, fake } = await fallbackScan(["scan", "--upload"], git);
    assert.equal(code, 0, cap.err());
    assert.equal(fake.state.uploaded.length, 1);
    assert.equal((fake.state.created[0] as { uploadId?: string }).uploadId, "upl_1");
  }
});

test("GitHub grant with uploadFallback asks push or upload for a dirty tree, and --upload uploads", async () => {
  const asked = await fallbackScan(["scan"], { dirty: true });
  assert.equal(asked.code, 13);
  const question = questionFrom(asked.cap.err());
  assert.equal(question?.id, "push_or_upload");
  assert.deepEqual(
    question?.options.map((o) => o.value),
    ["upload", "pushed", "stop"]
  );
  assert.match(question?.options[0]?.next ?? "", /--upload/);
  assert.equal(asked.fake.state.uploaded.length, 0);

  const uploaded = await fallbackScan(["scan", "--upload"], { dirty: true });
  assert.equal(uploaded.code, 0, uploaded.cap.err());
  assert.equal(uploaded.fake.state.uploaded.length, 1);
  assert.equal((uploaded.fake.state.created[0] as { mode?: string }).mode, undefined);

  // An upload rescan: --full asks for a full one; the start says which it is.
  const full = await fallbackScan(["scan", "--upload", "--full"], { dirty: true }, (state) => {
    state.scanStartExtra = { fullScanReason: "requested" };
  });
  assert.equal(full.code, 0, full.cap.err());
  assert.equal((full.fake.state.created[0] as { mode?: string }).mode, "full");
  assert.match(full.cap.err(), /Full scan: a full scan was asked for\./);
});

test("GitHub grant with uploadFallback scans a clean pushed commit from GitHub", async () => {
  const { code, cap, fake } = await fallbackScan(["scan"], {});
  assert.equal(code, 0, cap.err());
  assert.equal(fake.state.uploaded.length, 0);
  assert.equal((fake.state.created[0] as { remote?: string }).remote, "https://github.com/acme/app.git");
});

test("GitHub grant with uploadFallback also offers an upload when the App is not installed", async () => {
  const { code, cap } = await fallbackScan(["scan"], {}, (state) => {
    state.scanError = {
      status: 404,
      body: {
        error: "repo_not_connected",
        message: "Install the GitHub App.",
        action: { kind: "open_url", url: "https://app.example/agent/install?repo=acme%2Fapp" },
      },
    };
  });
  assert.equal(code, 10);
  const question = questionFrom(cap.err());
  assert.equal(question?.id, "github_install");
  assert.deepEqual(
    question?.options.map((o) => o.value),
    ["done", "upload", "stop"]
  );
});

test("scan --upload without upload access exits 12 and uploads nothing", async () => {
  const { code, cap, fake } = await fallbackScan(["scan", "--upload"], {}, (state) => {
    state.uploadFallback = false;
  });
  assert.equal(code, 12);
  assert.match(cap.err(), /can't upload files/);
  assert.equal(fake.state.uploaded.length, 0);
});

test("scan upload sends the tar hash and skipped files, then uploads when nothing matches", async () => {
  const fake = await startFakeServer((state) => {
    state.uploads = true;
    state.github = false;
    state.login = null;
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  writeFileSync(join(repo, ".env"), "SECRET=1\n");
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ worktree: false }),
    execFile: createDefaultDeps().execFile,
  });
  assert.equal(await runCli(["scan"], deps), 0, cap.err());
  assert.equal(fake.state.reuses.length, 1);
  const asked = fake.state.reuses[0] as {
    surface: string;
    manifest: { treeSha256: string; contentSha256: string; excluded: unknown };
  };
  assert.equal(asked.surface, "cli");
  assert.match(asked.manifest.treeSha256, /^[0-9a-f]{64}$/);
  assert.notEqual(asked.manifest.treeSha256, asked.manifest.contentSha256);
  assert.deepEqual(asked.manifest.excluded, {
    total: 1,
    byReason: { "secret env file": 1 },
    files: [{ path: ".env", reason: "secret env file" }],
  });
  assert.equal(fake.state.uploaded.length, 1);
  const sent = JSON.parse(
    String((fake.state.uploaded[0] as { manifest: string }).manifest)
  ) as Record<string, unknown>;
  assert.deepEqual(sent, asked.manifest);
  assert.equal(fake.state.created.length, 1);
});

test("scan upload reuses a scan of the same files without uploading", async () => {
  const fake = await startFakeServer((state) => {
    state.uploads = true;
    state.github = false;
    state.login = null;
    state.reuseReply = {
      status: 200,
      body: {
        scan: {
          ...state.scan,
          id: "scan_same",
          source: "upload",
          commitSha: null,
          upload: { gitCommit: "abcdef1234567", localChanges: true, notScanned: null },
        },
        created: false,
        deduped: true,
        charged: null,
      },
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ toplevel: repo, dirty: true }),
    execFile: createDefaultDeps().execFile,
  });
  assert.equal(await runCli(["scan"], deps), 0, cap.err());
  assert.match(cap.err(), /Same files as scan scan_same; reusing it without uploading/);
  assert.match(cap.err(), /id=scan_same .*commit=abcdef1\+changes/);
  assert.equal(fake.state.uploaded.length, 0);
  assert.equal(fake.state.created.length, 0);
  assertNoToken(cap.out() + cap.err());
});

test("scan upload uploads when the server has no reuse pre-check, and --force skips it", async () => {
  const fake = await startFakeServer((state) => {
    state.uploads = true;
    state.github = false;
    state.login = null;
    state.reuseReply = { status: 404, body: "Not Found" };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ toplevel: repo }),
    execFile: createDefaultDeps().execFile,
  });
  assert.equal(await runCli(["scan"], deps), 0, cap.err());
  assert.equal(fake.state.reuses.length, 1);
  assert.equal(fake.state.uploaded.length, 1);

  assert.equal(await runCli(["scan", "--force"], deps), 0, cap.err());
  assert.equal(fake.state.reuses.length, 1);
  assert.equal(fake.state.uploaded.length, 2);
});

test("scan auto-buys from a stripe_spt 402 without --amount", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(state.origin, [
        { pack: "p5", amount: 1000 },
        { pack: "p15", amount: 2500 },
      ]),
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const statePath = join(home, "fake-link-state.json");
  writeFileSync(statePath, JSON.stringify({ creates: 0, includeRetrieves: 0 }));
  process.env.FAKE_LINK_MODE = "ok";
  process.env.FAKE_LINK_STATE = statePath;
  process.env.FAKE_SPT = "spt_scan_autobuy_token";
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
  });
  const code = await runCli(["scan"], deps);
  assert.equal(code, 0, cap.err());
  assert.match(cap.err(), /CLEANSLOP_ACTION_REQUIRED: approve/);
  assert.match(cap.err(), /https:\/\/app\.link\.com\/spend\/approve\?code=test/);
  assert.match(cap.err(), /Approve this CleanSlop credit pack|approve this CleanSlop credit pack/);
  assert.match(cap.out(), /Added p5 scan credits/);
  assert.match(cap.out(), /<!-- cleanslop:v1 scan=scan_1/);
  assert.equal(fake.state.purchases.length, 1);
  assert.equal(fake.state.created.length, 2);
  const posted = fake.state.purchases[0] as {
    body?: { pack?: string; sharedPaymentToken?: string };
  };
  assert.equal(posted.body?.pack, "p5");
  assert.equal(posted.body?.sharedPaymentToken, "spt_scan_autobuy_token");
  const state = readLinkState(statePath);
  assert.equal(state.creates, 1);
  assert.equal(state.lastAmount, "1000");
  assert.equal(state.lastNetworkId, "profile_from_402");
  assert.equal(state.lastCreateStatus, "pending_approval");
  assert.equal(state.lastTest, false);
  assert.doesNotMatch(cap.out() + cap.err(), /spt_[A-Za-z0-9]{6,}/);
  assertNoToken(cap.out() + cap.err());
});

test("an agent's scan (no TTY) hands a stripe_spt 402 to credits buy --no-wait", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(state.origin, [
        { pack: "p5", amount: 1000 },
        { pack: "p15", amount: 2500, best: true },
        { pack: "p40", amount: 6000 },
      ]),
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const statePath = join(home, "fake-link-state.json");
  writeFileSync(statePath, JSON.stringify({ creates: 0, includeRetrieves: 0 }));
  process.env.FAKE_LINK_MODE = "ok";
  process.env.FAKE_LINK_STATE = statePath;
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
    stdinIsTTY: false,
  });
  const code = await runCli(["scan"], deps);
  assert.equal(code, 11, cap.err());
  assert.match(cap.err(), /CLEANSLOP_ACTION_REQUIRED: top-up/);
  assert.match(
    cap.err(),
    /which CleanSlop credit pack to buy with Link: p5 \(20 credits, 10\.00 USD, 0\.50 USD per credit\), p15 \(60 credits, 25\.00 USD, 0\.42 USD per credit, best value\), or p40 \(160 credits, 60\.00 USD, 0\.38 USD per credit\)\./
  );
  assert.match(cap.err(), /run `cleanslop credits buy --link --pack <pack> --no-wait`/);
  const question = questionFrom(cap.err());
  assert.equal(question?.id, "link_credit_pack");
  assert.match(question?.question ?? "", /^This account is out of scans\. Which CleanSlop credit pack/);
  assert.deepEqual(
    question?.options.map((o) => [o.value, o.description ?? null]),
    [
      ["p5", "0.50 USD per credit"],
      ["p15", "0.42 USD per credit, best value"],
      ["p40", "0.38 USD per credit"],
      ["none", "Buy nothing"],
    ]
  );
  assert.match(cap.err(), /`cleanslop credits buy --link --resume`/);
  assert.equal(readLinkState(statePath).creates, 0);
  assert.equal(fake.state.purchases.length, 0);
  assert.equal(fake.state.created.length, 1);
  assertNoToken(cap.out() + cap.err());
});

test("an agent's scan --pack p15 (no TTY) names only that pack", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(state.origin, [
        { pack: "p5", amount: 1000 },
        { pack: "p15", amount: 2500, best: true },
      ]),
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
    stdinIsTTY: false,
  });
  assert.equal(await runCli(["scan", "--pack", "p15"], deps), 11, cap.err());
  assert.match(
    cap.err(),
    /whether to buy CleanSlop credit pack p15 \(60 credits, 25\.00 USD, 0\.42 USD per credit, best value\) with Link/
  );
  assert.match(cap.err(), /run `cleanslop credits buy --link --pack p15 --no-wait`/);
  assert.doesNotMatch(cap.err(), /p5 \(/);
  const question = questionFrom(cap.err());
  assert.deepEqual(question?.options, [
    { value: "p15", label: "Buy p15", run: "cleanslop credits buy --link --pack p15 --no-wait" },
    { value: "none", label: "Not now", description: "Buy nothing" },
  ]);
});

test("an agent's out-of-scans asks buy, promo, or not now while a promo is possible", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(
        state.origin,
        [
          { pack: "p5", amount: 1000 },
          { pack: "p15", amount: 2500, best: true },
          { pack: "p40", amount: 6000 },
        ],
        true
      ),
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const any = makeDeps({ origin: fake.origin, home, git: gitStub(), stdinIsTTY: false });
  assert.equal(await runCli(["scan"], any.deps), 11, any.cap.err());
  assert.match(any.cap.err(), /which CleanSlop credit pack to buy with Link/);
  assert.match(
    any.cap.err(),
    /If they have a CleanSlop promo code instead, run `cleanslop redeem <code>` with exactly the code they type, then rerun the scan\./
  );
  const question = questionFrom(any.cap.err());
  assert.equal(question?.id, "top_up_method");
  assert.deepEqual(question?.options[0], {
    value: "buy",
    label: "Buy with Link",
    description:
      "p5 (20 credits, 10.00 USD, 0.50 USD per credit); p15 (60 credits, 25.00 USD, 0.42 USD per credit, best value); p40 (160 credits, 60.00 USD, 0.38 USD per credit)",
    run: "cleanslop credits buy --link --no-promo --no-wait",
  });
  assert.deepEqual(
    question?.options.slice(1).map((o) => o.value),
    ["promo", "none"]
  );

  const named = makeDeps({ origin: fake.origin, home, git: gitStub(), stdinIsTTY: false });
  assert.equal(await runCli(["scan", "--pack", "p15"], named.deps), 11, named.cap.err());
  assert.deepEqual(questionFrom(named.cap.err())?.options[0], {
    value: "p15",
    label: "Buy p15",
    description: "p15 (60 credits, 25.00 USD, 0.42 USD per credit, best value)",
    run: "cleanslop credits buy --link --pack p15 --no-wait",
  });
  assert.equal(fake.state.purchases.length, 0);
});

test("scan --pack p15 picks that stripe_spt offer; --amount stays a hidden override", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(state.origin, [
        { pack: "p5", amount: 1000 },
        { pack: "p15", amount: 2500 },
      ]),
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const statePath = join(home, "fake-link-state.json");
  writeFileSync(statePath, JSON.stringify({ creates: 0, includeRetrieves: 0 }));
  process.env.FAKE_LINK_MODE = "ok";
  process.env.FAKE_LINK_STATE = statePath;
  process.env.FAKE_SPT = "spt_pack_hint_token";
  const hinted = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
  });
  assert.equal(await runCli(["scan", "--pack", "p15"], hinted.deps), 0, hinted.cap.err());
  assert.equal(readLinkState(statePath).lastAmount, "2500");
  assert.equal(
    (fake.state.purchases[0] as { body?: { pack?: string } }).body?.pack,
    "p15"
  );

  fake.state.purchases = [];
  fake.state.created = [];
  const overrideHome = tempHome();
  await connected(fake.origin, overrideHome);
  const overrideState = join(overrideHome, "fake-link-state.json");
  writeFileSync(overrideState, JSON.stringify({ creates: 0, includeRetrieves: 0 }));
  process.env.FAKE_LINK_STATE = overrideState;
  process.env.FAKE_SPT = "spt_amount_override_token";
  const override = makeDeps({
    origin: fake.origin,
    home: overrideHome,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
  });
  assert.equal(
    await runCli(["scan", "--amount", "999"], override.deps),
    0,
    override.cap.err()
  );
  assert.equal(readLinkState(overrideState).lastAmount, "999");
});

test("scan upload auto-buys from a stripe_spt 402", async () => {
  const fake = await startFakeServer((state) => {
    state.uploads = true;
    state.github = false;
    state.login = null;
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(state.origin),
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  const statePath = join(home, "fake-link-state.json");
  writeFileSync(statePath, JSON.stringify({ creates: 0, includeRetrieves: 0 }));
  process.env.FAKE_LINK_MODE = "ok";
  process.env.FAKE_LINK_STATE = statePath;
  process.env.FAKE_SPT = "spt_upload_autobuy_token";
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ toplevel: repo, dirty: true }),
    execFile: createDefaultDeps().execFile,
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
  });
  const code = await runCli(["scan"], deps);
  assert.equal(code, 0, cap.err());
  assert.equal(fake.state.uploaded.length, 1);
  assert.equal(fake.state.purchases.length, 1);
  assert.equal(fake.state.created.length, 2);
  assert.match(cap.out(), /<!-- cleanslop:v1 scan=scan_1/);
  assert.doesNotMatch(cap.out() + cap.err(), /spt_[A-Za-z0-9]{6,}/);
  assertNoToken(cap.out() + cap.err());
});

test("requires_action that cannot auto-resume clears pending so the next scan creates a new spend request", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(state.origin),
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const statePath = join(home, "fake-link-state.json");
  writeFileSync(statePath, JSON.stringify({ creates: 0, includeRetrieves: 0 }));
  process.env.FAKE_LINK_MODE = "ok";
  process.env.FAKE_LINK_STATE = statePath;
  process.env.FAKE_SPEND_STATUS = "requires_action";
  process.env.FAKE_SPEND_RESOLUTION = "create_new_spend_request";
  process.env.FAKE_SPT = "spt_retry_after_action";
  const first = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
  });
  assert.equal(await runCli(["scan"], first.deps), 10, first.cap.err());
  assert.match(first.cap.err(), /Start a new spend request|extra approval|Complete/);
  assert.equal(first.deps.fs.exists(pendingSpendPath(first.deps)), false);
  assert.equal(readLinkState(statePath).creates, 1);
  assert.equal(fake.state.purchases.length, 0);

  delete process.env.FAKE_SPEND_STATUS;
  delete process.env.FAKE_SPEND_RESOLUTION;
  const second = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
  });
  assert.equal(await runCli(["scan"], second.deps), 0, second.cap.err());
  assert.equal(readLinkState(statePath).creates, 2);
  assert.equal(fake.state.purchases.length, 1);
  assert.match(second.cap.out(), /<!-- cleanslop:v1 scan=scan_1/);
  assert.doesNotMatch(second.cap.out() + second.cap.err(), /spt_[A-Za-z0-9]{6,}/);
  assertNoToken(second.cap.out() + second.cap.err());
});

test("scan auto-buy ignores a pending spend from another origin", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(state.origin),
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const statePath = join(home, "fake-link-state.json");
  writeFileSync(statePath, JSON.stringify({ creates: 0, includeRetrieves: 0 }));
  process.env.FAKE_LINK_MODE = "ok";
  process.env.FAKE_LINK_STATE = statePath;
  process.env.FAKE_SPT = "spt_scan_origin_guard";
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
  });
  await writePendingSpend(deps, {
    version: 1,
    origin: "https://staging.example",
    spendRequestId: "sr_stale_other",
    pack: "p5",
    amount: 1000,
    currency: "usd",
    networkId: "profile_from_402",
    purchaseUrl: "https://staging.example/api/agent/v1/credits/purchases",
    createdAt: 1,
  });
  assert.equal(await runCli(["scan"], deps), 0, cap.err());
  assert.equal(readLinkState(statePath).creates, 1);
  assert.equal(
    (fake.state.purchases[0] as { body?: { spendRequestId?: string } }).body
      ?.spendRequestId,
    "sr_test_1"
  );
  assertNoToken(cap.out() + cap.err());
});

test("declined stripe_spt charge does not retry the scan", async () => {
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: sptOutOfScansBody(state.origin),
    };
    state.purchaseError = {
      status: 402,
      body: { error: "payment_failed", message: "declined", reason: "card_declined" },
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const statePath = join(home, "fake-link-state.json");
  writeFileSync(statePath, JSON.stringify({ creates: 0, includeRetrieves: 0 }));
  process.env.FAKE_LINK_MODE = "ok";
  process.env.FAKE_LINK_STATE = statePath;
  process.env.FAKE_SPT = "spt_declined_token";
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    git: gitStub(),
    envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
  });
  const code = await runCli(["scan"], deps);
  assert.equal(code, 11, cap.err());
  assert.match(cap.err(), /declined|CLEANSLOP_ACTION_REQUIRED: top-up/);
  assert.equal(fake.state.purchases.length, 1);
  assert.equal(fake.state.created.length, 1);
  assert.equal(deps.fs.exists(pendingSpendPath(deps)), false);
  assert.doesNotMatch(cap.out(), /cleanslop:v1/);
  assert.doesNotMatch(cap.out() + cap.err(), /spt_[A-Za-z0-9]{6,}/);
  assertNoToken(cap.out() + cap.err());
});


test("a Link-only agent's out-of-scans also offers a monthly plan on the web", async () => {
  const three: Array<{ pack: "p5" | "p15" | "p40"; amount: number; best?: true }> = [
    { pack: "p5", amount: 1000 },
    { pack: "p15", amount: 2500, best: true },
    { pack: "p40", amount: 6000 },
  ];
  const fake = await startFakeServer((state) => {
    state.scanError = { status: 402, body: sptOutOfScansBody(state.origin, three, false, true) };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const run = async (argv: string[]) => {
    const { deps, cap } = makeDeps({
      origin: fake.origin,
      home,
      git: gitStub(),
      envExtra: { CLEANSLOP_LINK_CLI: FAKE_LINK_CLI },
      stdinIsTTY: false,
    });
    assert.equal(await runCli(argv, deps), 11, cap.err());
    return cap.err();
  };
  const hint = /To buy credits or a plan on the website instead, run `cleanslop billing` and relay what it prints\./;

  // Link already lets CleanSlop request payments: keep the pack question
  // (three packs plus "Not now" leave no room); the prompt still names the plan.
  const packs = await run(["scan"]);
  assert.match(packs, hint);
  const packQ = questionFrom(packs);
  assert.equal(packQ?.id, "link_credit_pack");
  assert.deepEqual(packQ?.options.map((o) => o.value), ["p5", "p15", "p40", "none"]);

  // No Link payment permission yet: ask buy, monthly plan, or not now first.
  process.env.FAKE_LINK_MODE = "unauth";
  const method = await run(["scan"]);
  assert.match(method, hint);
  const methodQ = questionFrom(method);
  assert.equal(methodQ?.id, "top_up_method");
  assert.deepEqual(methodQ?.options.map((o) => o.value), ["buy", "web_billing", "none"]);
  assert.equal(methodQ?.options[0]?.run, "cleanslop credits buy --link --no-promo --no-wait");
  assert.deepEqual(methodQ?.options[1], MONTHLY_PLAN);
  delete process.env.FAKE_LINK_MODE;

  const named = await run(["scan", "--pack", "p15"]);
  assert.match(named, hint);
  assert.deepEqual(questionFrom(named)?.options.map((o) => o.value), ["p15", "web_billing", "none"]);
  assert.deepEqual(questionFrom(named)?.options[1], MONTHLY_PLAN);

  fake.state.scanError = { status: 402, body: sptOutOfScansBody(fake.origin, three, true, true) };
  const promo = await run(["scan"]);
  assert.match(promo, hint);
  assert.deepEqual(
    questionFrom(promo)?.options.map((o) => o.value),
    ["buy", "promo", "web_billing", "none"]
  );
});

test("out-of-scans without Link packs asks monthly plan or not now for a Link-only account", async () => {
  const humanPrompt = "This account is out of scans. To buy credits or a monthly plan, run `cleanslop billing`.";
  const fake = await startFakeServer((state) => {
    state.scanError = {
      status: 402,
      body: {
        error: "out_of_scans",
        message: "No scans remaining.",
        action: { kind: "ask_human", humanPrompt },
        payment: { methods: [], webBilling: WEB_BILLING(state.origin) },
      },
    };
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const plain = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], plain.deps), 11);
  assert.match(plain.cap.err(), /run `cleanslop billing`/);
  const question = questionFrom(plain.cap.err());
  assert.equal(question?.id, "top_up_method");
  assert.deepEqual(question?.options, [
    MONTHLY_PLAN,
    { value: "none", label: "Not now", description: "Buy nothing" },
  ]);

  fake.state.scanError = {
    status: 402,
    body: {
      error: "out_of_scans",
      message: "No scans remaining.",
      action: { kind: "ask_human", humanPrompt },
      payment: {
        methods: [],
        promo: { command: "cleanslop redeem <code>", mcpTool: "promo_redeem" },
        webBilling: WEB_BILLING(fake.origin),
      },
    },
  };
  const promo = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], promo.deps), 11);
  assert.deepEqual(
    questionFrom(promo.cap.err())?.options.map((o) => o.value),
    ["promo", "web_billing", "none"]
  );
});

test("scan without GitHub and without uploads exits 12", async () => {
  const fake = await startFakeServer((state) => {
    state.github = false;
    state.login = null;
    state.uploads = false;
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const { deps, cap } = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], deps), 12, cap.err());
  assert.match(cap.err(), /no GitHub account connected/);
  assert.match(cap.err(), /local file uploads are not available/);
  assert.match(cap.err(), /uses a separate CleanSlop account/);
  assert.doesNotMatch(cap.err(), /scan --upload/);
  assert.equal(fake.state.created.length, 0);
});

test("a Link sign-in with GitHub still scans a pushed repo when uploads are on", async () => {
  const fake = await startFakeServer((state) => {
    state.uploads = true;
    state.github = true;
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const before = fake.state.created.length;
  const run = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], run.deps), 0, run.cap.err());
  assert.equal(fake.state.created.length, before + 1);
  assert.equal(fake.state.uploaded.length, 0);
  assert.doesNotMatch(run.cap.err(), /Uploading:/);
});

test("scan --upload on a GitHub account with uploads on sends the local files", async () => {
  const fake = await startFakeServer((state) => {
    state.uploads = true;
    state.github = true;
  });
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  const repo = join(home, "repo");
  seedPackTree(repo);
  const { deps, cap } = makeDeps({
    origin: fake.origin,
    home,
    cwd: repo,
    git: gitStub({ toplevel: repo }),
    execFile: createDefaultDeps().execFile,
  });
  assert.equal(await runCli(["scan", "--upload"], deps), 0, cap.err());
  assert.equal(fake.state.uploaded.length, 1);
});

test("a Link sign-in with uploads off still scans a pushed GitHub repo (a GitHub account that added Link)", async () => {
  const fake = await startFakeServer();
  cleanups.push(fake.close);
  const home = tempHome();
  await connected(fake.origin, home);
  // `link-identity` bridged Link to a GitHub account: a Link login gets a Link
  // grant on that account, which still owns its GitHub repos.
  fake.state.uploads = false;
  fake.state.signInWith = "link";
  const before = fake.state.created.length;
  const run = makeDeps({ origin: fake.origin, home, git: gitStub() });
  assert.equal(await runCli(["scan"], run.deps), 0);
  assert.equal(fake.state.created.length, before + 1);
  assert.doesNotMatch(run.cap.err(), /Uploads are turned off/);
});
