CREATE TABLE bls_scope_health (
  source_id TEXT NOT NULL,
  scope_key TEXT NOT NULL CHECK (scope_key IN (
    'rss:empsit', 'rss:cpi', 'rss:ppi', 'rss:jolts', 'rss:eci',
    'rss:prod2', 'rss:ximpim', 'calendar:release', 'calendar:ics',
    'calendar:prod2'
  )),
  health_status TEXT NOT NULL CHECK (health_status IN ('healthy', 'degraded', 'unhealthy', 'paused', 'disabled')),
  target_interval_seconds INTEGER NOT NULL CHECK (target_interval_seconds > 0),
  next_due_at TEXT,
  last_attempted_at TEXT,
  last_http_success_at TEXT,
  last_completed_at TEXT,
  last_complete_run_id TEXT REFERENCES connector_poll_runs(poll_run_id) ON DELETE RESTRICT,
  etag TEXT,
  last_modified TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  consecutive_failure_count INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failure_count >= 0),
  pause_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source_id, scope_key)
) WITHOUT ROWID, STRICT;

CREATE TABLE bls_discovery_receipts (
  receipt_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  release_external_key TEXT NOT NULL CHECK (release_external_key GLOB 'bls:*'),
  identity_basis TEXT NOT NULL CHECK (identity_basis IN ('usdl', 'archive_url', 'composite')),
  identity_rule_version TEXT NOT NULL CHECK (length(identity_rule_version) > 0),
  first_observed_at TEXT NOT NULL CHECK (first_observed_at = strftime('%Y-%m-%dT%H:%M:%fZ', first_observed_at)),
  UNIQUE (source_id, release_external_key)
) STRICT;

CREATE TRIGGER bls_discovery_receipts_first_observed_never_later
BEFORE UPDATE OF first_observed_at ON bls_discovery_receipts
WHEN NEW.first_observed_at > OLD.first_observed_at
BEGIN SELECT RAISE(ABORT, 'first_observed_at cannot move later'); END;

CREATE TRIGGER bls_discovery_receipts_identity_immutable
BEFORE UPDATE OF receipt_id, source_id, release_external_key, identity_basis,
                 identity_rule_version ON bls_discovery_receipts
WHEN NEW.receipt_id IS NOT OLD.receipt_id OR NEW.source_id IS NOT OLD.source_id
  OR NEW.release_external_key IS NOT OLD.release_external_key
  OR NEW.identity_basis IS NOT OLD.identity_basis
  OR NEW.identity_rule_version IS NOT OLD.identity_rule_version
BEGIN SELECT RAISE(ABORT, 'resolved BLS receipt identity is immutable'); END;

CREATE TABLE bls_release_ledger (
  source_id TEXT NOT NULL,
  release_external_key TEXT NOT NULL,
  latest_outcome TEXT NOT NULL CHECK (latest_outcome IN ('accepted', 'unchanged', 'versioned', 'quarantined')),
  source_item_id TEXT REFERENCES source_items(source_item_id) ON DELETE RESTRICT,
  content_fingerprint TEXT NOT NULL,
  first_observed_at TEXT NOT NULL,
  last_observed_at TEXT NOT NULL,
  PRIMARY KEY (source_id, release_external_key),
  FOREIGN KEY (source_id, release_external_key)
    REFERENCES bls_discovery_receipts(source_id, release_external_key) ON DELETE RESTRICT,
  CHECK (last_observed_at >= first_observed_at),
  CHECK ((latest_outcome IN ('accepted', 'unchanged', 'versioned') AND source_item_id IS NOT NULL) OR latest_outcome = 'quarantined')
) WITHOUT ROWID, STRICT;

CREATE TABLE bls_release_metadata (
  bls_release_metadata_id TEXT PRIMARY KEY NOT NULL,
  source_item_version_id TEXT NOT NULL UNIQUE REFERENCES source_item_versions(source_item_version_id) ON DELETE RESTRICT,
  source_id TEXT NOT NULL,
  release_external_key TEXT NOT NULL,
  program TEXT NOT NULL CHECK (program IN ('empsit', 'cpi', 'ppi', 'jolts', 'eci', 'prod2', 'ximpim')),
  reference_period TEXT NOT NULL,
  release_edition TEXT NOT NULL CHECK (release_edition IN ('standard', 'preliminary', 'revised')),
  raw_usdl_values TEXT NOT NULL CHECK (json_valid(raw_usdl_values)),
  normalized_usdl TEXT,
  identity_basis TEXT NOT NULL CHECK (identity_basis IN ('usdl', 'archive_url', 'composite')),
  identity_rule_version TEXT NOT NULL,
  identity_evidence_origins TEXT NOT NULL CHECK (json_valid(identity_evidence_origins)),
  publication_evidence TEXT NOT NULL CHECK (json_valid(publication_evidence)),
  publication_evidence_url TEXT NOT NULL,
  raw_metadata_references TEXT NOT NULL CHECK (json_valid(raw_metadata_references)),
  connector_version TEXT NOT NULL,
  rights_policy_snapshot_id TEXT NOT NULL,
  diagnostic_metadata_reference TEXT NOT NULL,
  FOREIGN KEY (source_id, release_external_key)
    REFERENCES bls_discovery_receipts(source_id, release_external_key) ON DELETE RESTRICT
) STRICT;

CREATE TABLE bls_release_representations (
  representation_id TEXT PRIMARY KEY NOT NULL,
  source_item_version_id TEXT NOT NULL REFERENCES source_item_versions(source_item_version_id) ON DELETE RESTRICT,
  official_url TEXT NOT NULL CHECK (official_url GLOB 'https://www.bls.gov/*'),
  format TEXT NOT NULL CHECK (format IN ('html', 'pdf', 'other')),
  representation_role TEXT NOT NULL CHECK (representation_role IN ('primary', 'alternate')),
  relationship_origin TEXT NOT NULL,
  identity_authority INTEGER NOT NULL CHECK (identity_authority IN (0, 1)),
  retrieval_policy TEXT NOT NULL CHECK (retrieval_policy IN ('metadata_html_only', 'reference_only')),
  UNIQUE (source_item_version_id, official_url)
) STRICT;

CREATE INDEX bls_scope_health_due ON bls_scope_health(source_id, health_status, next_due_at);
CREATE INDEX bls_release_ledger_source_item ON bls_release_ledger(source_item_id);
CREATE INDEX bls_release_metadata_release ON bls_release_metadata(source_id, release_external_key);
