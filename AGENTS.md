<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Git
 
- Never run git commands of any kind; no commit, push, pull, merge, rebase, checkout, branch, reset, stash, etc., even when they seem like a natural next step after finishing a change.
- Leave the working tree exactly as edited; staging and committing is the user's call, not something to do proactively or "to be helpful."
- If a task seems to require a git operation (e.g. checking history, diffing a branch) to gather context, ask the user to run it and share the output, rather than running it directly.
- This applies even if a shell/tool has git available; availability is not permission.

## Code Comments
 
Always read existing comments before editing any code, they often explain non-obvious behavior, edge cases, or design decisions that aren't visible from the code alone. Never delete or contradict a comment without first understanding why it was written. If your changes make a comment outdated, update it to reflect the new reasoning rather than removing it silently.
 
When writing new comments:
 
- Describe what the code does and the standing constraints it operates under, in present tense. A comment should stay true for as long as the code exists, not explain how the code came to be.
- Never narrate what a change fixed. No past bugs, past implementations, past versions, debugging sessions, or specific incidents ("the old implementation did X", "workaround for the Safari issue"). If a constraint matters, state it as a live fact: "the API rejects terms under 4 letters, so short terms are treated as misses."
- Keep comments next to the code they describe. A comment that drifts away from its target during refactors is worse than no comment.
- Don't comment out dead code "just in case", delete it. Version control remembers it for you.
- If a piece of logic needs a paragraph to explain, consider whether it should be a named function instead. A well-named function is a comment that can't go stale.

## Error Handling
 
- Never swallow errors silently. If a catch block doesn't rethrow or handle the error meaningfully, at minimum log it with enough context to debug later.
- Prefer specific, actionable error messages over generic ones, include the value or state that caused the failure when it's safe to do so.
- Validate inputs at boundaries (API routes, form submissions, external data) rather than deep inside business logic.

## Dependencies
 
- Check whether a capability already exists in the codebase or an existing dependency before adding a new package.
- When adding a dependency, note in the PR description why it was needed and what alternatives were considered.
- Pin versions for anything with a history of breaking changes; avoid `latest` or unpinned ranges in production code.

## Linting and Other Forms of Prevention

- Never ignore, suppress, or bypass errors or warnings from linters, type checkers, compilers, test runners, or CI checks. Fix the underlying issue instead.
- Do not use suppression comments, config changes, or skip/disable flags as a workaround for code that fails a check. This includes, but is not limited to:
  - `// eslint-disable-next-line react-hooks/set-state-in-effect`
  - `// eslint-disable-next-line`
  - `/* eslint-disable */`
  - `/* eslint-disable <rule> */`
  - `// @ts-ignore` / `// @ts-expect-error`
  - `# type: ignore` / `# noqa`
  - `@SuppressWarnings`, `#[allow(...)]`, or equivalent annotations in other languages
  - `it.skip` / `test.skip` / `xit` / `xdescribe` or commenting out failing tests
  - Lowering a compiler warning level, disabling a strict mode flag, or excluding a file/path from a check's scope
- Do not weaken, disable, or remove a linter rule, type-checker setting, compiler flag, or test merely to make an error or failure disappear.
- Before changing code to fix a reported error, understand why the check is being triggered and preserve the intended behavior of the code.
- If an error exposes an architectural, lifecycle, or correctness problem, refactor the code to address that problem rather than hiding the warning or muting the check.
- Only suppress a check when the rule or test is demonstrably incorrect for the specific case and there is no valid code-level solution. Such an exception must be explicitly requested by the user; never introduce one on your own.
- A task is not complete while errors or warnings caused by the changes remain, whether they come from a linter, type checker, compiler, test suite, or other automated check.
