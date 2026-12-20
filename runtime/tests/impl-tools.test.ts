import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createImplWriteTools,
  normalizeWorkspaceModes,
} from "../impl-tools.ts";
import { limitTools } from "../worker-helpers.ts";
import {
  createConfinedRepoTools,
  resolveConfinedRepos,
} from "../repo-tools.ts";
import { DEFAULT_AI_EXCLUSIONS } from "../../shared/schemas/ai-exclusions.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const REPO_A = "33333333-3333-4333-8333-333333333333";
const REPO_B = "44444444-4444-4444-8444-444444444444";

async function setupWorkspace(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "forgia-impl-tools-"));
  const outside = await mkdtemp(join(tmpdir(), "forgia-impl-outside-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  const dirA = join(root, ORG_ID, PROJECT_ID, REPO_A);
  const dirB = join(root, ORG_ID, PROJECT_ID, REPO_B);
  await mkdir(join(dirA, ".git"), { recursive: true });
  await mkdir(dirB, { recursive: true });
  await writeFile(join(dirA, "hello.txt"), "hello world\n", "utf8");
  await symlink(outside, join(dirA, "escape-link"));
  return { root, outside, dirA, dirB };
}

test("one execution budget across tools rejects cancelled and excess calls before side effects", async (t) => {
  const { root, dirA } = await setupWorkspace(t);
  const repos = await resolveConfinedRepos(root, [
    {
      id: REPO_A,
      name: "backend",
      commit: "a".repeat(40),
      path: `${ORG_ID}/${PROJECT_ID}/${REPO_A}`,
      rules: [...DEFAULT_AI_EXCLUSIONS],
    },
  ]);
  const all = [
    ...createConfinedRepoTools(repos, new Set()),
    ...createImplWriteTools(repos, { allowWrite: true, allowBash: true }),
  ];
  let aborts = 0;
  const budget = limitTools(all, 1, async () => {
    aborts++;
  });
  const invoke = (
    name: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ) =>
    budget.tools
      .find((tool) => tool.name === name)!
      .execute(name, params, signal, undefined, {} as never);
  const write = { path: "hello.txt", content: "changed" };
  const bash = { command: "printf changed > hello.txt" };
  for (const [name, params] of [
    ["write", write],
    ["bash", bash],
  ] as const)
    await assert.rejects(invoke(name, params, AbortSignal.abort()), {
      name: "AbortError",
    });
  const first = invoke("ls", { path: "." });
  await Promise.all([
    assert.rejects(invoke("write", write), /tool-limit/),
    assert.rejects(invoke("bash", bash), /tool-limit/),
    first,
  ]);
  assert.equal(aborts, 1);
  assert.throws(() => budget.check(), /tool-limit/);
  assert.equal(
    await readFile(join(dirA, "hello.txt"), "utf8"),
    "hello world\n",
  );
  const unlimited = limitTools(all, 0, async () => {
    aborts++;
  });
  const tool = unlimited.tools.find((entry) => entry.name === "write")!;
  await tool.execute("a", write, undefined, undefined, {} as never);
  await tool.execute("b", write, undefined, undefined, {} as never);
  unlimited.check();
  assert.equal(aborts, 1);
  assert.equal(await readFile(join(dirA, "hello.txt"), "utf8"), "changed");
});

test("impl write/edit tools enforce workspace confinement, .git protection, symlinks, and AI exclusions", async (t) => {
  const { root, dirA } = await setupWorkspace(t);
  const repos = await resolveConfinedRepos(root, [
    {
      id: REPO_A,
      name: "backend",
      commit: "a".repeat(40),
      path: `${ORG_ID}/${PROJECT_ID}/${REPO_A}`,
      rules: [...DEFAULT_AI_EXCLUSIONS],
    },
  ]);
  const tools = createImplWriteTools(repos, {
    allowWrite: true,
    allowBash: false,
  });
  const writeTool = tools.find((tool) => tool.name === "write")!;
  const editTool = tools.find((tool) => tool.name === "edit")!;
  const dummySignal = AbortSignal.timeout(5000);
  const dummyCtx = {} as never;

  await writeTool.execute(
    "1",
    { path: "src/ok.ts", content: "export const ok = 1;\n" },
    dummySignal,
    undefined,
    dummyCtx,
  );
  assert.equal(
    await readFile(join(dirA, "src/ok.ts"), "utf8"),
    "export const ok = 1;\n",
  );

  await editTool.execute(
    "2",
    { path: "src/ok.ts", oldText: "ok = 1", newText: "ok = 2" },
    dummySignal,
    undefined,
    dummyCtx,
  );
  assert.equal(
    await readFile(join(dirA, "src/ok.ts"), "utf8"),
    "export const ok = 2;\n",
  );

  await assert.rejects(
    writeTool.execute(
      "3",
      { path: "../escape.txt", content: "nope" },
      dummySignal,
      undefined,
      dummyCtx,
    ),
    /path-not-allowed/,
  );
  await assert.rejects(
    writeTool.execute(
      "4",
      { path: ".git/config", content: "nope" },
      dummySignal,
      undefined,
      dummyCtx,
    ),
    /path-not-allowed/,
  );
  await assert.rejects(
    writeTool.execute(
      "5",
      { path: "escape-link/pwn.txt", content: "nope" },
      dummySignal,
      undefined,
      dummyCtx,
    ),
    /path-not-allowed/,
  );
  await assert.rejects(
    writeTool.execute(
      "6",
      { path: ".env.local", content: "SECRET=1" },
      dummySignal,
      undefined,
      dummyCtx,
    ),
    /path-not-allowed/,
  );
  // Regression (Sol #3): written files and directories must be group-writable for gid 1000 cleanup.
  const dirMode = (await stat(join(dirA, "src"))).mode & 0o777;
  const fileMode = (await stat(join(dirA, "src/ok.ts"))).mode & 0o777;
  assert.ok(
    (dirMode & 0o020) !== 0,
    `expected group-write on dir: ${dirMode.toString(8)}`,
  );
  assert.ok(
    (fileMode & 0o020) !== 0,
    `expected group-write on file: ${fileMode.toString(8)}`,
  );
});

test("regression (Sol #1 & #3): bash abort kills grandchild process tree and normalizes restrictive modes", async (t) => {
  const { root, dirA } = await setupWorkspace(t);
  const repos = await resolveConfinedRepos(root, [
    {
      id: REPO_A,
      name: "backend",
      commit: "a".repeat(40),
      path: `${ORG_ID}/${PROJECT_ID}/${REPO_A}`,
      rules: [...DEFAULT_AI_EXCLUSIONS],
    },
  ]);
  const tools = createImplWriteTools(repos, {
    allowWrite: true,
    allowBash: true,
    bashTimeoutMs: 10_000,
  });
  const bashTool = tools.find((tool) => tool.name === "bash")!;
  const dummyCtx = {} as never;

  // Regression (Sol #3): even an explicit chmod 0700 / 0600 inside bash is normalized afterwards.
  await bashTool.execute(
    "norm-1",
    {
      command:
        "mkdir -m 0700 locked-dir && printf 'x' > locked-dir/file.txt && chmod 0600 locked-dir/file.txt",
    },
    AbortSignal.timeout(5000),
    undefined,
    dummyCtx,
  );
  await normalizeWorkspaceModes(dirA);
  const lockedDirMode = (await stat(join(dirA, "locked-dir"))).mode & 0o777;
  const lockedFileMode =
    (await stat(join(dirA, "locked-dir/file.txt"))).mode & 0o777;
  assert.ok(
    (lockedDirMode & 0o070) === 0o070,
    `dir mode: ${lockedDirMode.toString(8)}`,
  );
  assert.ok(
    (lockedFileMode & 0o060) === 0o060,
    `file mode: ${lockedFileMode.toString(8)}`,
  );

  // Regression (Sol #1): aborting bash must terminate spawned grandchild processes.
  const pidFile = join(dirA, "grandchild.pid");
  const ac = new AbortController();
  const running = bashTool.execute(
    "kill-1",
    { command: `sleep 60 & echo $! > ${pidFile}; wait` },
    ac.signal,
    undefined,
    dummyCtx,
  );
  let grandchildPid = 0;
  for (let i = 0; i < 40; i++) {
    const raw = await readFile(pidFile, "utf8").catch(() => "");
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      grandchildPid = parsed;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(grandchildPid > 0, "grandchild sleep process must have started");
  ac.abort();
  await running;
  let alive = true;
  for (let i = 0; i < 20; i++) {
    const procStat = await readFile(
      `/proc/${grandchildPid}/stat`,
      "utf8",
    ).catch(() => "");
    const procState = procStat
      ? procStat
          .slice(procStat.lastIndexOf(")") + 2)
          .trim()
          .split(/\s+/)[0]
      : "";
    if (!procStat || procState === "Z") {
      alive = false;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (alive) {
    try {
      process.kill(grandchildPid, "SIGKILL");
    } catch {
      /* ignore */
    }
  }
  assert.equal(alive, false, "grandchild process must not survive bash abort");
});

test("impl bash tool sanitizes env and requires explicit repository in multi-repo mode", async (t) => {
  const { root } = await setupWorkspace(t);
  process.env.FORGIA_PI_TOKEN = "super-secret-runtime-token-value-123456";
  process.env.FORGIA_SESSION_ENCRYPTION_KEY = "super-secret-session-key-123456";
  process.env.DATABASE_URL = "postgres://user:super-secret-db@db/forgia";
  process.env.BETTER_AUTH_SECRET = "super-secret-auth-value-123456";
  t.after(() => {
    delete process.env.FORGIA_PI_TOKEN;
    delete process.env.FORGIA_SESSION_ENCRYPTION_KEY;
    delete process.env.DATABASE_URL;
    delete process.env.BETTER_AUTH_SECRET;
  });
  const repos = await resolveConfinedRepos(root, [
    {
      id: REPO_A,
      name: "backend",
      commit: "a".repeat(40),
      path: `${ORG_ID}/${PROJECT_ID}/${REPO_A}`,
      rules: [...DEFAULT_AI_EXCLUSIONS],
    },
    {
      id: REPO_B,
      name: "frontend",
      commit: "b".repeat(40),
      path: `${ORG_ID}/${PROJECT_ID}/${REPO_B}`,
      rules: [...DEFAULT_AI_EXCLUSIONS],
    },
  ]);
  const readOnlyTools = createImplWriteTools(repos, {
    allowWrite: false,
    allowBash: false,
  });
  assert.deepEqual(
    readOnlyTools.map((tool) => tool.name),
    [],
    "reviewer/planner/supervisor must not receive write, edit, or bash tools (Luna)",
  );

  const tools = createImplWriteTools(repos, {
    allowWrite: false,
    allowBash: true,
  });
  const bashTool = tools.find((tool) => tool.name === "bash")!;
  const dummySignal = AbortSignal.timeout(5000);
  const dummyCtx = {} as never;

  await assert.rejects(
    bashTool.execute("1", { command: "pwd" }, dummySignal, undefined, dummyCtx),
    /repository-required/,
  );

  const res = await bashTool.execute(
    "2",
    {
      repository: "backend",
      command:
        'printf "TOKEN=%s;SKEY=%s;DB=%s;AUTH=%s" "${FORGIA_PI_TOKEN:-empty}" "${FORGIA_SESSION_ENCRYPTION_KEY:-empty}" "${DATABASE_URL:-empty}" "${BETTER_AUTH_SECRET:-empty}"',
    },
    dummySignal,
    undefined,
    dummyCtx,
  );
  const text = (res.content[0] as { text: string }).text;
  assert.match(text, /\[exit 0\]/);
  assert.match(text, /TOKEN=empty;SKEY=empty;DB=empty;AUTH=empty/);
  assert.doesNotMatch(text, /super-secret-/);
});
