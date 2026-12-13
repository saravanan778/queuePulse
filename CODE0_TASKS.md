# Code0 handoff

Open this folder in VS Code and give the Frigga Cloud Code0 extension one task at a time.

> Read README.md and CODE0_TASKS.md. Implement task 1 only. Run the listed checks and summarize what changed so I can verify it independently.

For subsequent tasks, use the same prompt with task 2 or task 3.

## Task 1. Daily report CSV export

Add an admin-only CSV endpoint and an Export CSV action on the Reports screen. Reuse the report date and department validation and calculation so the numbers match the selected view. Set the CSV content type and a safe download filename. Check a department-specific report, a date with zero records and a non-admin request. Confirm that the downloaded totals match the JSON summary.

## Task 2. Audit log filters and pagination

Extend the activity API and screen with filters for department, date and token number, plus stable pagination. Decide how transfer events should match both their original and destination department and document the behavior. Verify filtered results, an empty result, and page boundaries when multiple events have the same timestamp. Check that the API remains admin-only.

## Task 3. Queue call concurrency regression test

Use the Node test runner or an equivalent existing workflow. Run against an explicitly configured isolated MongoDB database. Start with two waiting tickets. Send simultaneous requests to two different rooms and assert distinct tickets in first-come order across the two results. Separately send simultaneous requests to the same room and confirm that at most one active ticket is assigned. Verify the resulting database state and document the test command.

## Assessment evidence

After completing each task, record the actual prompt or topic, what Code0 contributed, the checks you performed yourself and the final result. Include three to five genuine activities in the submission README.
