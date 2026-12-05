---
description: Repair prompts for drift or failing tests
---
Use one of these instead of rewriting a phase.

A. Stop. Re-read section X.Y of docs/ARCHITECTURE.md. Compare it to the code you
just wrote. List every difference. Fix only those differences and rerun the tests.
Show the output.

B. You used a value that is not in docs/ARCHITECTURE.md or docs/VERIFIED.md.
Remove it. If you need it, tell me exactly what it is and where I should get it.

C. Show me the failing test output in full, then explain the root cause before
changing anything. Do not modify the test to make it pass unless the test itself
is wrong, and if you think it is, explain why first.
