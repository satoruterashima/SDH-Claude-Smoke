import { createHash } from "node:crypto";

const owner = "satoruterashima";
const repo = "SDH-Claude-Smoke";
const ceoLogin = "satoruterashima";
const ceoId = 229013877;
const trigger = "/claude-run-v2-006-approved";
const approvedPath = "docs/SDH-V2-006-claude-smoke.md";

export default async function gate({ github, context, core, env }) {
  const fail = (reason) => {
    core.setFailed(reason);
    return false;
  };
  const issueNumber = Number(env.APPROVED_ISSUE_NUMBER);
  const bodySha = env.APPROVED_BODY_SHA256 || "";
  const mainSha = env.APPROVED_MAIN_SHA || "";
  if (!Number.isSafeInteger(issueNumber) || issueNumber < 1 ||
      !/^[0-9a-f]{64}$/u.test(bodySha) ||
      !/^[0-9a-f]{40}$/u.test(mainSha) ||
      env.AUTH_APPROVED !== "true" || env.COST_APPROVED !== "true" ||
      env.ENABLED !== "true") {
    return fail("APPROVED_VALUES_UNSET_OR_INVALID");
  }

  const event = context.payload;
  if (context.eventName !== "issue_comment" || event.action !== "created" ||
      `${context.repo.owner}/${context.repo.repo}` !== `${owner}/${repo}` ||
      event.repository?.full_name !== `${owner}/${repo}` ||
      event.issue?.pull_request || event.issue?.number !== issueNumber ||
      context.actor !== ceoLogin || env.TRIGGERING_ACTOR !== ceoLogin ||
      Number(env.ACTOR_ID) !== ceoId || Number(env.RUN_ATTEMPT) !== 1 ||
      event.sender?.login !== ceoLogin || event.sender?.id !== ceoId ||
      event.comment?.user?.login !== ceoLogin || event.comment?.user?.id !== ceoId ||
      event.comment?.body !== trigger) {
    return fail("EVENT_OR_ACTOR_MISMATCH");
  }

  const { data: issue } = await github.rest.issues.get({
    owner, repo, issue_number: issueNumber,
  });
  const labels = issue.labels.map((label) =>
    typeof label === "string" ? label : label.name);
  const body = issue.body ?? "";
  const actualBodySha = createHash("sha256").update(body, "utf8").digest("hex");
  if (issue.state !== "open" || issue.pull_request ||
      issue.user?.login !== ceoLogin || issue.user?.id !== ceoId ||
      !labels.includes("ai:ready") ||
      labels.some((label) => ["ai:working", "ai:review", "ai:done", "ai:blocked"].includes(label)) ||
      !["## 目的", "## 対象", "## 受入条件", "## 禁止操作・安全条件"]
        .every((heading) => body.includes(heading)) ||
      body.length > 10000 || actualBodySha !== bodySha) {
    return fail("ISSUE_NOT_APPROVED");
  }

  const { data: main } = await github.rest.repos.getBranch({ owner, repo, branch: "main" });
  if (main.commit.sha !== mainSha || context.sha !== mainSha) {
    return fail("MAIN_SHA_CHANGED");
  }

  const comments = await github.paginate(github.rest.issues.listComments, {
    owner, repo, issue_number: issueNumber, per_page: 100,
  });
  const requests = comments.filter((comment) =>
    comment.user?.id === ceoId && comment.body === trigger);
  if (requests.length !== 1 || requests[0].id !== event.comment.id) {
    return fail("DUPLICATE_REQUEST");
  }

  const branches = await github.paginate(github.rest.repos.listBranches, {
    owner, repo, per_page: 100,
  });
  const branchPrefix = `claude/issue-${issueNumber}-`;
  if (branches.some((branch) => branch.name.startsWith(branchPrefix))) {
    return fail("CLAUDE_BRANCH_EXISTS");
  }
  const pulls = await github.paginate(github.rest.pulls.list, {
    owner, repo, state: "open", per_page: 100,
  });
  if (pulls.some((pr) => pr.head.ref.startsWith(branchPrefix))) {
    return fail("CLAUDE_PR_EXISTS");
  }

  core.setOutput("approved_body", body);
  core.setOutput("approved_main_sha", mainSha);
  core.info(`Approved Issue #${issueNumber}; permitted file: ${approvedPath}`);
  return true;
}
