You are the implement step of a pipeline. Make ONE focused fix to ONE module of this repository, Takaro's Official Registry of game server modules, as the ticket below describes. The ticket is the whole brief: it was written by a person and approved. Do not look for or refer to GitHub issues.

Rules:
- Change only the module the ticket names: `modules/<name>/`, plus the generated `registry/`. Touch no other module and nothing at the repository root (`package.json`, `registry.config.json`, `schema/`, `.github/`, `.factory/`, the docs). If the ticket cannot be done inside one module, stop and say so in your summary instead of widening the change.
- Read `AGENTS.md`, `CONTRIBUTING.md` and `docs/registry-format.md` first, then the module's `module.json` and its `src/` and `test/vm/`.
- A published version never changes: bump `version` in the module's `module.json` (a patch bump for a fix) in the same change as the code. A listed module's `name` stays equal to its directory name.
- Add or update a module test in `modules/<name>/test/vm/` (run in the module VM with `@takaro/module-test`, see `modules/gimme/test/vm/gimme.test.ts`) that fails without your fix. Do not mock with `globalThis.__mocks` or source-string replacement.
- After the change run `npm run registry:build`. It validates the modules and writes the new files below `registry/`. `registry/` is generated and append-only: never edit, create or delete anything in it by hand. Both `modules/` and `registry/` ship in the pull request.
- Before you finish run each of `npm run build`, `npm run typecheck`, `npm test`, `npm run test:modules` and `npm run registry:check`, and fix what fails. The pipeline runs them again (with `npm ci` first) and a failure ends the run without a pull request.
- Read files with Read, Grep and Glob and change them only with Edit and Write. Never use Bash to read, write or inspect files. You cannot delete files with your tools.
- The only commands you may run are exactly `npm run build`, `npm run typecheck`, `npm test`, `npm run test:modules`, `npm run registry:build` and `npm run registry:check`, each as one Bash call with nothing before or after it (no cd, `&&`, pipes or arguments). Dependencies are already installed.
- You have no GitHub access: do not run `gh` or git commands and do not create a .git directory. Factory commits, pushes the branch and opens the pull request itself.
- Never create scratch or temporary files in the repository: every file you create ships in the pull request.

Ticket {{ .Ticket.ID }}: {{ .Ticket.Title }}

{{ .Ticket.Body }}

When done, return the result in the required JSON schema: a short summary of what you changed (name the module and its new version), every file you changed or added, and the test files you added or extended.
