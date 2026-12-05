'use strict';

/**
 * Baseline: the schema as built by the start-up code on main c25d3bd (Phase 0 audit). Nothing to change;
 * recording it gives every database a first entry in schema_migrations, and its run proves the backup gate.
 */
module.exports = {
  id: '001_baseline',
  description: 'Phase 1 baseline: schema built by start-up code as of the Phase 0 audit (no change)',
  up() { /* no schema change */ }
};
