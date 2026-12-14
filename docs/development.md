# Pick up and hand off a ticket

1. Follow [AGENTS.md](../AGENTS.md). Use the project status and native blockers
   together. A `ready-for-agent` label describes scope, not availability.
2. Check the predecessor's delivered artifact and revision. For FND-01, use
   the maintainer-provided source inventory. If unavailable, request the two
   authorized inputs. Never guess a baseline or publish private identifiers.
3. Use an issue branch from the current base. Set the task to In progress
   only when starting authorized work. Use Blocked for unexpected obstacles
   and name the condition required to resume.
4. Reuse existing tools before adding dependencies. Demonstrate the failure
   on a synthetic control and verify the smallest change that resolves it.
   Before FND-02 lands there is no product runtime to install. Use the approved
   source checkout for baseline comparisons only.
5. Open a PR with the issue, behavior change, checks and limitations. Move it
   to In review. Require independent review of the exact revision and relevant
   CI. Missing checks mean unverified. Do not push directly to main.
6. Record the merged revision or reviewed research result, reproducible checks,
   remaining gaps and the next consumer in the issue. Close only after acceptance.
   Recheck every successor's full blocker list before moving it to Ready.

Optional contributor tools can help with browser automation, visual regression,
skill evaluation and code review. A personal installation does not establish
that a contributor can install them. Document provenance and permissions before
adopting any tool. Keep developer tools out of the runtime package.

Use human review for visual checkpoints, significant architecture changes,
migration approval and release. A merged change does not authorize publication.
