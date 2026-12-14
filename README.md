# RPA Social Automation V3

**PAUSED — WAITING FOR SHARED NATIVE AGENT**

RPA Creator V3 is an Electron app for authoring and testing browser automation. It keeps Sites, Actions, Scripts, knowledge, versions and run evidence local. Its authoring workflow is Agent-first and DOM-first. The Agent handles research, draft authoring and test preparation. The Owner supplies the goal, watches actual tool activity, approves sensitive steps and accepts results. The design target is 90% Agent work and 10% Owner work.

## What V3 preserves

- **Local-first authoring.** Site Management owns the local catalog. Site Research exposes Discovery, scoped inspection, Highlight and the versioned Global DOM Map. Script Creator exposes Steps, variables, test and version history for review or advanced editing.
- **DOM-first execution.** DOM Targets bind to live scoped observations and expected conditions. Automation and Collection share Site Knowledge. Runtime DOM Maps pin the observations needed during execution, and the Run Ledger tracks outcomes.
- **Agent Workspace.** Chat, Embedded Browser, Provider Settings, real MCP Activity Timeline, confirmation, Pause/Resume and Stop. Mock ACP exercises the scoped Creator Authoring MCP endpoint. The native provider security gates stay active.

## Build and run

Use a supported Node.js release for the versions in package-lock.json. The QA checkpoint uses Node.js 24 and Electron 44.9.0. In PowerShell from the repository root:

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd start
```

For focused regression tests and Mock ACP smoke:

```powershell
node --import tsx --test tests/native-agent-foundation.test.ts tests/collector-browser-host.test.ts tests/embedded-browser-observe.test.ts
node scripts/native-agent-smoke.mjs .\node_modules\electron\dist\electron.exe
```

The smoke script creates an isolated Creator QA profile and serves a synthetic Threads fixture on loopback. It exercises model discovery, authoring, confirmation, tool scope, Pause/Resume, and Stop during confirmation. To run a Mock ACP workspace interactively, build and launch Electron with `--qa-profile=<new-test-profile> --native-agent-mock` and select a local synthetic Site. Developer profiles and runtime output live under ignored local paths.

The standalone Windows Codex canary checks native filesystem isolation using synthetic data and a temporary profile. It requires a Codex CLI with MXC support.

```powershell
node tools/codex-mxc-canary.mjs (Get-Command codex).Source
```

## Architecture

Electron main owns the local catalog, browser view, authoring tool permissions and local test lifecycle. The renderer hosts the Agent Workspace, Site Research, Script Creator and Test Lab. The existing engine resolves DOM Targets, verifies conditions and runs Automation and Collection. The Mock ACP proxy connects to an ephemeral loopback MCP listener scoped to the selected Site, Script and run. Activity uses actual tool calls and results. Runtime profiles and evidence stay local.

## Accepted checkpoints

| Checkpoint | Evidence in this history |
| --- | --- |
| Local-first Site / Action / Script | Offline local catalog and authoring |
| Knowledge and DOM-first authoring | Global DOM Map, Discovery and Highlight, scoped Targets, Automation and Collection |
| Runtime and UX | Runtime DOM Map, version/history, Run Ledger, and Creator V3 navigation |
| Agent Workspace and Mock ACP | Read-only Threads synthetic Action ran through Creator Electron to VERIFIED |
| Codex MXC Canary | Native filesystem positive and negative controls passed with the restricted profile. Real ACP model tool isolation remains unverified. |

The standalone repository retains the ordered V3 checkpoint history. Git object IDs were recalculated in the independent copy after excluding legacy runtime captures and session artifacts. Original worktrees and Git refs are kept locally. The Knowledge Base records the checkpoint mapping.

## Known issues and deferred work

- Full-repository tests have known baseline failures. Some legacy visual tests require local artifacts excluded from this repository. Typecheck also has inherited test errors.
- Antigravity, Codex and OpenCode are SECURITY_BLOCKED. Claude Code is POLICY_BLOCKED. Mock ACP acceptance covers the Creator integration, while real provider acceptance remains pending.
- Standalone Native Provider development in RPA is paused. After SEO-OPS Desktop Agent stabilizes, the Owner plans to extract a shared Native Agent desktop app for SEO-OPS, RPA V3 and ZYVAVU CMS. RPA V3 will connect through Local Gateway and MCP. The current Agent Workspace, Mock ACP and Activity Timeline remain available for reference and reuse.
- Resume from tag `v3.0-alpha.1` after the Owner approves the shared Agent contract. Review Site and Script scopes, privileges, and Run ID correlation before enabling real provider execution.
