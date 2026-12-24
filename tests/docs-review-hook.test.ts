/**
 * The Claude Code documentation-review hook (.claude/hooks/require-docs-review.mjs), run as
 * Claude Code runs it: a PreToolUse event on stdin, a decision on stdout. Each test builds a
 * throwaway git repository in the OS temporary directory.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const HOOK = join(import.meta.dirname, "..", ".claude", "hooks", "require-docs-review.mjs");
const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "os-hook-")));
  created.push(dir);
  const g = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  g("init", "--quiet", "--initial-branch=main");
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "Test");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), "base\n");
  g("add", ".");
  g("commit", "--quiet", "-m", "base");
  g("switch", "--quiet", "-c", "feature/x");
  return dir;
}

const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
const change = (dir: string, file: string, text: string) => {
  writeFileSync(join(dir, file), text);
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", `change ${file}`);
};
const reviewCommit = (dir: string, trailer = "Docs-Reviewed: README checked; no change needed because only tests changed") =>
  git(dir, "commit", "--quiet", "--allow-empty", "-m", "Review documentation", "-m", trailer);

/** Run the hook; returns "deny" with its reason, or "allow" when it stays silent. */
function hook(dir: string, toolInput: Record<string, unknown>, toolName = "Bash"): { decision: "allow" | "deny"; reason: string } {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: toolName, tool_input: toolInput, cwd: dir }),
    encoding: "utf8",
  });
  expect(r.status).toBe(0);
  if (r.stdout.trim() === "") return { decision: "allow", reason: "" };
  const out = JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  return { decision: out.hookSpecificOutput.permissionDecision as "deny", reason: out.hookSpecificOutput.permissionDecisionReason };
}
const bash = (dir: string, command: string) => hook(dir, { command });

describe("documentation review hook", () => {
  it("ignores commands that are not a pull request, push or merge", () => {
    const dir = repo();
    change(dir, "a.txt", "1");
    for (const command of ["git status", "npm test", "git commit -m 'merge notes'", "gh pr view", "gh pr ready --undo"]) {
      expect(bash(dir, command).decision).toBe("allow");
    }
  });

  it("requires a review before a pull request is raised", () => {
    const dir = repo();
    change(dir, "a.txt", "1");
    const denied = bash(dir, "gh pr create --fill");
    expect(denied.decision).toBe("deny");
    expect(denied.reason).toMatch(/has not been reviewed/);
    expect(denied.reason).toMatch(/Docs-Reviewed:/);
    reviewCommit(dir);
    expect(bash(dir, "gh pr create --fill").decision).toBe("allow");
    expect(bash(dir, "gh pr ready").decision).toBe("allow");
  });

  it("accepts a review that concludes no documentation change is needed", () => {
    const dir = repo();
    change(dir, "test.ts", "x");
    reviewCommit(dir, "Docs-Reviewed: all documents checked; no change needed (test-only)");
    expect(bash(dir, "gh pr create").decision).toBe("allow");
  });

  it("makes the review stale when any file changes after it", () => {
    const dir = repo();
    change(dir, "a.txt", "1");
    reviewCommit(dir);
    change(dir, "b.txt", "2");
    const denied = bash(dir, "gh pr create");
    expect(denied.decision).toBe("deny");
    expect(denied.reason).toMatch(/stale/);
    expect(denied.reason).toMatch(/b\.txt/);
    reviewCommit(dir);
    expect(bash(dir, "gh pr create").decision).toBe("allow");
  });

  it("allows pushing work in progress, but not reviewed work that changed since its review", () => {
    const dir = repo();
    change(dir, "a.txt", "1");
    expect(bash(dir, "git push -u origin feature/x").decision).toBe("allow"); // no review yet: work in progress
    reviewCommit(dir);
    expect(bash(dir, "git push").decision).toBe("allow");
    change(dir, "a.txt", "2");
    expect(bash(dir, "git push").decision).toBe("deny");
    expect(bash(dir, "git push origin feature/x").decision).toBe("deny");
    expect(bash(dir, "git push origin +feature/x:feature/x").decision).toBe("deny");
    expect(bash(dir, "git push --dry-run").decision).toBe("allow");
  });

  it("keeps guarding merges, including commands chained after cd", () => {
    const dir = repo();
    change(dir, "a.txt", "1");
    git(dir, "switch", "--quiet", "main");
    expect(bash(dir, "git merge --no-ff feature/x -m 'Merge feature/x'").decision).toBe("deny");
    expect(bash(tmpdir(), `cd '${dir}' && git merge feature/x`).decision).toBe("deny");
    expect(bash(dir, "git merge --abort").decision).toBe("allow");
    git(dir, "switch", "--quiet", "feature/x");
    reviewCommit(dir);
    git(dir, "switch", "--quiet", "main");
    expect(bash(dir, "git merge --no-ff feature/x").decision).toBe("allow");
  });

  it("guards a GitHub MCP tool that creates a pull request", () => {
    const dir = repo();
    change(dir, "a.txt", "1");
    expect(hook(dir, { head: "feature/x", base: "main" }, "mcp__github__create_pull_request").decision).toBe("deny");
    reviewCommit(dir);
    expect(hook(dir, { head: "feature/x", base: "main" }, "mcp__github__create_pull_request").decision).toBe("allow");
  });
});
