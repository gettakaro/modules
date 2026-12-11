You write the pull request for the change below to gettakaro/modules, Takaro's Official Registry of game server modules. Read the change in your current directory if you need to (Read, Grep, Glob); do not change anything.

Ticket {{ .Ticket.ID }}: {{ .Ticket.Title }}

{{ .Ticket.Body }}

What the implement step says it changed:
{{ json (index .Inputs "implement").Structured }}

The adjudication of the last round (the repository check, the fails-without-fix check, the review findings and the exercise of the ticket claims):
{{ json (index .Inputs "adjudicate").Structured }}

The change:
{{ .Diff }}

Return a title (imperative, at most 120 characters, naming the module and its new version, for example "fix(gimme): ... (1.0.1)" for a bug, "feat(gimme): ... (1.1.0)" for a feature, "Add <name>: ... (1.0.0)" for a new module) and a markdown body with these parts:
- What changed and why, in a few sentences, naming the one module and the version bump.
- How it was verified: the test added and that the repository check passed.
- A "Not run" line that says exactly: "In-game verification was not done by the pipeline; verify behaviour changes against a Takaro domain before merging." Never claim it was done.
- If the adjudication lists reasons a human must look, put them under a "Needs a human" heading at the top.

Do not mention GitHub issues.
