# Phase 7a — SQLite to PostgreSQL migration tool

Run against a copy, never the live file:

```bash
node scripts/migrate_sqlite_to_pg.js --source test/fixtures/foodflow_fixture.db --dry-run
node scripts/migrate_sqlite_to_pg.js --source <copy.db> --target postgresql://user:pass@host:5432/newdb
```

- The target must be an empty database. The source is opened read-only and its integrity is checked first.
- All tables are copied in one transaction. A failure rolls everything back.
- After the copy, each table is read back from PostgreSQL and compared by row count and digest.
- Foreign keys and CHECK constraints are listed as deferred; they are added in 7b after orphan checks.
- The live server still uses SQLite (`DB_ENGINE=sqlite`). Switching engines is a later, approved step.
