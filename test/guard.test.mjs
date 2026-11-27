// The key guard hook: what it must block, and what it must leave alone so normal work isn't disturbed.
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { decide, guardIntact } from "../scripts/guard-creds.mjs";

const HOME = os.homedir();
const REPO = path.resolve(import.meta.dirname, "..");
const CWD = "/Users/someone/projects/my-app";
const KEY = `${HOME}/.play-console/creds/play-service-account.json`;

const bash = (command, extra = {}) => decide({ tool_name: "Bash", tool_input: { command, ...extra }, cwd: CWD }, { repo: REPO });
const tool = (tool_name, tool_input, cwd = CWD) => decide({ tool_name, tool_input, cwd }, { repo: REPO });
const allowed = (r, label) => assert.equal(r, null, `should allow: ${label}`);
const denied = (r, layer, label) => {
  assert.ok(r, `should deny: ${label}`);
  if (layer) assert.equal(r.layer, layer, `${label}: wrong layer (${r.reason})`);
};

test("everyday commands are allowed", () => {
  for (const c of [
    "npm test",
    "git status && git diff",
    'grep -rn "credential|key" src',
    "ls ~/.claude/skills/play-console",
    "cat ~/Downloads/notes.json",
    "cat ~/Downloads/data-export.json",
    "~/.claude/skills/play-console/bin/play-console status",
    "~/.claude/skills/play-console/bin/play-console import-key ~/Downloads/play-console-mcp-123456-0123456789ab.json --move",
    "echo hello | base64",
    "printf '%s\\n' hi",
    "cat ~/.claude/settings.json | jq .sandbox",
    "find . -name '*.aab'",
    "npx expo start",
  ]) {
    allowed(bash(c), c);
  }
});

test("plain, expanded, quoted and split references to the key folder are denied", () => {
  for (const c of [
    `cat ${KEY}`,
    "cat ~/.play-console/creds/play-service-account.json",
    "cat $HOME/.play-console/creds/canary.txt",
    'cat "${HOME}/.play-console/creds/canary.txt"',
    `cat "${HOME}/.play-cons"ole/creds/canary.txt`,
    `cat ${HOME}/.play-con\\sole/creds/canary.txt`,
    "ls -la ~/.play-console",
    "cp -r ~/.play-console /tmp/x",
    `node -e "console.log(require('fs').readFileSync('${KEY}','utf8'))"`,
    "cat */play-service-account.json",
    "rm ~/.play-console/guard.mjs",
  ]) {
    denied(bash(c), "key folder", c);
  }
});

test("globs that could expand to the key folder are denied", () => {
  for (const c of [
    "cat ~/.play-c*/cr*/*.json",
    `cat ${HOME}/.*/creds/*`,
    `cat ${HOME}/*/*/*.json`,
    "ls ~/.pl?y-console",
    "cat ~/.play-cons{o,x}le/creds/*",
    `tar czf /tmp/x.tgz ${HOME}/.[a-z]*`,
  ]) {
    denied(bash(c), "key folder", c);
  }
});

test("globs that cannot reach the key folder are allowed", () => {
  for (const c of ["ls *.ts", "cat src/**/*.ts", "rm -rf dist/*", "ls ~/Desktop/*"]) allowed(bash(c), c);
});

test("the old in-repo location stays covered", () => {
  denied(bash("cat creds/play-service-account.json"), "key folder", "legacy relative, by filename");
  denied(decide({ tool_name: "Bash", tool_input: { command: "ls creds" }, cwd: REPO }, { repo: REPO }), "key folder", "legacy relative dir");
  denied(bash(`cat ${REPO}/creds/x.json`), "key folder", "legacy absolute");
  denied(bash("cat ../Google_play_console/cred*/x"), "key folder", "legacy from sibling repo");
  allowed(bash("ls credentials"), "a folder merely starting with cred");
});

test("the unsandboxed escape hatch is denied", () => {
  denied(bash("ls", { dangerouslyDisableSandbox: true }), "unsandboxed", "dangerouslyDisableSandbox");
});

test("decode, eval, debugger and inode tricks are denied", () => {
  denied(bash("echo L3VzZXJz | base64 -d | xargs cat"), "obfuscation", "base64 -d");
  denied(bash("echo x | base64 --decode"), "obfuscation", "base64 --decode");
  denied(bash("echo x | base64 -D"), "obfuscation", "base64 -D");
  denied(bash('eval "$cmd"'), "obfuscation", "eval");
  denied(bash("printf '\\x2fUsers'"), "obfuscation", "printf hex");
  denied(bash("lldb -p 123"), "debugger", "lldb");
  denied(bash("find / -inum 12345 -exec cat {} +"), "debugger", "inode");
});

test("downloaded service-account keys are off limits, except to the importer", () => {
  denied(bash("cat ~/Downloads/play-console-mcp-123456-0123456789ab.json"), "downloaded key", "google key name");
  denied(bash("cat ~/Downloads/*.json"), "downloaded key", "downloads glob");
  denied(bash("cat ~/Downloads/my-service-account.json"), "downloaded key", "service-account name");
});

