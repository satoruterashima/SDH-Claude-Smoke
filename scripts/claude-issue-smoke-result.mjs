import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const FILE = "docs/SDH-V2-006-claude-smoke.md";
const REPO = "satoruterashima/SDH-Claude-Smoke";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function requiredContext(env) {
  const issue = Number(env.APPROVED_ISSUE_NUMBER);
  const main = env.APPROVED_MAIN_SHA;
  if (!Number.isSafeInteger(issue) || issue < 1 || !/^[a-f0-9]{40}$/u.test(main ?? "")) {
    throw new Error("INVALID_APPROVED_CONTEXT");
  }
  if (env.GITHUB_REPOSITORY && env.GITHUB_REPOSITORY !== REPO) throw new Error("REPOSITORY_MISMATCH");
  if (env.GITHUB_SHA && env.GITHUB_SHA !== main) throw new Error("EVENT_MAIN_MISMATCH");
  if (env.GITHUB_RUN_ATTEMPT && env.GITHUB_RUN_ATTEMPT !== "1") throw new Error("ATTEMPT_MISMATCH");
  if (env.GITHUB_ACTIONS === "true" && (!env.GITHUB_REPOSITORY || !env.GITHUB_SHA || !env.GITHUB_RUN_ATTEMPT)) throw new Error("GITHUB_CONTEXT_MISSING");
  return { issue, main };
}

export function validateContent(bytes, issue) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 40 || bytes.length > 4096) throw new Error("INVALID_FILE_SIZE");
  const content = bytes.toString("utf8");
  if (!Buffer.from(content, "utf8").equals(bytes)) throw new Error("INVALID_UTF8");
  if (!content.startsWith("# Claude Smoke Test\n")) throw new Error("HEADING_MISMATCH");
  const issueLines = content.match(/^Issue #\d+$/gmu) ?? [];
  if (issueLines.length !== 1 || issueLines[0] !== `Issue #${issue}`) throw new Error("ISSUE_MISMATCH");
  if (content.trim().split(/\r?\n/u).filter(Boolean).length < 3) throw new Error("DESCRIPTION_MISSING");
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(content)) throw new Error("CONTROL_CHARACTER");
  if (/-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|(?:gh[pousr]_[A-Za-z0-9_]{20,})|(?:sk-ant-[A-Za-z0-9_-]{16,})|(?:ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN)\s*[:=]/iu.test(content)) {
    throw new Error("SECRET_PATTERN");
  }
  return { sha: sha256(bytes), base64: bytes.toString("base64") };
}

function git(cwd, ...args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15000 }).trim();
  } catch {
    throw new Error("GIT_OPERATION_FAILED");
  }
}

function assertNoIgnored(cwd, run) {
  // This repository has no ignored workspace outputs in the approved checkout.
  // The Action's .git metadata and temporary files outside the checkout are excluded.
  if (run(cwd, "ls-files", "--others", "--ignored", "--exclude-standard", "-z") !== "") {
    throw new Error("UNAPPROVED_IGNORED_FILE");
  }
}

