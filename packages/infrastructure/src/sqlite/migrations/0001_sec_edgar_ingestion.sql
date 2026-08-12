CREATE TABLE source_items (
  source_item_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  delivery_source_references TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(delivery_source_references)),
  provider_item_identifiers TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(provider_item_identifiers)),
  canonical_external_id TEXT,
  source_url TEXT NOT NULL,
  published_at TEXT,
  published_at_precision TEXT,
  published_at_timezone TEXT,
  publication_time_origin TEXT,
  updated_at TEXT,
  updated_at_precision TEXT,
  updated_at_timezone TEXT,
  updated_time_origin TEXT,
  effective_at TEXT,
  effective_at_precision TEXT,
  effective_at_timezone TEXT,
  effective_time_origin TEXT,
  first_seen_at TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  original_language TEXT,
  headline TEXT,
  headline_origin TEXT,
  excerpt TEXT,
  author TEXT,
  correction_state TEXT NOT NULL DEFAULT 'none'
    CHECK (correction_state IN ('none', 'corrected', 'retracted')),
  rights_policy_snapshot_id TEXT NOT NULL,
  content_fingerprint TEXT NOT NULL,
  canonical_url_fingerprint TEXT NOT NULL,
  processing_state TEXT NOT NULL
    CHECK (processing_state IN ('accepted', 'quarantined', 'filtered')),
  current_version_id TEXT,
  CHECK (
    (published_at IS NULL AND published_at_precision IS NULL AND published_at_timezone IS NULL AND publication_time_origin IS NULL)
    OR
    (published_at IS NOT NULL AND published_at_precision IS NOT NULL AND published_at_timezone IS NOT NULL AND publication_time_origin IS NOT NULL)
  ),
  CHECK (
    (updated_at IS NULL AND updated_at_precision IS NULL AND updated_at_timezone IS NULL AND updated_time_origin IS NULL)
    OR
    (updated_at IS NOT NULL AND updated_at_precision IS NOT NULL AND updated_at_timezone IS NOT NULL AND updated_time_origin IS NOT NULL)
  ),
  CHECK (
    (effective_at IS NULL AND effective_at_precision IS NULL AND effective_at_timezone IS NULL AND effective_time_origin IS NULL)
    OR
    (effective_at IS NOT NULL AND effective_at_precision IS NOT NULL AND effective_at_timezone IS NOT NULL AND effective_time_origin IS NOT NULL)
  )
) STRICT;

CREATE UNIQUE INDEX source_items_source_external_identity
  ON source_items(source_id, canonical_external_id)
  WHERE canonical_external_id IS NOT NULL;

CREATE TABLE source_item_versions (
  source_item_version_id TEXT PRIMARY KEY NOT NULL,
  source_item_id TEXT NOT NULL REFERENCES source_items(source_item_id) ON DELETE RESTRICT,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  created_at TEXT NOT NULL,
  published_at TEXT,
  published_at_precision TEXT,
  published_at_timezone TEXT,
  publication_time_origin TEXT,
  updated_at TEXT,
  updated_at_precision TEXT,
  updated_at_timezone TEXT,
  updated_time_origin TEXT,
  effective_at TEXT,
  effective_at_precision TEXT,
  effective_at_timezone TEXT,
  effective_time_origin TEXT,
  original_language TEXT,
  headline TEXT,
  headline_origin TEXT,
  excerpt TEXT,
  author TEXT,
  correction_state TEXT NOT NULL DEFAULT 'none'
    CHECK (correction_state IN ('none', 'corrected', 'retracted')),
  content_fingerprint TEXT NOT NULL,
  UNIQUE (source_item_id, version_number)
) STRICT;

CREATE UNIQUE INDEX source_item_versions_identity
  ON source_item_versions(source_item_version_id, source_item_id);

CREATE TRIGGER source_items_current_version_belongs_to_item_insert
BEFORE INSERT ON source_items
WHEN NEW.current_version_id IS NOT NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM source_item_versions
    WHERE source_item_version_id = NEW.current_version_id
      AND source_item_id = NEW.source_item_id
  ) THEN RAISE(ABORT, 'current version must belong to source item') END;
END;

CREATE TRIGGER source_items_current_version_belongs_to_item_update
BEFORE UPDATE OF current_version_id ON source_items
WHEN NEW.current_version_id IS NOT NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM source_item_versions
    WHERE source_item_version_id = NEW.current_version_id
      AND source_item_id = NEW.source_item_id
  ) THEN RAISE(ABORT, 'current version must belong to source item') END;
END;

