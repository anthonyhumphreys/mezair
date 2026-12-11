---
target: Design review across the app
total_score: 23
max_score: 40
na_heuristics:
p0_count: 0
p1_count: 3
target_identity: "file:src/renderer/App.tsx"
target_fingerprint: "sha256:877095c3522837705e7f0b2a6af3bd7be7bb1c33c474bbca5c9a8d3f2110c2c9"
target_path: src/renderer/App.tsx
timestamp: 2026-12-11T22-40-15Z
slug: src-renderer-app-tsx
closed: true
---
# Mezair Desktop beta design review

Two independent reviewers assessed the interface and implementation. The workbench feels specific to Mezair in Chat. At 1024×700 the composer retains the workspace, model and access controls. Presets, direct links and recovery acknowledgement are worth preserving. The setup experience loses that clarity when deciding where code runs and who can see it.

| Heuristic | Score | Evidence |
|---|---:|---|
| System status | 2 | Unnamed connection and failure |
| Familiar language | 2 | Unrelated controls use Cloud or agent |
| Control | 3 | Optional setup, Escape closes the wrong layer |
| Consistency | 2 | Inconsistent provider names |
| Error prevention | 3 | Explicit saves and recovery acknowledgement |
| Recognition | 2 | Run on and Mezair Cloud Agents missing from search |
| Efficiency | 3 | Simple presets, shortcuts and direct links |
| Visual clarity | 2 | Nested panels and duplicate empty states |
| Recovery | 2 | Fix loses the reason |
| Guidance | 2 | Boundaries explained after the decision |
| Total | 23/40 | Acceptable |

The detector found 17 issues across eight screens, including seven nested panels in Cloud settings. It found 11 more across 335 source files. The IBM Plex warnings and quotation marker are intentional. Check small chart text, finding stripes, awkward wrapping and repeated panels against the product guide.

## Priority issues

- **P1** Clarify execution location. Separate destinations of this chat from independently billed provider agents. State the operator, limits and setup requirements before submitting. Use clarify.
- **P1** Name the local vault step and distinguish Sync recovery and device approval. Current submit button falls below the 1024×700 viewport. Use onboard.
- **P1** Put connection readiness above model presets. Name failures and separate permission from sign-in status. Use distill.
- **P2** One Escape must close the visible modal and return focus. Keep active Settings tab visible at minimum size. Use harden.
- **P2** Resolve contradictory activity summaries, preserve module names and give quiet workspaces useful next steps. Use layout.

A first-time user faces a passphrase during Sign in. A keyboard user loses focus on exiting the cloud dialog. A returning user can scroll past a full page of presets to reach a broken connection. Repositories also asks for a choice where there is one repository and displays incorrect singular counts.

Can someone predict who operates and pays for the next task at the point of selection? Can a local-only user start work without learning how device recovery works?

## Follow-up verification

Closed after checking the built Desktop app with a disposable profile.
The original score above describes the baseline. No second score was inferred.

- Reviewed the destination and explicit consent in Chat setup. Escape closed the provider dialog and returned focus to Chat setup. Adding a completed result left the composed message unsent.
- At 720 × 520 and 1024 × 700, the device vault step, both password inputs and the action fit in the viewport. Confirmed that Sync recovery and job authorization remain separate.
- Checked light and dark themes, keyboard access with ten workspaces, direct links to credentials and search for “Run on”. A pending Azure key stayed local to the form until discarded.
- Checked Home, Workspace and Repositories with a single indexed repository and a recent commit. The workspace update is labelled as a commit and opening Repositories shows its detail.
