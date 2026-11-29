import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import gate from "./claude-issue-smoke-gate.mjs";

const workflow = await readFile(path.join(process.cwd(), ".github/workflows/claude-issue-smoke.yml"), "utf8");
const ci = await readFile(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
const owner = "satoruterashima";
const repo = "SDH-Claude-Smoke";
const userId = 229013877;
const issueNumber = 123;
const mainSha = "b94f9e889da2136237183d89a2c58fce33b3b8f8";
const body = "## 目的\nSmoke test\n## 対象\nOne file\n## 受入条件\nReview\n## 禁止操作・安全条件\nNo deploy";
const digest = createHash("sha256").update(body, "utf8").digest("hex");
const trigger = "/claude-run-v2-006-approved";

async function runGate(change = {}) {
  const issue = {
    state: "open", user: { login: owner, id: userId },
    labels: [{ name: "ai:ready" }], body, ...change.issue,
  };
  const comment = {
    id: 7, body: trigger, user: { login: owner, id: userId }, ...change.comment,
  };
  const payload = {
    action: "created", repository: { full_name: `${owner}/${repo}` },
    issue: { number: issueNumber }, sender: { login: owner, id: userId },
    comment, ...change.payload,
  };
  const context = {
    repo: { owner, repo }, eventName: "issue_comment", actor: owner, sha: mainSha,
    payload, ...change.context,
  };
  const env = {
    ACTOR_ID: String(userId), TRIGGERING_ACTOR: owner, RUN_ATTEMPT: "1",
    APPROVED_ISSUE_NUMBER: String(issueNumber), APPROVED_BODY_SHA256: digest,
    APPROVED_MAIN_SHA: mainSha, AUTH_APPROVED: "true", COST_APPROVED: "true",
    ENABLED: "true",
    ...change.env,
  };
  const listComments = () => {};
  const listBranches = () => {};
  const listPulls = () => {};
  const github = {
    rest: {
      issues: { get: async () => ({ data: issue }), listComments },
      repos: {
        getBranch: async () => ({ data: { commit: { sha: change.actualMainSha ?? mainSha } } }),
        listBranches,
      },
      pulls: { list: listPulls },
    },
    paginate: async (method) => {
      if (method === listComments) return change.comments ?? [comment];
      if (method === listBranches) return change.branches ?? [];
      if (method === listPulls) return change.pulls ?? [];
      throw new Error("Unexpected API call");
    },
  };
  const failures = [];
  const outputs = {};
  const core = {
    setFailed: (reason) => failures.push(reason),
    setOutput: (key, value) => { outputs[key] = value; },
    info: () => {},
  };
  const result = await gate({ github, context, core, env });
  return { result, failures, outputs };
}

test("all jobs require explicit enablement and whole-run concurrency", () => {
  assert.equal((workflow.match(/\n\s+vars\.SDH_V2_006_ENABLED == 'true' &&/gu) ?? []).length, 3);
  assert.equal((workflow.match(/ENABLED: \$\{\{ vars\.SDH_V2_006_ENABLED \}\}/gu) ?? []).length, 3);
  assert.match(workflow, /needs\.preflight\.result == 'success'/u);
  assert.match(workflow, /^concurrency:\s*$/mu);
  assert.match(workflow, /queue: max/u);
  assert.match(workflow, /claude-smoke-ignored-\{0\}/u);
  assert.match(workflow, /claude:[\s\S]*?Revalidate request immediately before Claude[\s\S]*?Run official Claude Code Action/u);
  assert.equal((workflow.match(/claude-issue-smoke-gate\.mjs/gu) ?? []).length, 3);
  assert.doesNotMatch(workflow, /anthropic_api_key:|show_full_output: 'true'|display_report: 'true'/u);
  assert.doesNotMatch(workflow, /pull_request_target:|workflow_run:|workflow_dispatch:/u);
  assert.match(workflow, /github\.repository == 'satoruterashima\/SDH-Claude-Smoke'/u);
});

test("only the Claude job uses the protected Environment and OAuth Secret", () => {
  const preflight = workflow.split(/^  preflight:\s*$/mu)[1]?.split(/^  claude:\s*$/mu)[0];
  const claude = workflow.split(/^  claude:\s*$/mu)[1]?.split(/^  publish:\s*$/mu)[0];
  const publish = workflow.split(/^  publish:\s*$/mu)[1];
  assert.ok(preflight && claude && publish);
  assert.doesNotMatch(preflight, /^    environment:|secrets\./mu);
  assert.match(claude, /^    environment: claude-smoke\s*$/mu);
  assert.equal((workflow.match(/^    environment:/gmu) ?? []).length, 1);
  assert.equal((workflow.match(/secrets\.CLAUDE_CODE_OAUTH_TOKEN/gu) ?? []).length, 1);
  assert.match(claude, /environment: claude-smoke[\s\S]*?Revalidate request immediately before Claude[\s\S]*?Run official Claude Code Action[\s\S]*?claude_code_oauth_token: \$\{\{ secrets\.CLAUDE_CODE_OAUTH_TOKEN \}\}/u);
  assert.doesNotMatch(claude, /anthropic_api_key:|ANTHROPIC_API_KEY/u);
  assert.doesNotMatch(publish, /secrets\.|environment:|id-token: write/u);
  assert.match(publish, /contents: write/u);
  assert.match(publish, /issues: read[\s\S]*pull-requests: read/u);
  assert.match(publish, /Revalidate request immediately before publishing[\s\S]*?claude-issue-smoke-gate\.mjs[\s\S]*?Create and verify only the validated result ref/u);
  assert.match(publish, /persist-credentials: false/u);
  assert.match(publish, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/u);
  assert.match(claude, /claude-issue-smoke-result\.mjs collect/u);
  assert.match(publish, /claude-issue-smoke-result\.mjs publish/u);
});

test("actual gate accepts only the approved snapshot", async () => {
  const result = await runGate();
  assert.equal(result.result, true);
  assert.deepEqual(result.failures, []);
  assert.equal(result.outputs.approved_body, body);
});

for (const [name, change] of [
  ["missing enablement", { env: { ENABLED: "" } }],
  ["disabled", { env: { ENABLED: "false" } }],
  ["enabled without other approval", { env: { AUTH_APPROVED: "" } }],
  ["missing approval", { env: { APPROVED_BODY_SHA256: "" } }],
  ["missing auth approval", { env: { AUTH_APPROVED: "" } }],
  ["missing cost approval", { env: { COST_APPROVED: "" } }],
  ["wrong actor", { context: { actor: "other" } }],
  ["wrong actor ID", { env: { ACTOR_ID: "1" } }],
  ["wrong triggering actor", { env: { TRIGGERING_ACTOR: "other" } }],
  ["second attempt", { env: { RUN_ATTEMPT: "2" } }],
  ["wrong repository", { payload: { repository: { full_name: "another-owner/another-repo" } } }],
  ["wrong Issue", { payload: { issue: { number: 124 } } }],
  ["PR comment", { payload: { issue: { number: issueNumber, pull_request: {} } } }],
  ["bot comment", { comment: { user: { login: "bot[bot]", id: 1 } } }],
  ["wrong trigger", { comment: { body: `${trigger} ` } }],
  ["Issue edited after approval", { issue: { body: `${body}\nnew text` } }],
  ["main changed", { actualMainSha: "a".repeat(40) }],
  ["workflow SHA differs from approved main", { context: { sha: "a".repeat(40) } }],
  ["duplicate request", { comments: [
    { id: 7, body: trigger, user: { id: userId } },
    { id: 8, body: trigger, user: { id: userId } },
  ] }],
  ["Claude branch exists", { branches: [{ name: `claude/issue-${issueNumber}-old` }] }],
  ["Claude PR exists", { pulls: [{ head: { ref: `claude/issue-${issueNumber}-old` } }] }],
  ["not ready", { issue: { labels: [] } }],
]) {
  test(`actual gate rejects ${name}`, async () => {
    const result = await runGate(change);
    assert.equal(result.result, false);
    assert.equal(result.failures.length, 1);
    assert.deepEqual(result.outputs, {});
  });
}

const ciLines = ci.split(/\r?\n/u);
const ciStart = ciLines.indexOf("          script: |") + 1;
assert.ok(ciStart > 0);
let ciEnd = ciStart;
while (ciEnd < ciLines.length && (!ciLines[ciEnd].trim() || ciLines[ciEnd].startsWith("            "))) ciEnd++;
const ciSource = ciLines.slice(ciStart, ciEnd).map(line => line.slice(12)).join("\n");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const ciGate = new AsyncFunction("github", "context", "core", "Buffer", ciSource);

async function runCi(change = {}) {
  const headSha = "b".repeat(40);
  const baseSha = "c".repeat(40);
  const eventPr = {
    number: 4, state: "open", base: { ref: "main", sha: baseSha },
    head: { sha: headSha, repo: { full_name: `${owner}/${repo}`, fork: false } },
    ...change.eventPr,
  };
  const context = {
    repo: { owner, repo }, sha: "d".repeat(40),
    payload: { pull_request: eventPr },
  };
  const file = { filename: "docs/SDH-V2-006-claude-smoke.md", status: "added" };
  const github = {
    rest: {
      pulls: {
        get: async () => ({ data: change.currentPr ?? eventPr }),
        listFiles: () => {},
      },
      repos: {
        getContent: async () => ({ data: {
          type: "file", encoding: "base64", size: 52,
          content: Buffer.from("# Claude Smoke Test\nIssue #123\nSmoke test completed.").toString("base64"),
        } }),
        getCommit: async () => ({ data: {
          parents: (change.parents ?? [baseSha, headSha]).map(sha => ({ sha })),
        } }),
      },
    },
    paginate: async () => change.files ?? [file],
  };
  const failures = [];
  const core = { setFailed: reason => failures.push(reason), info: () => {} };
  await ciGate(github, context, core, Buffer);
  return failures;
}

test("CI accepts one approved Markdown addition at the PR head", async () => {
  assert.deepEqual(await runCi(), []);
});
for (const [name, change] of [
  ["workflow change", { files: [{ filename: ".github/workflows/ci.yml", status: "modified" }] }],
  ["extra file", { files: [
    { filename: "docs/SDH-V2-006-claude-smoke.md", status: "added" },
    { filename: "secret.txt", status: "added" },
  ] }],
  ["fork", { eventPr: { head: { sha: "b".repeat(40), repo: { full_name: "other/repo", fork: true } } } }],
  ["wrong merge parents", { parents: ["a".repeat(40), "c".repeat(40)] }],
]) {
  test(`CI rejects ${name}`, async () => {
    assert.equal((await runCi(change)).length, 1);
  });
}
