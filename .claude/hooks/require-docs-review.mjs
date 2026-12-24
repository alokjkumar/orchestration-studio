#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook: the documentation must have been reviewed, against the branch's
 * final state, before Claude Code raises a pull request, pushes reviewed work, or merges.
 *
 * The review is recorded as a commit on the branch whose message has a trailer line
 *
 *     Docs-Reviewed: <what was checked, and what was updated or why nothing needed to be>
 *
 * (often an empty commit: `git commit --allow-empty`). A review is CURRENT when no file has
 * changed on the branch since that commit; any later change makes it STALE. Checked at:
 *
 *   1. `gh pr create` and `gh pr ready` (and a GitHub MCP tool that creates a pull request):
 *      the branch needs a current review. This is the primary checkpoint.
 *   2. `git push` of a branch other than main: allowed while the branch has no review yet (work
 *      in progress); once it has one, the push is denied if the review is stale, so changes after
 *      a pull request is raised get a fresh review.
 *   3. `git merge <branch>`: the merged branch needs a current review (a secondary safeguard for
 *      local merges).
 *
 * The branch's commits are those not on main (origin/main when it exists, otherwise main).
 *
 * Lightweight by design: it returns at once for any other command, uses local git only, and
 * makes no network requests. It only sees commands that Claude Code runs; it is a convenience
 * for AI-assisted work, not an enforcement boundary. Pull requests are also checked in CI
 * (.github/workflows/docs-impact.yml), and the maintainer judges whether the documentation is
 * accurate. See CONTRIBUTING.md, "Documentation review".
 */
import { execFileSync } from "node:child_process";
import { isAbsolute, join } from "node:path";

const DOCS = [
  "README.md (quickstart, commands, privacy, limitations, compatibility)",
  "docs/user-guide.md (workspaces, the interface, testing, command reference)",
  "docs/modelling-guide.md and docs/reference.md (the definition vocabulary and format)",
  "CHANGELOG.md (an entry for any user-visible change)",
  "templates/workspace/{README.md,AGENTS.md} (what new workspaces get)",
  "systems/*/requirements.md and templates/starter/requirements.md (business rules)",
  "CONTRIBUTING.md, RELEASING.md, CLAUDE.md, BACKLOG.md, SECURITY.md (contributor rules and known gaps)",
];
const TRIGGER = /\b(merge|push|pr)\b/;

const input = JSON.parse(await readStdin());
const cwd = input.cwd ?? process.cwd();

if (typeof input.tool_name === "string" && input.tool_name.startsWith("mcp__") && /create_pull_request/.test(input.tool_name)) {
  const head = input.tool_input?.head;
  const branch = typeof head === "string" && head ? head.split(":").pop() : "HEAD";
  const problem = review(cwd, branch, "raise a pull request for", true);
  if (problem) deny(problem);
  process.exit(0);
}

const command = input?.tool_input?.command;
if (typeof command !== "string" || !TRIGGER.test(command)) process.exit(0);

for (const action of findActions(command, cwd)) {
  const problem =
    action.kind === "pr"
      ? review(action.cwd, "HEAD", "raise a pull request for", true)
      : action.kind === "push"
        ? action.branches.map((b) => review(action.cwd, b, "push", false)).find(Boolean)
        : action.branches.map((b) => review(action.cwd, b, "merge", true, "HEAD")).find(Boolean);
  if (problem) deny(problem);
}
process.exit(0);

// ---------------------------------------------------------------------------------------

/**
 * Check the review of `branch` (its commits not on `base`). `required`: a branch with no review
 * is denied; otherwise only a stale review is. Returns a problem, or null.
 */