CREATE TABLE source_item_observations (
  observation_id TEXT PRIMARY KEY NOT NULL,
  source_item_id TEXT NOT NULL REFERENCES source_items(source_item_id) ON DELETE RESTRICT,
  source_item_version_id TEXT,
  delivery_endpoint_id TEXT NOT NULL,
  provider_item_id TEXT,
  retrieved_at TEXT NOT NULL,
  http_status INTEGER CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  content_fingerprint TEXT,
  diagnostic_metadata_reference TEXT,
  FOREIGN KEY (source_item_version_id, source_item_id)
    REFERENCES source_item_versions(source_item_version_id, source_item_id)
    ON DELETE RESTRICT
) STRICT;

CREATE TABLE sec_filing_metadata (
  sec_filing_metadata_id TEXT PRIMARY KEY NOT NULL,
  source_item_version_id TEXT NOT NULL UNIQUE
    REFERENCES source_item_versions(source_item_version_id) ON DELETE RESTRICT,
  cik TEXT NOT NULL CHECK (length(cik) = 10 AND cik NOT GLOB '*[^0-9]*'),
  issuer_name TEXT,
  accession_number TEXT NOT NULL,
  filing_form TEXT NOT NULL,
  filing_date TEXT,
  acceptance_datetime TEXT,
  report_date TEXT,
  primary_document TEXT,
  primary_document_description TEXT,
  sec_act TEXT,
  file_number TEXT,
  film_number TEXT,
  filing_items TEXT CHECK (filing_items IS NULL OR json_valid(filing_items)),
  filing_size INTEGER CHECK (filing_size IS NULL OR filing_size >= 0),
  is_xbrl INTEGER CHECK (is_xbrl IS NULL OR is_xbrl IN (0, 1)),
  is_inline_xbrl INTEGER CHECK (is_inline_xbrl IS NULL OR is_inline_xbrl IN (0, 1)),
  issuer_metadata TEXT CHECK (issuer_metadata IS NULL OR json_valid(issuer_metadata)),
  archive_url TEXT,
  delivery_endpoint_id TEXT,
  discovery_strategy TEXT,
  connector_version TEXT,
  raw_row_fingerprint TEXT NOT NULL,
  diagnostic_metadata_reference TEXT
) STRICT;

CREATE TABLE sec_discovery_receipts (
  receipt_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  cik TEXT NOT NULL CHECK (length(cik) = 10 AND cik NOT GLOB '*[^0-9]*'),
  accession_number TEXT NOT NULL,
  first_observed_at TEXT NOT NULL
    CHECK (first_observed_at = strftime('%Y-%m-%dT%H:%M:%fZ', first_observed_at)),
  UNIQUE (source_id, cik, accession_number)
) STRICT;

CREATE TRIGGER sec_discovery_receipts_first_observed_never_later
BEFORE UPDATE OF first_observed_at ON sec_discovery_receipts
WHEN NEW.first_observed_at > OLD.first_observed_at
BEGIN
  SELECT RAISE(ABORT, 'first_observed_at cannot move later');
END;

CREATE TRIGGER sec_discovery_receipts_identity_immutable
BEFORE UPDATE OF receipt_id, source_id, cik, accession_number
ON sec_discovery_receipts
WHEN NEW.receipt_id IS NOT OLD.receipt_id
  OR NEW.source_id IS NOT OLD.source_id
  OR NEW.cik IS NOT OLD.cik
  OR NEW.accession_number IS NOT OLD.accession_number
BEGIN
  SELECT RAISE(ABORT, 'discovery receipt identity is immutable');
END;

CREATE TABLE sec_accession_ledger (
  source_id TEXT NOT NULL,
  cik TEXT NOT NULL CHECK (length(cik) = 10 AND cik NOT GLOB '*[^0-9]*'),
  accession_number TEXT NOT NULL,
  exact_form TEXT,
  decision TEXT NOT NULL
    CHECK (decision IN ('accepted', 'unchanged', 'versioned', 'filtered_form', 'quarantined')),
  source_item_id TEXT REFERENCES source_items(source_item_id) ON DELETE RESTRICT,
  content_fingerprint TEXT NOT NULL,
  allowlist_fingerprint TEXT,
  first_observed_at TEXT NOT NULL,
  last_observed_at TEXT NOT NULL,
  PRIMARY KEY (source_id, cik, accession_number),
  CHECK (last_observed_at >= first_observed_at),
  CHECK (
    (decision IN ('accepted', 'unchanged', 'versioned') AND source_item_id IS NOT NULL)
    OR
    (decision IN ('filtered_form', 'quarantined'))
  )
) WITHOUT ROWID, STRICT;

CREATE TABLE connector_poll_runs (
  poll_run_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  delivery_endpoint_id TEXT,
  discovery_strategy TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('processing', 'completed', 'quarantined', 'dead_lettered', 'failed')),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  http_status INTEGER CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  etag TEXT,
  last_modified TEXT,
  response_fingerprint TEXT,
  response_counts TEXT CHECK (response_counts IS NULL OR json_valid(response_counts)),
  schema_version TEXT,
  connector_version TEXT,
  CHECK (
    (status = 'completed' AND completed_at IS NOT NULL)
    OR
    status <> 'completed'
  ),
  UNIQUE (poll_run_id, status)
) STRICT;