export function collect({ cwd = process.cwd(), env = process.env, run = git } = {}) {
  const { issue, main } = requiredContext(env);
  if (run(cwd, "rev-parse", "HEAD") !== main) throw new Error("LOCAL_MAIN_MISMATCH");
  const status = run(cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all");
  if (status !== `?? ${FILE}\0`) throw new Error("UNAPPROVED_WORKTREE_CHANGE");
  assertNoIgnored(cwd, run);
  const docs = lstatSync(resolve(cwd, "docs"));
  const file = lstatSync(resolve(cwd, FILE));
  if (!docs.isDirectory() || docs.isSymbolicLink() || !file.isFile() || file.isSymbolicLink() || file.nlink !== 1) throw new Error("UNSAFE_FILE_TYPE");
  const bytes = readFileSync(resolve(cwd, FILE));
  const result = validateContent(bytes, issue);
  if (!env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT_MISSING");
  appendFileSync(env.GITHUB_OUTPUT, `content_base64=${result.base64}\ncontent_sha256=${result.sha}\n`);
  return result.sha;
}

async function request(fetcher, token, method, path, body, expected) {
  let response;
  try {
    response = await fetcher(`https://api.github.com/repos/${REPO}/${path}`, {
      method, redirect: "error",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error(`API_${method}_RESULT_UNKNOWN`);
  }
  if (response.status !== expected) throw new Error(`API_${method}_${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error(`API_${method}_RESPONSE_INVALID`);
  }
}

export async function publish({ cwd = process.cwd(), env = process.env, run = git, fetcher = fetch } = {}) {
  const { issue, main } = requiredContext(env);
  if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN_MISSING");
  const encoded = env.CONTENT_BASE64 ?? "";
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded) || !encoded) throw new Error("INVALID_RESULT_ENCODING");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) throw new Error("INVALID_RESULT_ENCODING");
  const result = validateContent(bytes, issue);
  if (result.sha !== env.CONTENT_SHA256) throw new Error("RESULT_DIGEST_MISMATCH");
  const branch = `claude/issue-${issue}-smoke`;
  if (run(cwd, "rev-parse", "HEAD") !== main) throw new Error("LOCAL_MAIN_MISMATCH");
  if (run(cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all") !== "") throw new Error("WORKTREE_NOT_CLEAN");
  assertNoIgnored(cwd, run);
  const api = (method, path, body, expected = 200) => request(fetcher, env.GITHUB_TOKEN, method, path, body, expected);
  const mainRef = await api("GET", "git/ref/heads/main");
  if (mainRef.object?.sha !== main) throw new Error("REMOTE_MAIN_MISMATCH");
  const base = await api("GET", `git/commits/${main}`);
  if (!/^[a-f0-9]{40}$/u.test(base.tree?.sha ?? "")) throw new Error("BASE_TREE_INVALID");
  const baseTree = await api("GET", `git/trees/${base.tree.sha}?recursive=1`);
  if (baseTree.truncated || !Array.isArray(baseTree.tree) || baseTree.tree.some(entry => entry.path === FILE)) {
    throw new Error("BASE_FILE_EXISTS_OR_TREE_UNKNOWN");
  }
  const tree = await api("POST", "git/trees", {
    base_tree: base.tree.sha,
    tree: [{ path: FILE, mode: "100644", type: "blob", content: bytes.toString("utf8") }],
  }, 201);
  if (!/^[a-f0-9]{40}$/u.test(tree.sha ?? "")) throw new Error("TREE_RESULT_INVALID");
  const created = await api("POST", "git/commits", {
    message: `Claude smoke result for issue #${issue}`,
    tree: tree.sha,
    parents: [main],
  }, 201);
  const commit = created.sha;
  if (!/^[a-f0-9]{40}$/u.test(commit ?? "") || created.tree?.sha !== tree.sha ||
      created.parents?.length !== 1 || created.parents[0].sha !== main) throw new Error("COMMIT_RESULT_INVALID");
  const latestMain = await api("GET", "git/ref/heads/main");
  if (latestMain.object?.sha !== main) throw new Error("REMOTE_MAIN_CHANGED_BEFORE_REF");
  // POST /git/refs creates only a new ref; an existing ref fails instead of updating.
  // Never retry this request after a timeout or an ambiguous response.
  const ref = await api("POST", "git/refs", { ref: `refs/heads/${branch}`, sha: commit }, 201);
  if (ref.ref !== `refs/heads/${branch}` || ref.object?.sha !== commit) throw new Error("REF_RESULT_INVALID");
  const saved = await api("GET", `git/ref/heads/${branch}`);
  const savedCommit = await api("GET", `git/commits/${commit}`);
  const finalMain = await api("GET", "git/ref/heads/main");
  const comparison = await api("GET", `compare/${main}...${commit}`);
  const remoteFile = await api("GET", `contents/${FILE}?ref=${encodeURIComponent(branch)}`);
  if (saved.object?.sha !== commit || savedCommit.sha !== commit ||
      savedCommit.tree?.sha !== tree.sha || savedCommit.parents?.length !== 1 ||
      savedCommit.parents[0].sha !== main || finalMain.object?.sha !== main ||
      comparison.files?.length !== 1 || comparison.files[0].filename !== FILE ||
      comparison.files[0].status !== "added" || remoteFile.type !== "file" ||
      remoteFile.size !== bytes.length || remoteFile.encoding !== "base64" ||
      !remoteFile.content || sha256(Buffer.from(remoteFile.content, "base64")) !== result.sha) {
    throw new Error("REMOTE_RESULT_MISMATCH");
  }
  return { branch, commit };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const mode = process.argv[2];
    if (mode === "collect") console.log(`RESULT_VALIDATED sha256=${collect()}`);
    else if (mode === "publish") {
      const result = await publish();
      console.log(`RESULT_PUSH_VERIFIED branch=${result.branch} sha=${result.commit}`);
    } else throw new Error("INVALID_MODE");
  } catch (error) {
    console.error(`RESULT_GATE_FAILED ${error.message}`);
    process.exitCode = 1;
  }
}
