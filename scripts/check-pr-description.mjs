#!/usr/bin/env node
/**
 * Checks that a pull request description records its documentation impact
 * (.github/workflows/docs-impact.yml). The description is read from the PR_BODY environment
 * variable, never from a command line or script text.
 *
 * Passes when the "## Documentation impact" section either:
 * - lists at least one updated document after "Updated:", or
 * - says "No documentation change needed:" followed by a reason (at least a few words).
 *
 * This is supporting evidence that the question was answered. It cannot show that the
 * documentation is accurate; that is the maintainer's judgement in review.
 */
const body = (process.env.PR_BODY ?? "").replace(/\r\n/g, "\n");
const fail = (message) => {
  console.error(`Documentation impact: ${message}`);
  console.error('Edit the pull request description: complete its "Documentation impact" section (see .github/PULL_REQUEST_TEMPLATE.md).');
  process.exit(1);
};

const match = /^##\s*Documentation impact\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(body);
if (!match) fail('the description has no "## Documentation impact" section.');
// Ignore HTML comments (the template's guidance) when judging what was written.
const section = match[1].replace(/<!--[\s\S]*?-->/g, "").trim();

const none = /No documentation change needed:\s*(.+)/i.exec(section);
if (none) {
  const reason = none[1].trim();
  if (reason.split(/\s+/).length < 3) fail('"No documentation change needed:" needs a reason of at least a few words.');
  console.log(`Documentation impact recorded: no change needed (${reason}).`);
  process.exit(0);
}

const updated = /Updated:\s*([\s\S]*)/i.exec(section);
const listed = updated?.[1].split("\n").map((l) => l.replace(/^[-*]\s*/, "").trim()).filter(Boolean) ?? [];
if (listed.length === 0) fail('list the documents you updated after "Updated:", or write "No documentation change needed:" and a reason.');
console.log(`Documentation impact recorded: updated ${listed.join("; ")}.`);