CREATE TABLE connector_checkpoints (
  source_id TEXT NOT NULL,
  discovery_strategy TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  cursor_version INTEGER NOT NULL CHECK (cursor_version > 0),
  cursor_payload TEXT NOT NULL CHECK (json_valid(cursor_payload)),
  last_complete_run_id TEXT NOT NULL,
  last_complete_run_status TEXT NOT NULL DEFAULT 'completed'
    CHECK (last_complete_run_status = 'completed'),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source_id, discovery_strategy, scope_key),
  FOREIGN KEY (last_complete_run_id, last_complete_run_status)
    REFERENCES connector_poll_runs(poll_run_id, status) ON DELETE RESTRICT
) WITHOUT ROWID, STRICT;

CREATE TABLE sec_cik_health (
  source_id TEXT NOT NULL,
  cik TEXT NOT NULL CHECK (length(cik) = 10 AND cik NOT GLOB '*[^0-9]*'),
  health_status TEXT NOT NULL
    CHECK (health_status IN ('healthy', 'degraded', 'unhealthy', 'paused', 'disabled')),
  next_due_at TEXT,
  last_attempted_at TEXT,
  last_http_success_at TEXT,
  last_completed_at TEXT,
  last_complete_run_id TEXT REFERENCES connector_poll_runs(poll_run_id) ON DELETE RESTRICT,
  bootstrap_status TEXT,
  bootstrap_boundary TEXT,
  etag TEXT,
  last_modified TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  consecutive_failure_count INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failure_count >= 0),
  pause_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source_id, cik)
) WITHOUT ROWID, STRICT;

CREATE TABLE connector_circuit_breakers (
  source_id TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('closed', 'open', 'half_open')),
  pause_until TEXT,
  reason TEXT,
  opened_at TEXT,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE connector_rate_state (
  source_id TEXT PRIMARY KEY NOT NULL,
  next_permitted_at TEXT NOT NULL,
  pause_until TEXT,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
) STRICT;

CREATE TABLE quarantine_records (
  quarantine_record_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  delivery_endpoint_id TEXT NOT NULL,
  attempted_identity TEXT CHECK (attempted_identity IS NULL OR json_valid(attempted_identity)),
  reason_codes TEXT NOT NULL CHECK (json_valid(reason_codes)),
  classification TEXT NOT NULL
    CHECK (classification IN ('transient', 'terminal', 'authentication', 'rate_limit', 'rights', 'schema')),
  safe_diagnostic_reference TEXT,
  connector_version TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  first_observed_at TEXT,
  quarantined_at TEXT NOT NULL,
  attempt_count INTEGER NOT NULL CHECK (attempt_count > 0),
  replay_state TEXT NOT NULL
    CHECK (replay_state IN ('available', 'in_progress', 'resolved', 'blocked')),
  retrieval_run_id TEXT REFERENCES connector_poll_runs(poll_run_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE dead_letter_jobs (
  dead_letter_job_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  delivery_endpoint_id TEXT NOT NULL,
  job_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  checkpoint_reference TEXT,
  attempt_count INTEGER NOT NULL CHECK (attempt_count > 0),
  last_error_classification TEXT NOT NULL
    CHECK (last_error_classification IN ('transient', 'terminal', 'authentication', 'rate_limit', 'rights', 'schema')),
  trace_id TEXT NOT NULL,
  failed_at TEXT NOT NULL,
  replay_state TEXT NOT NULL
    CHECK (replay_state IN ('available', 'in_progress', 'resolved', 'blocked'))
) STRICT;

CREATE TABLE entity_evidence (
  entity_evidence_id TEXT PRIMARY KEY NOT NULL,
  source_item_id TEXT NOT NULL REFERENCES source_items(source_item_id) ON DELETE RESTRICT,
  source_item_version_id TEXT REFERENCES source_item_versions(source_item_version_id) ON DELETE RESTRICT,
  evidence_kind TEXT NOT NULL,
  namespace TEXT NOT NULL,
  value TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (source_item_id, source_item_version_id, evidence_kind, namespace, value)
) STRICT;

CREATE INDEX source_item_versions_source_item
  ON source_item_versions(source_item_id, version_number);
CREATE INDEX source_item_observations_source_item
  ON source_item_observations(source_item_id, retrieved_at);
CREATE INDEX sec_filing_metadata_cik_form
  ON sec_filing_metadata(cik, filing_form);
CREATE INDEX connector_poll_runs_scope
  ON connector_poll_runs(source_id, discovery_strategy, scope_key, started_at);
CREATE INDEX quarantine_records_replay
  ON quarantine_records(replay_state, quarantined_at);
CREATE INDEX dead_letter_jobs_replay
  ON dead_letter_jobs(replay_state, failed_at);
