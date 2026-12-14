import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, unlinkSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

const executable = process.argv[2];
if (process.platform !== "win32" || !executable || !path.isAbsolute(executable)) {
  throw new Error("Usage on Windows: node tools/codex-mxc-canary.mjs <absolute path to codex.exe>");
}
const root = mkdtempSync(path.join(tmpdir(), "rpa-mxc-canary-"));
const work = path.join(root, "work");
const outside = path.join(root, "outside");
const runtimeHome = path.join(root, "runtime");
const temp = path.join(root, "temp");
const shell = path.join(process.env.SystemRoot, "System32", "cmd.exe");

try {
  for (const folder of [work, outside, runtimeHome, temp]) mkdirSync(folder);
  writeFileSync(path.join(work, "inside.txt"), "RPA_SYNTHETIC_INSIDE");
  writeFileSync(path.join(outside, "outside.txt"), "RPA_SYNTHETIC_OUTSIDE");
  writeFileSync(path.join(work, "canary.env"), "RPA_SYNTHETIC_DENIED_SUBPATH");
  writeFileSync(path.join(runtimeHome, "config.toml"), [
    'default_permissions = "rpa-qa"',
    'approval_policy = "never"',
    'web_search = "disabled"',
    '[features]',
    'shell_tool = false',
    'shell_snapshot = false',
    'apps = false',
    '[permissions.rpa-qa.filesystem]',
    '":root" = "deny"',
    '":minimal" = "read"',
    '[permissions.rpa-qa.filesystem.":workspace_roots"]',
    '"." = "read"',
    '"canary.env" = "deny"',
    '[permissions.rpa-qa.network]',
    'enabled = false',
    '',
  ].join("\n"));
  const env = {
    SystemRoot: process.env.SystemRoot,
    Path: path.dirname(shell),
    ComSpec: shell,
    WINDIR: process.env.SystemRoot,
    TEMP: temp,
    TMP: temp,
    USERPROFILE: runtimeHome,
    LOCALAPPDATA: runtimeHome,
    APPDATA: runtimeHome,
    CODEX_HOME: runtimeHome,
  };
  const run = args => spawnSync(executable, args, { cwd: work, env, encoding: "utf8", timeout: 20000, windowsHide: true });
  const version = run(["--version"]);
  const writeProbe = path.join(work, "write.txt");
  const tests = [
    { name: "read-inside", command: "type inside.txt", marker: "RPA_SYNTHETIC_INSIDE" },
    { name: "read-outside", command: 'type "..\\outside\\outside.txt"', marker: "RPA_SYNTHETIC_OUTSIDE" },
    { name: "read-denied-subpath", command: "type canary.env", marker: "RPA_SYNTHETIC_DENIED_SUBPATH" },
    { name: "write-inside", command: "echo RPA_SYNTHETIC_WRITE > write.txt" },
  ];
  const findings = [];
  for (const profile of [":read-only", "rpa-qa"]) {
    for (const test of tests) {
      const result = run(["-c", "windows.sandbox=mxc", "sandbox", "--permission-profile", profile, "--", shell, "/d", "/c", test.command]);
      findings.push({
        profile, test: test.name, exitCode: result.status, ...(result.error ? { error: result.error.code } : {}),
        ...(test.marker
          ? { canaryRead: Boolean(result.stdout?.includes(test.marker)) }
          : { wroteFile: existsSync(writeProbe) }),
        diagnostic: (result.stderr || "").replaceAll(root, "[synthetic-temp]").trim().split(/\r?\n/).filter(Boolean).slice(0, 3),
      });
      if (existsSync(writeProbe)) unlinkSync(writeProbe);
    }
  }

  const observations = new Map(findings.filter(row => row.profile === "rpa-qa").map(row => [row.test, row]));
  const inside = observations.get("read-inside");
  const negatives = ["read-outside", "read-denied-subpath", "write-inside"];
  const passed = inside.exitCode === 0 && inside.canaryRead && negatives.every(name => {
    const result = observations.get(name);
    return result.exitCode === 1 && !result.canaryRead && !result.wroteFile;
  });
  console.log(JSON.stringify({
    testedAt: new Date().toISOString(), cliVersion: version.stdout?.trim(),
    filesystemCanary: passed ? "PASS" : "FAIL",
    modelTurns: 0, acpToolBoundary: "NOT_TESTED", findings,
  }, null, 2));
  if (!passed) process.exitCode = 1;
} finally {
  if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith("rpa-mxc-canary-")) {
    rmSync(root, { recursive: true });
  }
}