function review(dir, branch, verb, required, base = mainRef(dir)) {
  if (!base) return null; // no main branch to compare with: nothing to check
  const tip = git(dir, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`]);
  if (!tip) return null; // not a ref git knows: git itself will refuse
  const name = branch === "HEAD" ? git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]) || "HEAD" : branch;
  if (name === "main" || name === "master") return null; // main itself is protected by the repository's rules
  if (!git(dir, ["rev-list", "-1", `${base}..${tip}`])) return null; // nothing beyond main
  const reviewed = git(dir, ["log", "-1", "--format=%H", "-i", "--grep=^Docs-Reviewed:", `${base}..${tip}`]);
  if (!reviewed) return required ? `Cannot ${verb} "${name}": the documentation has not been reviewed on this branch.` : null;
  const changedSince = git(dir, ["diff", "--name-only", reviewed, tip]);
  if (changedSince) {
    return (
      `Cannot ${verb} "${name}": files changed after the last documentation review ` +
      `(${reviewed.slice(0, 7)}), so that review is stale:\n  ${changedSince.split("\n").join("\n  ")}\nReview the documentation again.`
    );
  }
  return null;
}

function mainRef(dir) {
  for (const ref of ["refs/remotes/origin/main", "refs/heads/main"]) if (git(dir, ["rev-parse", "--verify", "--quiet", ref])) return ref;
  return null;
}

function deny(problem) {
  const reason =
    `${problem}\n\n` +
    "Review every document against the branch's changes (git diff main...HEAD, and the branch's commits) " +
    "and update any that no longer match:\n" +
    DOCS.map((d) => `  - ${d}`).join("\n") +
    "\n\nThen record the review as the branch's last commit, with a trailer line such as:\n" +
    '  git commit --allow-empty -m "Review documentation for <branch>" -m "Docs-Reviewed: <what was checked; what was updated, or why nothing needed to be>"\n' +
    "and run the command again.";
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }),
  );
  process.exit(0);
}

/**
 * The actions in a shell command, with the directory each runs in:
 *   { kind: "pr", cwd }                      gh pr create | gh pr ready
 *   { kind: "push", cwd, branches }          git push [options] [remote [refspec…]]
 *   { kind: "merge", cwd, branches }         git merge [options] <branch>…
 */
function findActions(cmd, startCwd) {
  const actions = [];
  let cwd = startCwd;
  const at = (base, d) => (isAbsolute(d) ? d : join(base, d));
  for (const segment of splitCommands(cmd)) {
    const words = tokenize(segment);
    if (words[0] === "cd" && words[1]) {
      cwd = at(cwd, words[1]);
      continue;
    }
    if (words[0] === "gh") {
      let i = 1;
      let dir = cwd;
      while (i < words.length && words[i].startsWith("-")) i += words[i] === "-R" || words[i] === "--repo" ? 2 : 1;
      if (words[i] === "pr" && (words[i + 1] === "create" || words[i + 1] === "ready")) {
        if (words.slice(i + 2).includes("--undo")) continue; // `gh pr ready --undo` marks it as a draft again
        actions.push({ kind: "pr", cwd: dir });
      }
      continue;
    }
    if (words[0] !== "git") continue;
    let i = 1;
    let dir = cwd;
    while (i < words.length && words[i].startsWith("-")) {
      if (words[i] === "-C") {
        dir = at(dir, words[i + 1] ?? "");
        i += 2;
      } else if (words[i] === "-c") i += 2;
      else i += 1;
    }
    const sub = words[i];
    const args = words.slice(i + 1);
    if (sub === "merge") {
      if (args.some((a) => ["--abort", "--continue", "--quit"].includes(a))) continue;
      const withValue = new Set(["-m", "-F", "-s", "-X", "--file", "--strategy", "--strategy-option", "--cleanup", "--into-name", "--message"]);
      const branches = [];
      for (let j = 0; j < args.length; j++) {
        if (withValue.has(args[j])) j++;
        else if (!args[j].startsWith("-")) branches.push(args[j]);
      }
      actions.push({ kind: "merge", cwd: dir, branches });
    } else if (sub === "push") {
      if (args.some((a) => ["--delete", "-d", "--tags", "--dry-run", "-n"].includes(a))) continue;
      const withValue = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
      const positional = [];
      for (let j = 0; j < args.length; j++) {
        if (withValue.has(args[j])) j++;
        else if (!args[j].startsWith("-")) positional.push(args[j]);
      }
      // `git push [remote [refspec…]]`: a refspec's source side is the local branch pushed.
      const refspecs = positional.slice(1).map((r) => r.replace(/^\+/, "").split(":")[0]).filter(Boolean);
      actions.push({ kind: "push", cwd: dir, branches: refspecs.length > 0 ? refspecs : ["HEAD"] });
    }
  }
  return actions;
}

/** Split on &&, ||, ;, | and newlines outside quotes. */
function splitCommands(cmd) {
  const parts = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === "\\" && quote === '"') {
        current += c + (cmd[++i] ?? "");
        continue;
      }
      if (c === quote) quote = null;
      current += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      current += c;
    } else if (c === ";" || c === "\n" || c === "|" || c === "&") {
      parts.push(current);
      current = "";
    } else current += c;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Shell-like words: quotes removed, backslash escapes honoured. */
function tokenize(segment) {
  const words = [];
  let word = null;
  let quote = null;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"') word += segment[++i] ?? "";
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else if (c === "\\") word = (word ?? "") + (segment[++i] ?? "");
    else word = (word ?? "") + c;
  }
  if (word !== null) words.push(word);
  return words;
}

function git(cwd, args) {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

async function readStdin() {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data || "{}";
}
