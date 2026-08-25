CREATE TABLE fed_endpoint_health (
  source_id TEXT NOT NULL,
  scope_key TEXT NOT NULL
    CHECK (scope_key IN ('press_monetary', 'press_bcreg', 'press_other',
                         'speeches', 'testimony', 'fomc_calendar')),
  health_status TEXT NOT NULL
    CHECK (health_status IN ('healthy', 'degraded', 'unhealthy', 'paused', 'disabled')),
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

CREATE TABLE fed_discovery_receipts (
  receipt_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  artifact_external_key TEXT NOT NULL
    CHECK (artifact_external_key GLOB 'fed:*'),
  identity_basis TEXT NOT NULL
    CHECK (identity_basis IN ('official_identifier', 'fomc_meeting_artifact',
                              'canonical_url_fallback')),
  identity_resolution_version TEXT NOT NULL CHECK (length(identity_resolution_version) > 0),
  identity_resolution_fingerprint TEXT NOT NULL CHECK (length(identity_resolution_fingerprint) > 0),
  first_observed_at TEXT NOT NULL
    CHECK (first_observed_at = strftime('%Y-%m-%dT%H:%M:%fZ', first_observed_at)),
  UNIQUE (source_id, artifact_external_key)
) STRICT;

CREATE TRIGGER fed_discovery_receipts_first_observed_never_later
BEFORE UPDATE OF first_observed_at ON fed_discovery_receipts
WHEN NEW.first_observed_at > OLD.first_observed_at
BEGIN
  SELECT RAISE(ABORT, 'first_observed_at cannot move later');
END;

CREATE TRIGGER fed_discovery_receipts_identity_immutable
BEFORE UPDATE OF receipt_id, source_id, artifact_external_key, identity_basis,
                 identity_resolution_version, identity_resolution_fingerprint
ON fed_discovery_receipts
WHEN NEW.receipt_id IS NOT OLD.receipt_id
  OR NEW.source_id IS NOT OLD.source_id
  OR NEW.artifact_external_key IS NOT OLD.artifact_external_key
  OR NEW.identity_basis IS NOT OLD.identity_basis
  OR NEW.identity_resolution_version IS NOT OLD.identity_resolution_version
  OR NEW.identity_resolution_fingerprint IS NOT OLD.identity_resolution_fingerprint
BEGIN
  SELECT RAISE(ABORT, 'resolved discovery receipt identity is immutable');
END;

CREATE TABLE fed_artifact_ledger (
  source_id TEXT NOT NULL,
  artifact_external_key TEXT NOT NULL,
  latest_outcome TEXT NOT NULL
    CHECK (latest_outcome IN ('accepted', 'unchanged', 'versioned',
                              'filtered_other_announcement', 'quarantined')),
  source_item_id TEXT REFERENCES source_items(source_item_id) ON DELETE RESTRICT,
  content_fingerprint TEXT NOT NULL,
  ruleset_fingerprint TEXT,
  first_observed_at TEXT NOT NULL,
  last_observed_at TEXT NOT NULL,
  PRIMARY KEY (source_id, artifact_external_key),
  FOREIGN KEY (source_id, artifact_external_key)
    REFERENCES fed_discovery_receipts(source_id, artifact_external_key)
    ON DELETE RESTRICT,
  CHECK (last_observed_at >= first_observed_at),
  CHECK (
    (latest_outcome IN ('accepted', 'unchanged', 'versioned') AND source_item_id IS NOT NULL)
    OR latest_outcome IN ('filtered_other_announcement', 'quarantined')
  )
) WITHOUT ROWID, STRICT;

CREATE TABLE fed_artifact_metadata (
  fed_artifact_metadata_id TEXT PRIMARY KEY NOT NULL,
  source_item_version_id TEXT NOT NULL UNIQUE
    REFERENCES source_item_versions(source_item_version_id) ON DELETE RESTRICT,
  source_id TEXT NOT NULL,
  artifact_external_key TEXT NOT NULL,
  identity_basis TEXT NOT NULL
    CHECK (identity_basis IN ('official_identifier', 'fomc_meeting_artifact',
                              'canonical_url_fallback')),
  identity_resolution_version TEXT NOT NULL,
  identity_resolution_fingerprint TEXT NOT NULL,
  official_identifier_namespace TEXT,
  official_identifier_value TEXT,
  official_identifier_origin TEXT,
  official_identifier_policy_version TEXT,
  artifact_type TEXT NOT NULL
    CHECK (artifact_type IN ('statement', 'implementation_note',
                             'summary_of_economic_projections', 'minutes',
                             'press_conference', 'monetary_policy_strategy',
                             'monetary_policy_release', 'banking_regulatory_policy',
                             'other_announcement', 'speech', 'testimony')),
  meeting_key TEXT,
  meeting_start_date TEXT,
  meeting_end_date TEXT,
  meeting_type TEXT,
  official_artifact_discriminator TEXT,
  meeting_metadata_origin TEXT,
  official_category TEXT,
  publication_evidence TEXT NOT NULL CHECK (json_valid(publication_evidence)),
  update_evidence TEXT NOT NULL CHECK (json_valid(update_evidence)),
  raw_metadata_references TEXT NOT NULL CHECK (json_valid(raw_metadata_references)),
  delivery_endpoint_id TEXT NOT NULL,
  discovery_strategy TEXT NOT NULL,
  connector_version TEXT NOT NULL,
  rights_policy_snapshot_id TEXT NOT NULL,
  FOREIGN KEY (source_id, artifact_external_key)
    REFERENCES fed_discovery_receipts(source_id, artifact_external_key)
    ON DELETE RESTRICT,
  CHECK (
    (official_identifier_namespace IS NULL AND official_identifier_value IS NULL
      AND official_identifier_origin IS NULL AND official_identifier_policy_version IS NULL)
    OR
    (official_identifier_namespace IS NOT NULL AND official_identifier_value IS NOT NULL
      AND official_identifier_origin IS NOT NULL AND official_identifier_policy_version IS NOT NULL)
  ),
  CHECK (
    (meeting_key IS NULL AND meeting_start_date IS NULL AND meeting_end_date IS NULL
      AND meeting_type IS NULL AND official_artifact_discriminator IS NULL
      AND meeting_metadata_origin IS NULL)
    OR
    (meeting_key IS NOT NULL AND meeting_start_date IS NOT NULL
      AND meeting_end_date IS NOT NULL AND meeting_metadata_origin IS NOT NULL
      AND meeting_end_date >= meeting_start_date)
  )
) STRICT;

CREATE TABLE fed_artifact_representations (
  representation_id TEXT PRIMARY KEY NOT NULL,
  source_item_version_id TEXT NOT NULL
    REFERENCES source_item_versions(source_item_version_id) ON DELETE RESTRICT,
  official_url TEXT NOT NULL
    CHECK (official_url GLOB 'https://www.federalreserve.gov/*'),
  format TEXT NOT NULL CHECK (format IN ('html', 'pdf', 'video', 'audio', 'other')),
  media_type TEXT,
  representation_role TEXT NOT NULL CHECK (representation_role IN ('primary', 'alternate')),
  relationship_origin TEXT NOT NULL CHECK (length(relationship_origin) > 0),
  discovered_via TEXT NOT NULL CHECK (discovered_via IN ('rss', 'fomc_calendar', 'artifact_page')),
  retrieval_policy TEXT NOT NULL CHECK (retrieval_policy IN ('metadata_html_only', 'reference_only')),
  UNIQUE (source_item_version_id, official_url)
) STRICT;

CREATE TABLE fed_filter_decisions (
  filter_decision_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  artifact_external_key TEXT NOT NULL,
  scope_key TEXT NOT NULL CHECK (scope_key = 'press_other'),
  official_url TEXT NOT NULL CHECK (length(official_url) > 0),
  publication_evidence TEXT CHECK (publication_evidence IS NULL OR json_valid(publication_evidence)),
  identity_evidence TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(identity_evidence)),
  filter_reason TEXT NOT NULL CHECK (length(filter_reason) > 0),
  ruleset_version TEXT NOT NULL CHECK (length(ruleset_version) > 0),
  ruleset_fingerprint TEXT NOT NULL CHECK (length(ruleset_fingerprint) > 0),
  configuration_fingerprint TEXT NOT NULL CHECK (length(configuration_fingerprint) > 0),
  raw_metadata_reference TEXT NOT NULL CHECK (length(raw_metadata_reference) > 0),
  first_observed_at TEXT NOT NULL,
  last_observed_at TEXT NOT NULL,
  replay_state TEXT NOT NULL
    CHECK (replay_state IN ('available', 'in_progress', 'resolved', 'blocked')),
  FOREIGN KEY (source_id, artifact_external_key)
    REFERENCES fed_discovery_receipts(source_id, artifact_external_key)
    ON DELETE RESTRICT,
  CHECK (last_observed_at >= first_observed_at),
  UNIQUE (source_id, artifact_external_key, ruleset_fingerprint,
          configuration_fingerprint)
) STRICT;

CREATE INDEX fed_endpoint_health_due
  ON fed_endpoint_health(source_id, health_status, next_due_at);
CREATE INDEX fed_artifact_ledger_source_item
  ON fed_artifact_ledger(source_item_id);
CREATE INDEX fed_artifact_metadata_artifact
  ON fed_artifact_metadata(source_id, artifact_external_key);
CREATE INDEX fed_filter_decisions_replay
  ON fed_filter_decisions(replay_state, last_observed_at);
