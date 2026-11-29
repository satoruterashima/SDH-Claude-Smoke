import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { collect, publish, validateContent } from "./claude-issue-smoke-result.mjs";

const file = "docs/SDH-V2-006-claude-smoke.md";
const content = "# Claude Smoke Test\nIssue #4\nThe approved one-file smoke test completed.\n";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "sdh-smoke-result-"));
  assert.ok(resolve(root).startsWith(resolve(tmpdir())));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const remote = join(root, "remote.git");
  mkdirSync(repo);
  git(root, "init", "--bare", remote);
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "README.md"), "smoke fixture\n");
  writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
  git(repo, "add", "README.md", ".gitignore");
  git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "initial");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "origin", "main");
  const main = git(repo, "rev-parse", "HEAD");
  const env = { APPROVED_ISSUE_NUMBER: "4", APPROVED_MAIN_SHA: main, GITHUB_SHA: main,
    GITHUB_REPOSITORY: "satoruterashima/SDH-Claude-Smoke", GITHUB_RUN_ATTEMPT: "1",
    GITHUB_OUTPUT: join(root, "output.txt"), CONTENT_BASE64: Buffer.from(content).toString("base64"),
    CONTENT_SHA256: sha(Buffer.from(content)), GITHUB_TOKEN: "fixture-token" };
  return { root, repo, remote, main, env };
}

test("valid content and actual one-file result collection", t => {
  const f = fixture(t);
  mkdirSync(join(f.repo, "docs"));
  writeFileSync(join(f.repo, file), content);
  assert.equal(collect({ cwd: f.repo, env: f.env }), f.env.CONTENT_SHA256);
  assert.match(readFileSync(f.env.GITHUB_OUTPUT, "utf8"), /^content_base64=[A-Za-z0-9+/=]+\ncontent_sha256=[a-f0-9]{64}\n$/u);
});

test("Action success without file fails result gate", t => {
  const f = fixture(t);
  assert.throws(() => collect({ cwd: f.repo, env: f.env }), /UNAPPROVED_WORKTREE_CHANGE/u);
  assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
});

for (const [name, value, reason] of [
  ["empty file", "", /INVALID_FILE_SIZE/u],
  ["wrong Issue", content.replace("Issue #4", "Issue #5"), /ISSUE_MISMATCH/u],
  ["multiple Issues", `${content}Issue #5\n`, /ISSUE_MISMATCH/u],
  ["secret", `${content}CLAUDE_CODE_OAUTH_TOKEN=hidden-value\n`, /SECRET_PATTERN/u],
]) {
  test(`collect rejects ${name}`, t => {
    const f = fixture(t);
    mkdirSync(join(f.repo, "docs"));
    writeFileSync(join(f.repo, file), value);
    assert.throws(() => collect({ cwd: f.repo, env: f.env }), reason);
  });
}

test("collect rejects a symlink", t => {
  const f = fixture(t);
  mkdirSync(join(f.repo, "docs"));
  writeFileSync(join(f.root, "source.md"), content);
  symlinkSync(join(f.root, "source.md"), join(f.repo, file));
  assert.throws(() => collect({ cwd: f.repo, env: f.env }), /UNSAFE_FILE_TYPE/u);
});

test("collect rejects an ignored workspace file", t => {
  const f = fixture(t);
  mkdirSync(join(f.repo, "docs"));
  writeFileSync(join(f.repo, file), content);
  writeFileSync(join(f.repo, "ignored.txt"), "unexpected");
  assert.throws(() => collect({ cwd: f.repo, env: f.env }), /UNAPPROVED_IGNORED_FILE/u);
});

for (const [name, setup] of [
  ["extra untracked file", f => writeFileSync(join(f.repo, "extra.txt"), "extra")],
  ["tracked modification", f => writeFileSync(join(f.repo, "README.md"), "changed")],
]) {
  test(`collect rejects ${name}`, t => {
    const f = fixture(t);
    mkdirSync(join(f.repo, "docs"));
    writeFileSync(join(f.repo, file), content);
    setup(f);
    assert.throws(() => collect({ cwd: f.repo, env: f.env }), /UNAPPROVED_WORKTREE_CHANGE/u);
  });
}

