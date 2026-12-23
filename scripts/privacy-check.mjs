#!/usr/bin/env node
/**
 * Privacy, secret, and commit-identity guardrail.
 *
 * It scans pending repository content (tracked, staged, and unignored untracked
 * files), plus every commit after the upstream base that is an ancestor of HEAD.
 * Findings report a location and rule only -- never the matched value -- so the
 * check itself cannot echo a secret or personal detail into logs.
 *
 * Usage: node scripts/privacy-check.mjs [base-ref]
 * Base defaults to origin/main, then to a configured upstream base if present.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED_EMAIL = "16973040+GreenMashedPotato@users.noreply.github.com";
const ALLOWED_NAME = "GreenMashedPotato";

const findings = [];
const notes = [];
let filesScanned = 0;
let commitsScanned = 0;

// Deliberately excludes backticks so inline Markdown code formatting around an
// approved address is not mistaken for part of the local part.
const EMAIL_RE =
  /[A-Za-z0-9][A-Za-z0-9.!#$%&'*+/=?^_{|}~-]*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+/g;
const LOCAL_PATH_RES = [
  /\b[A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+[^\\/\s"'`<>]+/i,
  /(?:^|[\s"'`(=])\/(?:Users|home)\/[A-Za-z0-9._-]+\//,
];
const SECRET_RES = [
  ["private-key-block", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ["aws-access-key-id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ["openai-style-key", /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{20,}\b/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  [
    "connection-string-password",
    /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:\s/]+:[^@\s]{3,}@/i,
  ],
  ["ssn-like-value", /\b\d{3}-\d{2}-\d{4}\b/],
  ["phone-like-value", /(?<!\d)(?:\+?1[-.\s])?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}(?!\d)/],
];
const EBIRD_ASSIGNMENT_RE =
  /\bEBIRD_API_KEY\b\s*["']?\s*[:=]\s*["']?([A-Za-z0-9_.+\-/]{8,})["']?/gi;
const GENERIC_ASSIGNMENT_RE =
  /\b(?:api[_-]?key|apikey|secret|password|passwd|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["']([^"'\s]{8,})["']/gi;
const PLACEHOLDER_VALUE_RE =
  /^(?:your[_-]|replace[_-]?me(?=[-_]|$)|placeholder(?=[-_]|$)|dummy(?=[-_]|$)|fake(?=[-_]|$)|example(?=[-_]|$)|test(?=[-_]|$)|synthetic(?=[-_]|$))|(?:[-_]for[-_]tests?)$/i;

function git(args, options = {}) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: options.encoding ?? "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function gitStatus(args) {
  try {
    const stdout = git(args);
    return { status: 0, stdout };
  } catch (error) {
    return {
      status: typeof error.status === "number" ? error.status : 1,
      stdout: typeof error.stdout === "string" ? error.stdout : "",
    };
  }
}

function addFinding(rule, location) {
  findings.push(`${rule}: ${location}`);
}

function scanText(text, location) {
  if (text.includes("\0")) return;
  const lines = text.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;
    const where = `${location}:${lineNumber}`;

    for (const match of line.matchAll(EMAIL_RE)) {
      if (match[0].toLowerCase() !== ALLOWED_EMAIL.toLowerCase()) {
        addFinding("non-approved-email", where);
        break;
      }
    }

    for (const pattern of LOCAL_PATH_RES) {
      if (pattern.test(line)) {
        addFinding("local-user-path", where);
        break;
      }
    }

    for (const [name, pattern] of SECRET_RES) {
      if (pattern.test(line)) addFinding(`secret-pattern[${name}]`, where);
    }

    for (const match of line.matchAll(EBIRD_ASSIGNMENT_RE)) {
      if (!PLACEHOLDER_VALUE_RE.test(match[1])) addFinding("hardcoded-ebird-key", where);
    }
    for (const match of line.matchAll(GENERIC_ASSIGNMENT_RE)) {
      const value = match[1];
      if (!PLACEHOLDER_VALUE_RE.test(value) && !/^process\.env\./.test(value)) {
        addFinding("hardcoded-secret-assignment", where);
      }
    }
  }
}

function ignored(filePath) {
  return gitStatus(["check-ignore", "-q", "--", filePath]).status === 0;
}

function checkIgnoreRules() {
  for (const filePath of [".env", ".env.local", ".env.production"]) {
    if (!ignored(filePath)) addFinding("missing-ignore-rule", `${filePath} is not ignored by Git`);
  }
  if (ignored(".env.example")) {
    addFinding("overbroad-ignore-rule", ".env.example must remain trackable as the placeholder template");
  }
}

function checkEffectiveIdentity() {
  const name = gitStatus(["config", "--get", "user.name"]);
  const email = gitStatus(["config", "--get", "user.email"]);
  if (name.status !== 0 || name.stdout.trim() !== ALLOWED_NAME) {
    addFinding("git-identity", `effective user.name must be the public handle ${ALLOWED_NAME}`);
  }
  if (email.status !== 0 || email.stdout.trim().toLowerCase() !== ALLOWED_EMAIL.toLowerCase()) {
    addFinding("git-identity", "effective user.email must be the approved GitHub noreply address");
  }
}

function checkTrackedNamesAndRemotes() {
  const tracked = git(["ls-files", "-z"]).split("\0").filter(Boolean);
  for (const filePath of tracked) {
    const base = path.posix.basename(filePath);
    if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) {
      addFinding("tracked-environment-file", filePath);
    }
    if (/^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)$/.test(base) || base === ".npmrc") {
      addFinding("sensitive-filename", filePath);
    }
  }

  const remotes = gitStatus(["remote"]).stdout.trim().split(/\r?\n/).filter(Boolean);
  for (const remote of remotes) {
    const urls = gitStatus(["remote", "get-url", "--all", remote]).stdout.trim().split(/\r?\n/).filter(Boolean);
    for (const rawUrl of urls) {
      if (!/^https?:\/\//i.test(rawUrl)) continue;
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        addFinding("remote-url", `${remote} has an unparseable HTTP(S) URL`);
        continue;
      }
      if (parsed.username !== "" || parsed.password !== "") {
        addFinding("remote-credentials", `${remote} embeds credentials in its URL`);
      }
    }
  }
}

function checkPendingContent() {
  const trackedAndStaged = git(["ls-files", "-z"]).split("\0").filter(Boolean);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
  const pending = [...new Set([...trackedAndStaged, ...untracked])];
  const indexPaths = new Set(git(["ls-files", "-z"]).split("\0").filter(Boolean));

  for (const filePath of pending) {
    const absolutePath = path.join(repoRoot, filePath);
    if (existsSync(absolutePath)) {
      const bytes = readFileSync(absolutePath);
      scanText(bytes.toString("utf8"), filePath);
      filesScanned += 1;
    }
    if (indexPaths.has(filePath)) {
      const staged = git(["show", `:${filePath}`], { encoding: "buffer" });
      // Prefixing makes it obvious in output that this was the index snapshot.
      scanText(staged.toString("utf8"), `staged:${filePath}`);
    }
  }
}

function findBaseRef() {
  const explicit = process.argv[2] ?? process.env.PRIVACY_BASE_REF;
  const candidates = explicit ? [explicit] : ["origin/main", "@{upstream}"];
  for (const candidate of candidates) {
    const resolved = gitStatus(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`]);
    if (resolved.status === 0) return { ref: candidate, sha: resolved.stdout.trim() };
  }
  return undefined;
}

function scanCommitSnapshot(sha) {
  const files = git(["ls-tree", "-r", "--name-only", "-z", sha]).split("\0").filter(Boolean);
  for (const filePath of files) {
    const bytes = git(["show", `${sha}:${filePath}`], { encoding: "buffer" });
    scanText(bytes.toString("utf8"), `commit ${sha.slice(0, 10)}:${filePath}`);
    filesScanned += 1;
  }
}

function checkNewCommits() {
  const base = findBaseRef();
  if (!base) {
    notes.push("No upstream base ref was found; new-commit history scan was skipped.");
    return;
  }
  if (gitStatus(["merge-base", "--is-ancestor", base.sha, "HEAD"]).status !== 0) {
    notes.push(`Base ${base.ref} is not an ancestor of HEAD; new-commit history scan was skipped.`);
    return;
  }

  const commits = gitStatus(["rev-list", "--reverse", `${base.sha}..HEAD`]).stdout.trim().split(/\r?\n/).filter(Boolean);
  if (commits.length === 0) {
    notes.push(`No commits after ${base.ref}; working tree checks still apply.`);
    return;
  }

  for (const sha of commits) {
    commitsScanned += 1;
    const metadata = git([
      "show",
      "-s",
      "--format=%an%x00%ae%x00%cn%x00%ce%x00%B",
      sha,
    ]);
    const fields = metadata.split("\0");
    const authorName = fields[0] ?? "";
    const authorEmail = fields[1] ?? "";
    const committerName = fields[2] ?? "";
    const committerEmail = fields[3] ?? "";
    const message = fields.slice(4).join("\0");

    if (authorName !== ALLOWED_NAME) addFinding("commit-author-name", `commit ${sha.slice(0, 10)}`);
    if (committerName !== ALLOWED_NAME) addFinding("commit-committer-name", `commit ${sha.slice(0, 10)}`);
    if (authorEmail.toLowerCase() !== ALLOWED_EMAIL.toLowerCase()) {
      addFinding("commit-author-email", `commit ${sha.slice(0, 10)}`);
    }
    if (committerEmail.toLowerCase() !== ALLOWED_EMAIL.toLowerCase()) {
      addFinding("commit-committer-email", `commit ${sha.slice(0, 10)}`);
    }
    scanText(message, `commit ${sha.slice(0, 10)} message`);
    scanCommitSnapshot(sha);
  }
}

function main() {
  try {
    git(["rev-parse", "--is-inside-work-tree"]);
  } catch {
    console.error("privacy check: this is not a Git working tree");
    process.exitCode = 1;
    return;
  }

  checkIgnoreRules();
  checkEffectiveIdentity();
  checkTrackedNamesAndRemotes();
  checkPendingContent();
  checkNewCommits();

  for (const note of notes) console.log(`privacy check note: ${note}`);
  if (findings.length > 0) {
    console.error(`privacy check FAILED (${findings.length} finding${findings.length === 1 ? "" : "s"}):`);
    for (const finding of findings) console.error(`  - ${finding}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `privacy check passed: ${filesScanned} file/content snapshot(s) and ${commitsScanned} new commit(s) scanned; ` +
      "only the approved GitHub noreply identity is configured; .env remains ignored.",
  );
}

main();