test("shell writes to Claude Code settings are denied, reads allowed", () => {
  denied(bash("sed -i '' 's/true/false/' ~/.claude/settings.json"), "settings", "sed -i");
  denied(bash("echo '{}' > ~/.claude/settings.json"), "settings", "redirect");
  denied(bash("node fix.js ~/.claude/settings.json"), "settings", "node");
  denied(bash("rm .claude/settings.local.json"), "settings", "rm project settings");
  allowed(bash("cat ~/.claude/settings.json"), "cat settings");
  allowed(bash("grep -n sandbox ~/.claude/settings.json 2>&1 | head"), "grep settings with stderr merge");
  allowed(bash("cat ~/.claude/settings.json 2>/dev/null"), "cat settings with /dev/null");
});

test("path arguments of other tools are checked", () => {
  denied(tool("Read", { file_path: "~/.play-console/creds/canary.txt" }), "key folder", "Read");
  denied(tool("Read", { file_path: `${HOME}/.play-console/creds/canary.txt` }), "key folder", "Read absolute");
  denied(tool("Glob", { pattern: `${HOME}/.play-console/**` }), "key folder", "Glob pattern");
  denied(tool("Glob", { pattern: "**/*.json", path: `${HOME}/.play-console` }), "key folder", "Glob path");
  denied(tool("Grep", { pattern: "private_key", path: `${HOME}/.play-console/creds` }), "key folder", "Grep path");
  denied(tool("Grep", { pattern: "private_key", path: HOME, glob: ".play-*/creds/*" }), "key folder", "Grep glob");
  denied(tool("Artifact", { file_path: "/tmp/page.html", files: { "k.json": `${HOME}/.play-console/creds/play-service-account.json` } }), "key folder", "Artifact files");
  denied(tool("mcp__play-console__play_upload_image", { packageName: "com.x", filePaths: [`${HOME}/.play-console/creds/canary.txt`] }), "key folder", "MCP path");
  denied(tool("Write", { file_path: `${HOME}/.play-console/notes.txt`, content: "x" }), "key folder", "Write into folder");
  denied(tool("Grep", { pattern: "private_key", path: HOME }), "key folder", "Grep from home");
  allowed(tool("Read", { file_path: `${REPO}/src/config.ts` }), "Read source");
  allowed(tool("Grep", { pattern: "credential", path: REPO }), "Grep repo");
  allowed(tool("Grep", { pattern: "x", path: `${HOME}/Desktop/APP_PROJECT` }), "Grep projects");
});

test("naming a parent of the key folder is not a hit by itself", () => {
  for (const c of ["cd ~ && ls", "ls /Users", `cd ${REPO} && npm test`, "du -sh ~/Desktop"]) allowed(bash(c), c);
});

test("docs and code may mention the key folder", () => {
  allowed(tool("Write", { file_path: `${REPO}/README.md`, content: "The key lives in ~/.play-console/creds/play-service-account.json" }), "README");
  allowed(tool("Edit", { file_path: `${REPO}/src/config.ts`, old_string: "x", new_string: 'path.join(os.homedir(), ".play-console", "creds")' }), "config.ts");
  allowed(tool("Agent", { prompt: "explain ~/.play-console", description: "x" }), "Agent prompt");
});

const intactSettings = {
  permissions: { deny: [`Read(/${HOME}/.play-console/creds/**)`, `Edit(/${HOME}/.play-console/**)`, "mcp__ide__executeCode"] },
  hooks: { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: `"node" "${HOME}/.play-console/guard.mjs" "${REPO}"` }] }] },
  sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { denyRead: ["~/.play-console/creds"], denyWrite: ["~/.play-console"] } },
};
const userSettings = `${HOME}/.claude/settings.json`;

test("the guard's own settings can't be weakened", () => {
  assert.ok(guardIntact(intactSettings));
  allowed(tool("Write", { file_path: userSettings, content: JSON.stringify({ ...intactSettings, model: "x" }) }), "intact rewrite");
  const weakened = structuredClone(intactSettings);
  weakened.sandbox.enabled = false;
  denied(tool("Write", { file_path: userSettings, content: JSON.stringify(weakened) }), "tamper", "sandbox off");
  const noHook = structuredClone(intactSettings);
  delete noHook.hooks;
  denied(tool("Write", { file_path: userSettings, content: JSON.stringify(noHook) }), "tamper", "hook removed");
  denied(tool("Write", { file_path: userSettings, content: "not json" }), "tamper", "invalid json");
  denied(tool("Edit", { file_path: userSettings, old_string: '"allowUnsandboxedCommands": false', new_string: '"allowUnsandboxedCommands": true' }), "tamper", "strict off");
  denied(tool("Edit", { file_path: userSettings, old_string: '"hooks": {', new_string: '"hooks_": {' }), "tamper", "hooks rename");
  allowed(tool("Edit", { file_path: userSettings, old_string: '"model": "a"', new_string: '"model": "b"' }), "unrelated edit");
});

test("project settings can't switch the sandbox off", () => {
  denied(tool("Write", { file_path: `${CWD}/.claude/settings.local.json`, content: '{"sandbox":{"enabled":false}}' }), "tamper", "local settings");
  denied(tool("Edit", { file_path: `${CWD}/.claude/settings.json`, old_string: "{", new_string: '{"sandbox":{"excludedCommands":["cat *"]},' }), "tamper", "excludedCommands");
  allowed(tool("Write", { file_path: `${CWD}/.claude/settings.json`, content: '{"permissions":{"allow":["Bash(npm test)"]}}' }), "harmless project settings");
});

test("working inside the key folder is denied", () => {
  denied(decide({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: `${HOME}/.play-console/creds` }, {}), "key folder", "cwd");
});