function apiFixture(main, options = {}) {
  const treeSha = "a".repeat(40);
  const resultTree = "b".repeat(40);
  const commit = "c".repeat(40);
  const branch = "claude/issue-4-smoke";
  const calls = [];
  let refCalls = 0;
  let mainReads = 0;
  const fetcher = async (url, init) => {
    const path = url.replace("https://api.github.com/repos/satoruterashima/SDH-Claude-Smoke/", "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body });
    assert.equal(init.headers.authorization, "Bearer fixture-token");
    if (path === "git/ref/heads/main") {
      mainReads++;
      return reply(200, { object: { sha: options.changedMainAt === mainReads ? "d".repeat(40) : main } });
    }
    if (path === `git/commits/${main}`) return reply(200, { tree: { sha: treeSha } });
    if (path === `git/trees/${treeSha}?recursive=1`) return reply(200, { truncated: false, tree: options.baseFile ? [{ path: file }] : [] });
    if (path === "git/trees" && init.method === "POST") {
      assert.equal(body.base_tree, treeSha);
      assert.deepEqual(body.tree, [{ path: file, mode: "100644", type: "blob", content }]);
      return reply(201, { sha: resultTree });
    }
    if (path === "git/commits" && init.method === "POST") {
      assert.deepEqual(body.parents, [main]);
      assert.equal(body.tree, resultTree);
      return reply(201, { sha: commit, tree: { sha: resultTree }, parents: [{ sha: main }] });
    }
    if (path === "git/refs" && init.method === "POST") {
      refCalls++;
      assert.deepEqual(body, { ref: `refs/heads/${branch}`, sha: commit });
      if (options.refUnknown) throw new Error("network lost");
      if (options.refExists) return reply(422, { message: "Reference already exists" });
      return reply(201, { ref: body.ref, object: { sha: commit } });
    }
    if (path === `git/ref/heads/${branch}`) return reply(200, { object: { sha: commit } });
    if (path === `git/commits/${commit}`) return reply(200, {
      sha: commit, tree: { sha: resultTree }, parents: [{ sha: main }],
    });
    if (path === `compare/${main}...${commit}`) return reply(200, { files: [{ filename: file, status: "added" }] });
    if (path === `contents/${file}?ref=claude%2Fissue-4-smoke`) return reply(200, {
      type: "file", size: Buffer.byteLength(content), encoding: "base64",
      content: Buffer.from(options.badBlob ? "different data" : content).toString("base64"),
    });
    throw new Error(`Unexpected mock API: ${init.method} ${path}`);
  };
  return { fetcher, calls, get refCalls() { return refCalls; } };
}

function reply(status, body) {
  return { status, json: async () => body };
}

test("publisher creates only a new ref and verifies remote content", async t => {
  const f = fixture(t);
  const api = apiFixture(f.main);
  const result = await publish({ cwd: f.repo, env: f.env, fetcher: api.fetcher });
  assert.deepEqual(result, { branch: "claude/issue-4-smoke", commit: "c".repeat(40) });
  assert.equal(api.refCalls, 1);
  assert.equal(api.calls.some(call => call.method === "PATCH" || call.method === "PUT" || call.path.includes("git/push")), false);
  assert.equal(git(f.repo, "rev-parse", "HEAD"), f.main);
});

for (const [name, options, reason] of [
  ["branch created after preflight", { refExists: true }, /API_POST_422/u],
  ["ref result unknown", { refUnknown: true }, /API_POST_RESULT_UNKNOWN/u],
  ["main changes before ref", { changedMainAt: 2 }, /REMOTE_MAIN_CHANGED_BEFORE_REF/u],
  ["main changes after ref", { changedMainAt: 3 }, /REMOTE_RESULT_MISMATCH/u],
  ["remote blob differs", { badBlob: true }, /REMOTE_RESULT_MISMATCH/u],
  ["approved path already exists", { baseFile: true }, /BASE_FILE_EXISTS_OR_TREE_UNKNOWN/u],
]) {
  test(`publisher fails closed when ${name}`, async t => {
    const f = fixture(t);
    const api = apiFixture(f.main, options);
    await assert.rejects(publish({ cwd: f.repo, env: f.env, fetcher: api.fetcher }), reason);
    assert.ok(api.refCalls <= 1);
    if (options.refExists || options.refUnknown) assert.equal(api.refCalls, 1);
  });
}

for (const [name, changes, reason] of [
  ["approved main differs from event", { APPROVED_MAIN_SHA: "a".repeat(40) }, /EVENT_MAIN_MISMATCH/u],
  ["content digest differs", { CONTENT_SHA256: "0".repeat(64) }, /RESULT_DIGEST_MISMATCH/u],
  ["job output is omitted", { CONTENT_BASE64: "" }, /INVALID_RESULT_ENCODING/u],
  ["digest is omitted", { CONTENT_SHA256: "" }, /RESULT_DIGEST_MISMATCH/u],
  ["base64 is malformed", { CONTENT_BASE64: "not-base64!" }, /INVALID_RESULT_ENCODING/u],
  ["repository differs", { GITHUB_REPOSITORY: "other/repo" }, /REPOSITORY_MISMATCH/u],
  ["attempt is not first", { GITHUB_RUN_ATTEMPT: "2" }, /ATTEMPT_MISMATCH/u],
]) {
  test(`publisher rejects ${name} before API writes`, async t => {
    const f = fixture(t);
    const api = apiFixture(f.main);
    await assert.rejects(publish({ cwd: f.repo, env: { ...f.env, ...changes }, fetcher: api.fetcher }), reason);
    assert.equal(api.calls.length, 0);
  });
}

test("publisher rejects dirty or ignored checkout before API writes", async t => {
  const f = fixture(t);
  const api = apiFixture(f.main);
  writeFileSync(join(f.repo, "extra.txt"), "extra");
  await assert.rejects(publish({ cwd: f.repo, env: f.env, fetcher: api.fetcher }), /WORKTREE_NOT_CLEAN/u);
  assert.equal(api.calls.length, 0);
  rmSync(join(f.repo, "extra.txt"));
  writeFileSync(join(f.repo, "ignored.txt"), "unexpected");
  await assert.rejects(publish({ cwd: f.repo, env: f.env, fetcher: api.fetcher }), /UNAPPROVED_IGNORED_FILE/u);
  assert.equal(api.calls.length, 0);
});

test("content validator rejects malformed UTF-8", () => {
  assert.throws(() => validateContent(Buffer.concat([Buffer.from(content), Buffer.from([0xff])]), 4), /INVALID_UTF8/u);
});
