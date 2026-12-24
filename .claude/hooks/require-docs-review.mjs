#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook (Bash): before any `git merge <branch>`, require that the
 * documentation was reviewed, and updated where needed, on that branch.
 *
 * The review is recorded as a commit on the branch whose message has a trailer line
 *
 *     Docs-Reviewed: <what was checked, and what was updated or why nothing needed to be>
 *
 * (often an empty commit: `git commit --allow-empty`). The merge is denied when the branch
 * has no such commit, or when files changed on the branch after the latest one, so the
 * review always covers the final state of the branch. See CONTRIBUTING.md, "Commits,
 * merges and tags".
 *
 * Only merges run by Claude Code pass through this hook. `git merge --abort`, `--continue`
 * and `--quit` are not affected, and nor is anything that is not a merge.
 */
import { execFileSync } from "node:child_process";

const DOCS = [
  "README.md (quickstart, commands, privacy, limitations, compatibility)",
  "docs/user-guide.md (workspaces, the interface, testing, command reference)",
  "docs/modelling-guide.md and docs/reference.md (the definition vocabulary and format)",
  "CHANGELOG.md (an entry for any user-visible change)",
  "templates/workspace/{README.md,AGENTS.md} (what new workspaces get)",
  "systems/*/requirements.md and templates/starter/requirements.md (business rules)",
  "CONTRIBUTING.md, CLAUDE.md, BACKLOG.md, SECURITY.md (contributor rules and known gaps)",
];

const input = JSON.parse(await readStdin());
const command = input?.tool_input?.command;
if (typeof command !== "string" || !/\bmerge\b/.test(command)) process.exit(0);

for (const merge of findMerges(command, input.cwd ?? process.cwd())) {
  const problem = checkReview(merge);
  if (problem) deny(problem);
}
process.exit(0);

// ---------------------------------------------------------------------------------------

function checkReview({ cwd, branches }) {
  for (const branch of branches) {
    const tip = git(cwd, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`]);
    if (!tip) continue; // not a ref git knows: git itself will refuse the merge
    const incoming = git(cwd, ["rev-list", `HEAD..${tip}`]);
    if (!incoming) continue; // nothing to merge
    const reviewed = git(cwd, ["log", "-1", "--format=%H", "-i", "--grep=^Docs-Reviewed:", `HEAD..${tip}`]);
    if (!reviewed) {
      return `Merge of "${branch}" blocked: the documentation has not been reviewed on this branch.`;
    }
    const changedSince = git(cwd, ["diff", "--name-only", reviewed, tip]);
    if (changedSince) {
      return (
        `Merge of "${branch}" blocked: files changed after the last documentation review ` +
        `(${reviewed.slice(0, 7)}):\n  ${changedSince.split("\n").join("\n  ")}\nReview the documentation again.`
      );
    }
  }
  return null;
}

function deny(problem) {
  const reason =
    `${problem}\n\n` +
    "Before merging, review every document against the branch's changes (git diff main...<branch>) " +
    "and update any that no longer match:\n" +
    DOCS.map((d) => `  - ${d}`).join("\n") +
    "\n\nThen record the review as the branch's last commit, with a trailer line such as:\n" +
    '  git commit --allow-empty -m "Review documentation for <branch>" -m "Docs-Reviewed: <what was checked; what was updated, or why nothing needed to be>"\n' +
    "and run the merge again.";
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }),
  );
  process.exit(0);
}

/** Every `git [-C dir] merge … <branch>…` in a shell command, with the directory it runs in. */
function findMerges(cmd, startCwd) {
  const merges = [];
  let cwd = startCwd;
  for (const segment of splitCommands(cmd)) {
    const words = tokenize(segment);
    if (words[0] === "cd" && words[1]) {
      cwd = words[1].startsWith("/") ? words[1] : `${cwd}/${words[1]}`;
      continue;
    }
    if (words[0] !== "git") continue;
    let i = 1;
    let dir = cwd;
    while (i < words.length && words[i].startsWith("-")) {
      if (words[i] === "-C") {
        const d = words[i + 1] ?? "";
        dir = d.startsWith("/") ? d : `${dir}/${d}`;
        i += 2;
      } else if (words[i] === "-c") i += 2;
      else i += 1;
    }
    if (words[i] !== "merge") continue;
    const args = words.slice(i + 1);
    if (args.some((a) => ["--abort", "--continue", "--quit"].includes(a))) continue;
    const withValue = new Set(["-m", "-F", "-s", "-X", "--file", "--strategy", "--strategy-option", "--cleanup", "--into-name"]);
    const branches = [];
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (withValue.has(a)) j++;
      else if (a === "--message") j++;
      else if (!a.startsWith("-")) branches.push(a);
    }
    merges.push({ cwd: dir, branches });
  }
  return merges;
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
