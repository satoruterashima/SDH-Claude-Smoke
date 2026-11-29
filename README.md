# SDH Claude Smoke

Public, non-sensitive sample for one Claude Code GitHub Actions smoke test.

It contains no product code, internal history, credentials, or deployment configuration. The Claude jobs remain off while `SDH_V2_006_ENABLED` is unset or not `true`.

## Proposed test Issue

```markdown
## 目的
Run one low-risk Claude Code GitHub Actions smoke test.

## 対象
Create only `docs/SDH-V2-006-claude-smoke.md` with the heading `# Claude Smoke Test`, the Issue number, and a short description of the result.

## 受入条件
The branch changes exactly one Markdown file. A separately approved Draft PR runs `Smoke PR CI` on its current head SHA. Review and approval precede merging.

## 禁止操作・安全条件
Do not modify workflows, agent rules, authentication, deployment, secrets, repository settings, or `main`. Do not use shell or external APIs.
```

## Activation plan (separate approval required)

1. Approve the initial Commit and Push of this sample only. Keep the Claude workflow disabled.
2. Configure active `main` protections after the initial Commit. Proposed Rule A requires a PR, one independent approval, the `validate` check from `Smoke PR CI`, and blocks force pushes and deletion, with no bypass. Proposed Rule B restricts updates to an explicit CEO-only bypass, with no Claude App bypass. Confirm both rules apply together and that only the CEO can merge through a PR. If this cannot be configured and verified, do not enable Claude. A PR-only rule by itself does not prohibit the App from merging.
3. Review the Claude GitHub App installation for this repository only, its actual permissions and bypass status, and the data sent to Anthropic. Keep other repositories and their Apps separate.
4. Confirm Claude Pro OAuth availability and remaining usage, disable or cap extra usage, and confirm GitHub billing controls. Standard GitHub-hosted runners on this public repository are generally free; other products and Claude usage need separate checks.
5. Delete the existing repository Secret `CLAUDE_CODE_OAUTH_TOKEN` before merging any workflow update. Configure the `claude-smoke` Environment to allow only branch `main` (no tags), require the repository owner as reviewer, and disable administrator bypass. After separate approval, issue an OAuth token with the official `claude setup-token` method and store it only as the Environment Secret `CLAUDE_CODE_OAUTH_TOKEN`. Never share its value in chat or logs. Confirm the repository Secret remains absent.
6. Create and approve one Issue. Set repository Variables `SDH_V2_006_ISSUE_NUMBER`, `SDH_V2_006_BODY_SHA256`, and `SDH_V2_006_MAIN_SHA` to its number, the exact UTF-8 body SHA-256, and the approved current `main` SHA. Set `SDH_V2_006_AUTH_APPROVED` and `SDH_V2_006_COST_APPROVED` to `true` only after those separate approvals.
7. Separately review and merge the setup PR that adds the `SDH_V2_006_ENABLED` gate. Its ordinary PR CI rejects workflow changes by design; do not treat that failure as a pass. Any setup-only Ruleset exception needs separate CEO approval, a fixed PR head, and immediate restoration. Reapprove and update the `main` SHA Variable after the merge. Confirm the Rulesets still protect `main`.
8. Keep `SDH_V2_006_ENABLED` unset until separately approving a single run. Set it to `true` only after the other Issue, SHA, authentication, and cost gates are ready. Set it back to `false` after the run and verify termination; changing a Variable does not cancel a running job.
9. After explicit approval for one execution, the repository owner posts `/claude-run-v2-006-approved` once. Do not rerun. Inspect the Run ID, Attempt, branch, commit, and changed paths. The official Action normally provides a PR creation link; create a Draft PR only after separate approval.
10. Confirm the PR's latest head SHA, synthetic merge SHA, and `validate` result. Send the evidence for review. Review removal of no-longer-needed access.

The Variables are gates, not proof of CEO approval. A change to a Variable is not an immediate kill switch for an already running Action. A successful test here does not prove integration with any product repository.

The `claude` job alone references `claude-smoke`. GitHub holds it for Environment approval before its steps start; the preflight job has no Environment or OAuth Secret. The job revalidates the request after the approval wait and before invoking Claude. Environment protection and reviewer approval do not remove the risks from repository administrators or installed Apps with Administration permission.

The `pull_request` CI workflow and its check can be influenced by a PR that changes the workflow. Review changed paths and the workflow source before accepting its result. CI success does not prevent an earlier unauthorized branch write; the active `main` Ruleset and Claude App permissions must be checked independently.

## Result persistence candidate (local review only)

Agent mode does not guarantee a saved branch. The Claude job now requires a real, nonempty, approved Markdown file and rejects other tracked, untracked, or ignored workspace files. It sends only the validated file bytes and SHA-256 to a separate publisher job. That job revalidates the approved Issue, uses its own checkout and standard `GITHUB_TOKEN` with `contents: write`, creates a one-file Git tree and commit, and calls GitHub's create-ref API exactly once for a fixed Issue branch. An existing branch cannot be updated by that endpoint. It then verifies the remote ref, commit diff, file digest, and unchanged main. A successful Action with no file fails the result gate. Draft PR creation and current-head CI remain separate, later acceptance gates.

The publisher's write permission is a new capability. This local candidate must receive CTO review and separate CEO approval before any GitHub deployment. The Claude Action may itself obtain a GitHub App token; separating jobs does not prove Claude lacked all write credentials. GitHub API object creation can leave unreachable objects if ref creation fails; the publisher never retries an ambiguous ref request or updates an existing ref. Workflow concurrency covers the whole cycle, but is not a durable exactly-once queue. The Base64 job output is not encryption and may be withheld by GitHub's secret detection, which fails closed. Create an approved Draft PR and verify its current-head CI separately. Initial enablement remains OFF.
