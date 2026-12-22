# NOI integrity and recovery

## Default behaviour

The web and email paths share the parser. A new upload has no notice number until it has a complete item and page inventory. The source PDF is never an instruction. Printed items, terms and exhibit labels act as independent checks when the PDF has a text layer. Image-only forms still require visual review. An ambiguous exhibit is retained as pending, not guessed. A missing item stops the import. A blank period is not 60 days.

The Photos tab lets authorised reviewers confirm an unassigned page on an open case against the original PDF. It is not an editor for submitted work, previously assigned pairs or deadlines. Existing cases can show discrepancies without being rewritten. Report preparation checks inventory and photo pair integrity, fails on unreadable required images and does not replace a manual review of the final packet. Recording an external submission is separate.

Keep NOI_ATOMIC_PUBLISH unset until the database change is installed and verified. By default a duplicate is protected: cancel the attempt or inspect the original. The legacy merge-by-code endpoint refuses merges. The application claim and recheck are not a database uniqueness constraint, especially across concurrent writers and non-parser imports.

## Read-only backtest

Use Node 24+ in an authorised environment with the configured project URL and service role. Pass one organisation UUID explicitly. The tool reads only that organisation's records and PDFs. It does not call the AI provider, submit notices or change data. Its output is private. Never commit it, raw PDFs or signed links.

    node --env-file=.env.local tools/backtest-noi.mjs --org ORGANISATION_UUID
    node tools/backtest-noi.mjs --offline PRIVATE_SNAPSHOT_DIRECTORY

Offline mode expects replay.json with rows (one entry per violation with items, photos, orders count, submissions count, expected item count, detected photo count and pages) and history (violation audit rows), plus NOTICE-NUMBER.pdf. See live() in the tool for field mappings. Use a private directory outside the repo. An unreadable PDF yields a nonzero exit; review reported findings even on exit zero.

Look at missing items and pages first; then positive link changes, unresolved photos, legacy pairs and terms. A null proposed target means the stored description is insufficient. Do not unlink an existing item on this basis. A previous decision or a status event is not a before/after snapshot. Compare a backup or filed copy before concluding what a prior consolidation retained.

## Release and rollback

1. Run the test suite, production build and local API smoke against synthetic services. Replay read-only on a snapshot before changing extraction logic. Do not send real notices for a new model run without permission.
2. Test supabase/migrations/014_noi_integrity.sql and supabase/tests/noi_integrity.sql on a disposable database with the project schema. The test uses synthetic records and rolls back. Do not run the test script on live data.
3. A project administrator must apply migration 014 via the normal reviewed migration process. Confirm the function exists with service-role-only access, then verify the duplicate, protected, incomplete, successful archive and retry paths in staging. Only then opt in via NOI_ATOMIC_PUBLISH=true on the web and email workers together. Leave the flag off if any check fails. The advisory lock only coordinates writers using this function.
4. To disable replacement, unset the flag and redeploy. Do not revert to a destructive overwrite flow. The function can remain dormant. An archived record retains its children, PDF path and former number in parse_metadata.archived_notice. Restoration or correction requires approval and a separate audited transaction. Never rerun a submitted case in place.

The initial rollout is application-only. Check the predecessor PR before merging; coordinate the order of stacked reviews with the deployment owner. No migration, historical corrections, or backfill are implied by the app deploy.
