-- ============================================================================
-- GeoSafe: Complete Authoritative PostgreSQL Schema (Verified against Live DB)
-- ============================================================================
-- Target Server: PostgreSQL 16+ / Supabase PostgreSQL 17+
-- Encoding: UTF8
-- Notes:
--   1. Contains all 40 public tables, 485 columns, 40 PKs, 76 FKs, 24 UNIQUE,
--      59 CHECK constraints, explicit/partial indexes, 5 functions, 19 triggers.
--   2. Safe for schema reconstruction & dbdiagram.io import (core DDL).
--   3. Supabase-managed RLS & Storage policies are documented separately at bottom.
-- ============================================================================

-- Explicit Standalone Sequences
CREATE SEQUENCE IF NOT EXISTS password_assistance_ticket_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE roles (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) NOT NULL,
  description VARCHAR(255) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT roles_name_key UNIQUE (name)
);

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  user_code VARCHAR(32) DEFAULT NULL,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role_id INTEGER NOT NULL DEFAULT 3,
  role VARCHAR(20) DEFAULT NULL,
  safety_status VARCHAR(20) NOT NULL DEFAULT 'no_response',
  last_latitude NUMERIC(10, 8) DEFAULT NULL::numeric,
  last_longitude NUMERIC(11, 8) DEFAULT NULL::numeric,
  last_location_at TIMESTAMPTZ,
  battery_level SMALLINT,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  account_status VARCHAR(20) NOT NULL DEFAULT 'active',
  must_change_password BOOLEAN NOT NULL DEFAULT false,
  reset_token_hash VARCHAR(255) DEFAULT NULL,
  reset_token_expires TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  password_changed_at TIMESTAMPTZ,
  CONSTRAINT users_email_key UNIQUE (email),
  CONSTRAINT users_user_code_key UNIQUE (user_code),
  CONSTRAINT users_account_status_check CHECK (account_status::text = ANY (ARRAY['pending_verification'::character varying::text, 'active'::character varying::text, 'rejected'::character varying::text, 'suspended'::character varying::text, 'deactivated'::character varying::text])),
  CONSTRAINT users_battery_level_check CHECK (battery_level IS NULL OR battery_level >= 0 AND battery_level <= 100),
  CONSTRAINT users_role_check CHECK (role::text = ANY (ARRAY['resident'::character varying, 'responder'::character varying, 'admin'::character varying]::text[])),
  CONSTRAINT users_safety_status_check CHECK (safety_status::text = ANY (ARRAY['safe'::character varying, 'need_help'::character varying, 'injured'::character varying, 'no_response'::character varying]::text[])),
  CONSTRAINT users_status_check CHECK (status::text = ANY (ARRAY['pending_verification'::character varying::text, 'active'::character varying::text, 'rejected'::character varying::text, 'suspended'::character varying::text, 'deactivated'::character varying::text])),
  CONSTRAINT users_role_id_fkey FOREIGN KEY (role_id) REFERENCES roles(id) ON UPDATE CASCADE ON DELETE RESTRICT
);
CREATE INDEX idx_users_reset_token_hash ON users USING btree (reset_token_hash) WHERE (reset_token_hash IS NOT NULL);
CREATE INDEX idx_users_role_enum ON users USING btree (role);
CREATE INDEX idx_users_role_id ON users USING btree (role_id);
CREATE INDEX idx_users_status ON users USING btree (account_status);

CREATE TABLE account_status_history (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  previous_status VARCHAR(40) DEFAULT NULL,
  new_status VARCHAR(40) NOT NULL,
  changed_by INTEGER NOT NULL,
  reason VARCHAR(255) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT account_status_history_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT account_status_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_account_status_user ON account_status_history USING btree (user_id);

CREATE TABLE alerts (
  id SERIAL PRIMARY KEY,
  message TEXT NOT NULL,
  severity VARCHAR(20) NOT NULL DEFAULT 'medium',
  created_by INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT alerts_severity_check CHECK (severity::text = ANY (ARRAY['low'::character varying, 'medium'::character varying, 'high'::character varying, 'critical'::character varying]::text[])),
  CONSTRAINT alerts_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_alerts_created ON alerts USING btree (created_at);
CREATE INDEX idx_alerts_severity ON alerts USING btree (severity);

CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER,
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id VARCHAR(60) DEFAULT NULL,
  old_values JSONB,
  new_values JSONB,
  ip_address VARCHAR(45) DEFAULT NULL,
  user_agent VARCHAR(255) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT audit_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_audit_action ON audit_logs USING btree (action);
CREATE INDEX idx_audit_created ON audit_logs USING btree (created_at);
CREATE INDEX idx_audit_entity ON audit_logs USING btree (entity_type, entity_id);
CREATE INDEX idx_audit_user ON audit_logs USING btree (user_id);

CREATE TABLE auth_security_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER,
  attempted_email VARCHAR(160) DEFAULT NULL,
  event_type VARCHAR(50) NOT NULL,
  attempted_role VARCHAR(50) DEFAULT NULL,
  ip_address VARCHAR(45) DEFAULT NULL,
  user_agent VARCHAR(255) DEFAULT NULL,
  details VARCHAR(255) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT auth_security_logs_event_type_check CHECK (event_type::text = ANY (ARRAY['login_success'::character varying::text, 'login_failed'::character varying::text, 'logout'::character varying::text, 'token_revoked'::character varying::text, 'unauthorized_role_attempt'::character varying::text, 'password_changed'::character varying::text, 'account_suspended'::character varying::text, 'account_reactivated'::character varying::text, 'password_reset_requested'::character varying::text, 'password_reset_completed'::character varying::text, 'password_reset_failed'::character varying::text, 'password_reset_email_failed'::character varying::text, 'location_verification_bypass_attempt'::character varying::text, 'resident_application_submitted'::character varying::text, 'resident_application_approved'::character varying::text, 'resident_application_rejected'::character varying::text, 'resident_verification_email_failed'::character varying::text])),
  CONSTRAINT auth_security_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_auth_sec_created ON auth_security_logs USING btree (created_at);
CREATE INDEX idx_auth_sec_email ON auth_security_logs USING btree (attempted_email);
CREATE INDEX idx_auth_sec_event ON auth_security_logs USING btree (event_type);
CREATE INDEX idx_auth_sec_user ON auth_security_logs USING btree (user_id);

CREATE TABLE broadcast_categories (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  slug VARCHAR(120) NOT NULL,
  badge_color VARCHAR(30) NOT NULL DEFAULT 'blue',
  priority INTEGER NOT NULL DEFAULT 10,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT broadcast_categories_name_key UNIQUE (name),
  CONSTRAINT broadcast_categories_slug_key UNIQUE (slug)
);

CREATE TABLE rescue_requests (
  id SERIAL PRIMARY KEY,
  reference_number VARCHAR(30) NOT NULL,
  user_id INTEGER NOT NULL,
  emergency_type VARCHAR(100) NOT NULL,
  description TEXT NOT NULL,
  people_count SMALLINT,
  people_count_category VARCHAR(20) NOT NULL DEFAULT 'exact',
  vulnerable_details VARCHAR(255) DEFAULT NULL,
  latitude NUMERIC(10, 8) NOT NULL,
  longitude NUMERIC(11, 8) NOT NULL,
  address VARCHAR(255) NOT NULL,
  landmark VARCHAR(180) DEFAULT NULL,
  priority VARCHAR(20) NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'Pending Dispatch',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_resolved_at TIMESTAMPTZ,
  resident_confirmed_at TIMESTAMPTZ,
  confirmed_by INTEGER,
  resolved_at TIMESTAMPTZ,
  verified_by INTEGER,
  verified_at TIMESTAMPTZ,
  is_public BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT rescue_requests_reference_number_key UNIQUE (reference_number),
  CONSTRAINT rescue_requests_people_count_category_check CHECK (people_count_category::text = ANY (ARRAY['exact'::character varying, 'more_than_10'::character varying, 'unknown'::character varying]::text[])),
  CONSTRAINT rescue_requests_people_count_check CHECK (people_count IS NULL OR people_count >= 1),
  CONSTRAINT rescue_requests_priority_check CHECK (priority::text = ANY (ARRAY['Critical'::character varying, 'High'::character varying, 'Medium'::character varying, 'Low'::character varying]::text[])),
  CONSTRAINT rescue_requests_status_check CHECK (status::text = ANY (ARRAY['Pending Dispatch'::character varying, 'Assigned'::character varying, 'Accepted'::character varying, 'En Route'::character varying, 'On Scene'::character varying, 'Completed'::character varying, 'Cancelled'::character varying]::text[])),
  CONSTRAINT rescue_requests_confirmed_by_fkey FOREIGN KEY (confirmed_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_requests_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_rescue_coords ON rescue_requests USING btree (latitude, longitude);
CREATE INDEX idx_rescue_priority ON rescue_requests USING btree (priority);
CREATE INDEX idx_rescue_status ON rescue_requests USING btree (status);
CREATE INDEX idx_rescue_user ON rescue_requests USING btree (user_id);

CREATE TABLE rescue_assignments (
  id SERIAL PRIMARY KEY,
  rescue_id INTEGER NOT NULL,
  responder_user_id INTEGER NOT NULL,
  assigned_by INTEGER NOT NULL,
  assignment_status VARCHAR(30) NOT NULL DEFAULT 'Assigned',
  dispatch_instructions TEXT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  accepted_at TIMESTAMPTZ,
  en_route_at TIMESTAMPTZ,
  on_scene_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  CONSTRAINT rescue_assignments_assignment_status_check CHECK (assignment_status::text = ANY (ARRAY['Assigned'::character varying, 'Accepted'::character varying, 'En Route'::character varying, 'On Scene'::character varying, 'Completed'::character varying, 'Reassigned'::character varying]::text[])),
  CONSTRAINT rescue_assignments_assigned_by_fkey FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_assignments_rescue_id_fkey FOREIGN KEY (rescue_id) REFERENCES rescue_requests(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_assignments_responder_user_id_fkey FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_rescue_assign_rescue ON rescue_assignments USING btree (rescue_id);
CREATE INDEX idx_rescue_assign_responder ON rescue_assignments USING btree (responder_user_id);
CREATE INDEX idx_rescue_assign_status ON rescue_assignments USING btree (assignment_status);
CREATE UNIQUE INDEX uq_rescue_assignments_active ON rescue_assignments USING btree (rescue_id) WHERE ((assignment_status)::text = ANY ((ARRAY['Assigned'::character varying, 'Accepted'::character varying, 'En Route'::character varying, 'On Scene'::character varying])::text[]));

CREATE TABLE conversations (
  id SERIAL PRIMARY KEY,
  rescue_id INTEGER NOT NULL,
  assignment_id INTEGER,
  resident_user_id INTEGER NOT NULL,
  responder_user_id INTEGER NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'Active',
  last_message_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT conversations_rescue_id_key UNIQUE (rescue_id),
  CONSTRAINT conversations_status_check CHECK (status::text = ANY (ARRAY['Active'::character varying, 'Completed'::character varying, 'Closed'::character varying]::text[])),
  CONSTRAINT conversations_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES rescue_assignments(id) ON DELETE SET NULL,
  CONSTRAINT conversations_rescue_id_fkey FOREIGN KEY (rescue_id) REFERENCES rescue_requests(id) ON DELETE CASCADE,
  CONSTRAINT conversations_resident_user_id_fkey FOREIGN KEY (resident_user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT conversations_responder_user_id_fkey FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX idx_conversations_last_msg ON conversations USING btree (last_message_at DESC);
CREATE INDEX idx_conversations_resident ON conversations USING btree (resident_user_id);
CREATE INDEX idx_conversations_responder ON conversations USING btree (responder_user_id);

CREATE TABLE conversation_participants (
  id SERIAL PRIMARY KEY,
  conversation_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  role VARCHAR(20) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  archived_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  left_at TIMESTAMPTZ,
  CONSTRAINT conversation_participants_conversation_id_user_id_key UNIQUE (conversation_id, user_id),
  CONSTRAINT conversation_participants_role_check CHECK (role::text = ANY (ARRAY['Resident'::character varying, 'Responder'::character varying]::text[])),
  CONSTRAINT conversation_participants_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  CONSTRAINT conversation_participants_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX idx_conv_participants_user ON conversation_participants USING btree (user_id, is_active);

CREATE TABLE emergency_broadcast_logs (
  id SERIAL PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  message TEXT NOT NULL,
  severity VARCHAR(40) NOT NULL DEFAULT 'Advisory',
  target_scope VARCHAR(50) NOT NULL DEFAULT 'All Barangay Bayanan',
  target_zones VARCHAR(255) DEFAULT NULL,
  recipients_count INTEGER NOT NULL DEFAULT 0,
  authorized_by INTEGER NOT NULL,
  broadcasted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expiration_duration_minutes INTEGER,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  status VARCHAR(20) NOT NULL DEFAULT 'Active',
  expired_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancelled_by INTEGER,
  location_coverage VARCHAR(30) NOT NULL DEFAULT 'Entire Barangay Bayanan',
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  location_address VARCHAR(255) DEFAULT NULL,
  category_id INTEGER,
  advisory_type VARCHAR(100) DEFAULT 'General Announcement',
  urgency_level VARCHAR(40) DEFAULT 'Advisory',
  CONSTRAINT emergency_broadcast_logs_location_coverage_check CHECK (location_coverage::text = ANY (ARRAY['Entire Barangay Bayanan'::character varying, 'Specific Location'::character varying]::text[])),
  CONSTRAINT emergency_broadcast_logs_severity_check CHECK (severity::text = ANY (ARRAY['Advisory'::character varying, 'Watch'::character varying, 'Warning'::character varying, 'Critical Evacuation'::character varying]::text[])),
  CONSTRAINT emergency_broadcast_logs_status_check CHECK (status::text = ANY (ARRAY['Active'::character varying, 'Expired'::character varying, 'Cancelled'::character varying]::text[])),
  CONSTRAINT emergency_broadcast_logs_target_scope_check CHECK (target_scope::text = ANY (ARRAY['Everyone'::character varying::text, 'Residents'::character varying::text, 'Residents Only'::character varying::text, 'Responders'::character varying::text, 'Responders Only'::character varying::text, 'All Barangay Bayanan'::character varying::text, 'Lakeshore Zone'::character varying::text, 'Specific Purok'::character varying::text])),
  CONSTRAINT emergency_broadcast_logs_authorized_by_fkey FOREIGN KEY (authorized_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT emergency_broadcast_logs_cancelled_by_fkey FOREIGN KEY (cancelled_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT emergency_broadcast_logs_category_id_fkey FOREIGN KEY (category_id) REFERENCES broadcast_categories(id) ON DELETE SET NULL
);
CREATE INDEX idx_broadcast_active ON emergency_broadcast_logs USING btree (is_active);
CREATE INDEX idx_broadcast_expires_at ON emergency_broadcast_logs USING btree (expires_at);
CREATE INDEX idx_broadcast_severity ON emergency_broadcast_logs USING btree (severity);
CREATE INDEX idx_broadcast_status ON emergency_broadcast_logs USING btree (status);
CREATE INDEX idx_broadcast_time ON emergency_broadcast_logs USING btree (broadcasted_at);

CREATE TABLE evacuation_centers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  address VARCHAR(255) NOT NULL,
  barangay VARCHAR(100) NOT NULL DEFAULT 'Barangay Bayanan',
  latitude NUMERIC(10, 8) NOT NULL,
  longitude NUMERIC(11, 8) NOT NULL,
  capacity INTEGER NOT NULL,
  available_slots INTEGER NOT NULL,
  total_capacity INTEGER NOT NULL,
  current_occupancy INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(40) NOT NULL DEFAULT 'Standby',
  contact_person VARCHAR(120) DEFAULT NULL,
  contact_phone VARCHAR(40) DEFAULT NULL,
  contact_number VARCHAR(40) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT evacuation_centers_name_key UNIQUE (name),
  CONSTRAINT evacuation_centers_available_slots_check CHECK (available_slots >= 0),
  CONSTRAINT evacuation_centers_capacity_check CHECK (capacity >= 0),
  CONSTRAINT evacuation_centers_current_occupancy_check CHECK (current_occupancy >= 0),
  CONSTRAINT evacuation_centers_status_check CHECK (status::text = ANY (ARRAY['Open for Accommodation'::character varying, 'Operational'::character varying, 'Full'::character varying, 'Temporarily Closed'::character varying, 'Inactive'::character varying, 'Open - Accommodating'::character varying, 'OPEN-ACCOMMODATING'::character varying, 'Full / Closed'::character varying, 'Standby'::character varying]::text[])),
  CONSTRAINT evacuation_centers_total_capacity_check CHECK (total_capacity >= 0)
);
CREATE INDEX idx_evac_coords ON evacuation_centers USING btree (latitude, longitude);
CREATE INDEX idx_evac_status ON evacuation_centers USING btree (status);

CREATE TABLE evacuation_center_facilities (
  id SERIAL PRIMARY KEY,
  center_id INTEGER NOT NULL,
  facility_name VARCHAR(100) NOT NULL,
  is_available BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT evacuation_center_facilities_center_id_fkey FOREIGN KEY (center_id) REFERENCES evacuation_centers(id) ON DELETE RESTRICT
);
CREATE INDEX idx_evac_facility_center ON evacuation_center_facilities USING btree (center_id);

CREATE TABLE evacuation_routes (
  id SERIAL PRIMARY KEY,
  route_name VARCHAR(150) NOT NULL,
  description TEXT,
  route_description TEXT,
  origin_name VARCHAR(150) NOT NULL,
  origin_latitude NUMERIC(10, 8) NOT NULL,
  origin_longitude NUMERIC(11, 8) NOT NULL,
  destination_center_id INTEGER NOT NULL,
  distance_meters INTEGER,
  estimated_distance_km NUMERIC(6, 2) DEFAULT NULL::numeric,
  estimated_duration_seconds INTEGER,
  estimated_walk_minutes INTEGER,
  route_type VARCHAR(20) NOT NULL DEFAULT 'pedestrian',
  route_status VARCHAR(20) NOT NULL DEFAULT 'under_review',
  is_official_approved BOOLEAN NOT NULL DEFAULT false,
  approval_authority VARCHAR(120) DEFAULT NULL,
  approved_at TIMESTAMPTZ,
  encoded_geometry TEXT,
  path_coordinates JSONB,
  created_by INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT evacuation_routes_route_status_check CHECK (route_status::text = ANY (ARRAY['active'::character varying, 'congested'::character varying, 'impassable'::character varying, 'under_review'::character varying]::text[])),
  CONSTRAINT evacuation_routes_route_type_check CHECK (route_type::text = ANY (ARRAY['pedestrian'::character varying, 'vehicular'::character varying, 'accessible'::character varying]::text[])),
  CONSTRAINT evacuation_routes_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT evacuation_routes_destination_center_id_fkey FOREIGN KEY (destination_center_id) REFERENCES evacuation_centers(id) ON DELETE RESTRICT
);
CREATE INDEX idx_evac_routes_approved ON evacuation_routes USING btree (is_official_approved);
CREATE INDEX idx_evac_routes_center ON evacuation_routes USING btree (destination_center_id);
CREATE INDEX idx_evac_routes_status ON evacuation_routes USING btree (route_status);
CREATE INDEX idx_evac_routes_type ON evacuation_routes USING btree (route_type);

CREATE TABLE evacuation_route_waypoints (
  id BIGSERIAL PRIMARY KEY,
  route_id INTEGER NOT NULL,
  sequence_order SMALLINT NOT NULL,
  latitude NUMERIC(10, 8) NOT NULL,
  longitude NUMERIC(11, 8) NOT NULL,
  instruction VARCHAR(255) DEFAULT NULL,
  landmark_name VARCHAR(120) DEFAULT NULL,
  CONSTRAINT evacuation_route_waypoints_route_id_fkey FOREIGN KEY (route_id) REFERENCES evacuation_routes(id) ON DELETE RESTRICT
);
CREATE INDEX idx_route_waypoint ON evacuation_route_waypoints USING btree (route_id, sequence_order);

CREATE TABLE hospitals (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  address VARCHAR(255) NOT NULL,
  latitude NUMERIC(10, 8) NOT NULL,
  longitude NUMERIC(11, 8) NOT NULL,
  emergency_contact VARCHAR(60) NOT NULL DEFAULT 'Unverified',
  status VARCHAR(40) NOT NULL DEFAULT 'Under Assessment',
  capacity INTEGER NOT NULL DEFAULT 0,
  available_slots INTEGER NOT NULL DEFAULT 0,
  facility_type VARCHAR(40) NOT NULL DEFAULT 'Hospital',
  operating_hours VARCHAR(100) NOT NULL DEFAULT 'Unverified',
  verification_status VARCHAR(30) NOT NULL DEFAULT 'Unverified',
  coordinate_flag VARCHAR(255) DEFAULT NULL,
  last_verified_at TIMESTAMPTZ,
  verified_by INTEGER,
  emergency_capable BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT hospitals_name_key UNIQUE (name),
  CONSTRAINT hospitals_available_slots_check CHECK (available_slots >= 0),
  CONSTRAINT hospitals_capacity_check CHECK (capacity >= 0),
  CONSTRAINT hospitals_facility_type_check CHECK (facility_type::text = ANY (ARRAY['Hospital'::character varying, 'Health Center'::character varying, 'Medical Clinic'::character varying, 'Birthing Home'::character varying, 'Laboratory'::character varying]::text[])),
  CONSTRAINT hospitals_status_check CHECK (status::text = ANY (ARRAY['Operational'::character varying, 'Full Capacity'::character varying, 'Critical Supplies'::character varying, 'Closed'::character varying, 'Under Assessment'::character varying]::text[])),
  CONSTRAINT hospitals_verification_status_check CHECK (verification_status::text = ANY (ARRAY['Verified'::character varying, 'Unverified'::character varying, 'Flagged'::character varying, 'Pending Verification'::character varying]::text[])),
  CONSTRAINT hospitals_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_hospitals_coords ON hospitals USING btree (latitude, longitude);
CREATE INDEX idx_hospitals_facility_type ON hospitals USING btree (facility_type);
CREATE INDEX idx_hospitals_status ON hospitals USING btree (status);
CREATE INDEX idx_hospitals_verification_status ON hospitals USING btree (verification_status);

CREATE TABLE incident_categories (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(255) DEFAULT NULL,
  default_severity VARCHAR(20) NOT NULL DEFAULT 'Medium',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT incident_categories_name_key UNIQUE (name),
  CONSTRAINT incident_categories_default_severity_check CHECK (default_severity::text = ANY (ARRAY['Low'::character varying, 'Medium'::character varying, 'High'::character varying, 'Critical'::character varying]::text[]))
);

CREATE TABLE reports (
  id SERIAL PRIMARY KEY,
  reference_number VARCHAR(30) DEFAULT NULL,
  user_id INTEGER NOT NULL,
  category_id INTEGER,
  incident_type VARCHAR(100) NOT NULL,
  title VARCHAR(180) DEFAULT NULL,
  description TEXT NOT NULL,
  latitude NUMERIC(10, 8) NOT NULL,
  longitude NUMERIC(11, 8) NOT NULL,
  address VARCHAR(255) DEFAULT NULL,
  severity VARCHAR(20) NOT NULL DEFAULT 'medium',
  status VARCHAR(30) NOT NULL DEFAULT 'pending',
  is_public BOOLEAN NOT NULL DEFAULT true,
  assigned_to INTEGER,
  verified_by INTEGER,
  verified_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  closed_by INTEGER,
  closure_reason TEXT,
  confirmed_resolved_at TIMESTAMPTZ,
  resident_confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source_rescue_id INTEGER,
  CONSTRAINT reports_reference_number_key UNIQUE (reference_number),
  CONSTRAINT reports_severity_check CHECK (severity::text = ANY (ARRAY['low'::character varying, 'medium'::character varying, 'high'::character varying, 'critical'::character varying]::text[])),
  CONSTRAINT reports_status_check CHECK (status::text = ANY (ARRAY['pending'::character varying, 'verified'::character varying, 'dispatched'::character varying, 'responding'::character varying, 'on_site'::character varying, 'in_progress'::character varying, 'resolved'::character varying, 'false_alarm'::character varying]::text[])),
  CONSTRAINT reports_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT reports_category_id_fkey FOREIGN KEY (category_id) REFERENCES incident_categories(id) ON DELETE RESTRICT,
  CONSTRAINT reports_closed_by_fkey FOREIGN KEY (closed_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT reports_source_rescue_id_fkey FOREIGN KEY (source_rescue_id) REFERENCES rescue_requests(id) ON DELETE SET NULL,
  CONSTRAINT reports_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT reports_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_reports_assigned ON reports USING btree (assigned_to);
CREATE INDEX idx_reports_coords ON reports USING btree (latitude, longitude);
CREATE INDEX idx_reports_created ON reports USING btree (created_at);
CREATE INDEX idx_reports_severity ON reports USING btree (severity);
CREATE UNIQUE INDEX idx_reports_source_rescue_unique ON reports USING btree (source_rescue_id) WHERE (source_rescue_id IS NOT NULL);
CREATE INDEX idx_reports_status ON reports USING btree (status);
CREATE INDEX idx_reports_user ON reports USING btree (user_id);

CREATE TABLE incident_assignments (
  id SERIAL PRIMARY KEY,
  report_id INTEGER NOT NULL,
  responder_user_id INTEGER NOT NULL,
  assigned_by INTEGER NOT NULL,
  assignment_status VARCHAR(30) NOT NULL DEFAULT 'Assigned',
  dispatch_instructions TEXT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  accepted_at TIMESTAMPTZ,
  en_route_at TIMESTAMPTZ,
  on_scene_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  CONSTRAINT incident_assignments_assignment_status_check CHECK (assignment_status::text = ANY (ARRAY['Assigned'::character varying, 'Accepted'::character varying, 'En Route'::character varying, 'On Scene'::character varying, 'Completed'::character varying, 'Reassigned'::character varying]::text[])),
  CONSTRAINT incident_assignments_assigned_by_fkey FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT incident_assignments_report_id_fkey FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE RESTRICT,
  CONSTRAINT incident_assignments_responder_user_id_fkey FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_incident_assign_report ON incident_assignments USING btree (report_id);
CREATE INDEX idx_incident_assign_responder ON incident_assignments USING btree (responder_user_id);
CREATE INDEX idx_incident_assign_status ON incident_assignments USING btree (assignment_status);
CREATE UNIQUE INDEX uq_incident_assignments_active ON incident_assignments USING btree (report_id) WHERE ((assignment_status)::text = ANY ((ARRAY['Assigned'::character varying, 'Accepted'::character varying, 'En Route'::character varying, 'On Scene'::character varying])::text[]));

CREATE TABLE incident_attachments (
  id SERIAL PRIMARY KEY,
  incident_id INTEGER NOT NULL,
  file_url VARCHAR(255) NOT NULL,
  file_name VARCHAR(150) NOT NULL,
  file_type VARCHAR(50) DEFAULT NULL,
  file_size INTEGER,
  uploaded_by INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  evidence_type VARCHAR(50) NOT NULL DEFAULT 'resident_submission',
  assignment_id INTEGER,
  file_data BYTEA,
  CONSTRAINT incident_attachments_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES incident_assignments(id) ON DELETE SET NULL,
  CONSTRAINT incident_attachments_incident_id_fkey FOREIGN KEY (incident_id) REFERENCES reports(id) ON DELETE RESTRICT,
  CONSTRAINT incident_attachments_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_incident_attachments_incident ON incident_attachments USING btree (incident_id);

CREATE TABLE incident_status_history (
  id BIGSERIAL PRIMARY KEY,
  incident_id INTEGER NOT NULL,
  old_status VARCHAR(40) DEFAULT NULL,
  new_status VARCHAR(40) NOT NULL,
  changed_by INTEGER NOT NULL,
  remarks TEXT,
  is_internal_note BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT incident_status_history_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT incident_status_history_incident_id_fkey FOREIGN KEY (incident_id) REFERENCES reports(id) ON DELETE RESTRICT
);
CREATE INDEX idx_incident_history_created ON incident_status_history USING btree (created_at);
CREATE INDEX idx_incident_history_incident ON incident_status_history USING btree (incident_id);

CREATE TABLE incident_updates (
  id BIGSERIAL PRIMARY KEY,
  report_id INTEGER NOT NULL,
  responder_user_id INTEGER NOT NULL,
  status_update VARCHAR(40) NOT NULL,
  work_notes TEXT NOT NULL,
  photo_url VARCHAR(255) DEFAULT NULL,
  is_internal_only BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT incident_updates_report_id_fkey FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE RESTRICT,
  CONSTRAINT incident_updates_responder_user_id_fkey FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_incident_updates_created ON incident_updates USING btree (created_at);
CREATE INDEX idx_incident_updates_privacy ON incident_updates USING btree (is_internal_only);
CREATE INDEX idx_incident_updates_report ON incident_updates USING btree (report_id);
CREATE INDEX idx_incident_updates_responder ON incident_updates USING btree (responder_user_id);

CREATE TABLE messages (
  id SERIAL PRIMARY KEY,
  conversation_id INTEGER NOT NULL,
  sender_user_id INTEGER NOT NULL,
  client_message_id VARCHAR(80) DEFAULT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT messages_conversation_id_sender_user_id_client_message_id_key UNIQUE (conversation_id, sender_user_id, client_message_id),
  CONSTRAINT messages_body_check CHECK (char_length(TRIM(BOTH FROM body)) > 0),
  CONSTRAINT messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  CONSTRAINT messages_sender_user_id_fkey FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_messages_conversation_time ON messages USING btree (conversation_id, created_at, id);

CREATE TABLE message_read_status (
  id SERIAL PRIMARY KEY,
  message_id INTEGER NOT NULL,
  conversation_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT message_read_status_message_id_user_id_key UNIQUE (message_id, user_id),
  CONSTRAINT message_read_status_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  CONSTRAINT message_read_status_message_id_fkey FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  CONSTRAINT message_read_status_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX idx_msg_read_conv_user ON message_read_status USING btree (conversation_id, user_id);

CREATE TABLE notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER,
  title VARCHAR(150) NOT NULL,
  message TEXT NOT NULL,
  type VARCHAR(50) DEFAULT 'info',
  severity VARCHAR(30) NOT NULL DEFAULT 'Medium',
  category VARCHAR(30) NOT NULL DEFAULT 'Alert',
  is_read BOOLEAN NOT NULL DEFAULT false,
  action_url VARCHAR(255) DEFAULT NULL,
  related_entity_type VARCHAR(60) DEFAULT NULL,
  related_entity_id INTEGER,
  created_by INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  advisory_type VARCHAR(100) DEFAULT NULL,
  CONSTRAINT notifications_category_check CHECK (category::text = ANY (ARRAY['Alert'::character varying, 'Dispatch'::character varying, 'General'::character varying, 'Report'::character varying, 'Rescue'::character varying, 'Broadcast'::character varying, 'System'::character varying, 'Incident'::character varying]::text[])),
  CONSTRAINT notifications_severity_check CHECK (severity::text = ANY (ARRAY['Low'::character varying, 'Medium'::character varying, 'Moderate'::character varying, 'High'::character varying, 'Critical'::character varying, 'Info'::character varying, 'Advisory'::character varying, 'Warning'::character varying]::text[])),
  CONSTRAINT notifications_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_notifications_created ON notifications USING btree (created_at);
CREATE INDEX idx_notifications_severity ON notifications USING btree (severity);
CREATE UNIQUE INDEX uq_notifications_incident_resolved ON notifications USING btree (related_entity_type, related_entity_id) WHERE (((related_entity_type)::text = 'incident_resolved'::text) AND (related_entity_id IS NOT NULL));

CREATE TABLE notification_recipients (
  id BIGSERIAL PRIMARY KEY,
  notification_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  CONSTRAINT notification_recipients_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE RESTRICT,
  CONSTRAINT notification_recipients_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_notif_recip_user ON notification_recipients USING btree (user_id, is_read);
CREATE UNIQUE INDEX uq_notification_recipients_pair ON notification_recipients USING btree (notification_id, user_id);

CREATE TABLE password_assistance_tickets (
  id SERIAL PRIMARY KEY,
  ticket_reference VARCHAR(40) NOT NULL,
  user_id INTEGER,
  submitted_name VARCHAR(120) NOT NULL,
  submitted_email VARCHAR(255) NOT NULL,
  account_role VARCHAR(30) NOT NULL,
  description TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'pending',
  reviewed_by INTEGER,
  reviewed_at TIMESTAMPTZ,
  decision_reason TEXT,
  password_reset_at TIMESTAMPTZ,
  request_ip VARCHAR(45) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  submitted_phone VARCHAR(30) DEFAULT NULL,
  CONSTRAINT password_assistance_tickets_ticket_reference_key UNIQUE (ticket_reference),
  CONSTRAINT password_assistance_tickets_account_role_check CHECK (account_role::text = ANY (ARRAY['resident'::character varying, 'responder'::character varying]::text[])),
  CONSTRAINT password_assistance_tickets_status_check CHECK (status::text = ANY (ARRAY['pending'::character varying, 'in_review'::character varying, 'approved'::character varying, 'rejected'::character varying, 'resolved'::character varying]::text[])),
  CONSTRAINT password_assistance_tickets_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT password_assistance_tickets_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_pat_email_lower ON password_assistance_tickets USING btree (lower((submitted_email)::text));
CREATE INDEX idx_pat_status_created ON password_assistance_tickets USING btree (status, created_at DESC);
CREATE INDEX idx_pat_user_id ON password_assistance_tickets USING btree (user_id) WHERE (user_id IS NOT NULL);

CREATE TABLE rescue_attachments (
  id SERIAL PRIMARY KEY,
  rescue_id INTEGER NOT NULL,
  file_url VARCHAR(255) NOT NULL,
  file_name VARCHAR(150) NOT NULL,
  file_type VARCHAR(50) DEFAULT NULL,
  file_size INTEGER,
  uploaded_by INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  evidence_type VARCHAR(50) NOT NULL DEFAULT 'resident_submission',
  assignment_id INTEGER,
  file_data BYTEA,
  CONSTRAINT rescue_attachments_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES rescue_assignments(id) ON DELETE SET NULL,
  CONSTRAINT rescue_attachments_rescue_id_fkey FOREIGN KEY (rescue_id) REFERENCES rescue_requests(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_attachments_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_rescue_attachments_rescue ON rescue_attachments USING btree (rescue_id);

CREATE TABLE rescue_categories (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  display_label VARCHAR(160),
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rescue_categories_name_key UNIQUE (name)
);

CREATE TABLE rescue_outcomes (
  id SERIAL PRIMARY KEY,
  rescue_id INTEGER NOT NULL,
  responder_user_id INTEGER NOT NULL,
  primary_outcome VARCHAR(40) NOT NULL,
  total_rescued SMALLINT NOT NULL DEFAULT 0,
  first_aid_count SMALLINT NOT NULL DEFAULT 0,
  hospital_transport_count SMALLINT NOT NULL DEFAULT 0,
  medical_facility_count SMALLINT NOT NULL DEFAULT 0,
  evacuation_center_count SMALLINT NOT NULL DEFAULT 0,
  still_assisting_count SMALLINT NOT NULL DEFAULT 0,
  first_aid_actions TEXT,
  further_medical_recommended BOOLEAN NOT NULL DEFAULT false,
  transport_required BOOLEAN NOT NULL DEFAULT false,
  other_description TEXT,
  admin_coordination_required BOOLEAN NOT NULL DEFAULT false,
  operational_notes TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT rescue_outcomes_rescue_id_key UNIQUE (rescue_id),
  CONSTRAINT rescue_outcomes_evacuation_center_count_check CHECK (evacuation_center_count >= 0),
  CONSTRAINT rescue_outcomes_first_aid_count_check CHECK (first_aid_count >= 0),
  CONSTRAINT rescue_outcomes_hospital_transport_count_check CHECK (hospital_transport_count >= 0),
  CONSTRAINT rescue_outcomes_medical_facility_count_check CHECK (medical_facility_count >= 0),
  CONSTRAINT rescue_outcomes_primary_outcome_check CHECK (primary_outcome::text = ANY (ARRAY['first_aid'::character varying, 'hospital'::character varying, 'medical_facility'::character varying, 'evacuation_center'::character varying, 'other'::character varying]::text[])),
  CONSTRAINT rescue_outcomes_still_assisting_count_check CHECK (still_assisting_count >= 0),
  CONSTRAINT rescue_outcomes_total_rescued_check CHECK (total_rescued >= 0),
  CONSTRAINT rescue_outcomes_rescue_id_fkey FOREIGN KEY (rescue_id) REFERENCES rescue_requests(id) ON DELETE CASCADE,
  CONSTRAINT rescue_outcomes_responder_user_id_fkey FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_rescue_outcomes_outcome ON rescue_outcomes USING btree (primary_outcome);
CREATE INDEX idx_rescue_outcomes_rescue ON rescue_outcomes USING btree (rescue_id);

CREATE TABLE rescue_status_history (
  id BIGSERIAL PRIMARY KEY,
  rescue_id INTEGER NOT NULL,
  old_status VARCHAR(40) DEFAULT NULL,
  new_status VARCHAR(40) NOT NULL,
  changed_by INTEGER NOT NULL,
  work_notes TEXT,
  photo_url VARCHAR(255) DEFAULT NULL,
  is_internal_only BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT rescue_status_history_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_status_history_rescue_id_fkey FOREIGN KEY (rescue_id) REFERENCES rescue_requests(id) ON DELETE RESTRICT
);
CREATE INDEX idx_rescue_history_rescue ON rescue_status_history USING btree (rescue_id);

CREATE TABLE rescue_transports (
  id SERIAL PRIMARY KEY,
  rescue_id INTEGER NOT NULL,
  responder_user_id INTEGER NOT NULL,
  destination_category VARCHAR(30) NOT NULL,
  hospital_id INTEGER,
  evacuation_center_id INTEGER,
  destination_name VARCHAR(180) NOT NULL,
  destination_facility_type VARCHAR(50) NOT NULL,
  destination_latitude NUMERIC(10, 8) DEFAULT NULL::numeric,
  destination_longitude NUMERIC(11, 8) DEFAULT NULL::numeric,
  people_count SMALLINT,
  people_count_category VARCHAR(20) NOT NULL DEFAULT 'exact',
  route_distance_meters INTEGER,
  route_duration_seconds INTEGER,
  transport_status VARCHAR(30) NOT NULL DEFAULT 'Pending',
  started_at TIMESTAMPTZ,
  arrived_at TIMESTAMPTZ,
  handed_over_at TIMESTAMPTZ,
  handover_confirmed BOOLEAN NOT NULL DEFAULT false,
  handover_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT rescue_transports_destination_category_check CHECK (destination_category::text = ANY (ARRAY['hospital'::character varying, 'medical_facility'::character varying, 'evacuation_center'::character varying]::text[])),
  CONSTRAINT rescue_transports_people_count_category_check CHECK (people_count_category::text = ANY (ARRAY['exact'::character varying, 'more_than_10'::character varying, 'unknown'::character varying]::text[])),
  CONSTRAINT rescue_transports_people_count_check CHECK (people_count IS NULL OR people_count >= 1),
  CONSTRAINT rescue_transports_transport_status_check CHECK (transport_status::text = ANY (ARRAY['Pending'::character varying, 'In Transit'::character varying, 'Arrived'::character varying, 'Handed Over'::character varying, 'Cancelled'::character varying]::text[])),
  CONSTRAINT rescue_transports_evacuation_center_id_fkey FOREIGN KEY (evacuation_center_id) REFERENCES evacuation_centers(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_transports_hospital_id_fkey FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_transports_rescue_id_fkey FOREIGN KEY (rescue_id) REFERENCES rescue_requests(id) ON DELETE CASCADE,
  CONSTRAINT rescue_transports_responder_user_id_fkey FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_rescue_transports_rescue ON rescue_transports USING btree (rescue_id);
CREATE INDEX idx_rescue_transports_status ON rescue_transports USING btree (transport_status);

CREATE TABLE rescue_updates (
  id BIGSERIAL PRIMARY KEY,
  rescue_id INTEGER NOT NULL,
  responder_user_id INTEGER NOT NULL,
  status_update VARCHAR(40) NOT NULL,
  work_notes TEXT NOT NULL,
  photo_url VARCHAR(255) DEFAULT NULL,
  is_internal_only BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT rescue_updates_rescue_id_fkey FOREIGN KEY (rescue_id) REFERENCES rescue_requests(id) ON DELETE RESTRICT,
  CONSTRAINT rescue_updates_responder_user_id_fkey FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_rescue_updates_created ON rescue_updates USING btree (created_at);
CREATE INDEX idx_rescue_updates_privacy ON rescue_updates USING btree (is_internal_only);
CREATE INDEX idx_rescue_updates_rescue ON rescue_updates USING btree (rescue_id);
CREATE INDEX idx_rescue_updates_responder ON rescue_updates USING btree (responder_user_id);

CREATE TABLE resident_verification_applications (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'pending_verification',
  id_photo_path VARCHAR(500) NOT NULL,
  id_photo_mime VARCHAR(80) NOT NULL,
  id_photo_size INTEGER NOT NULL,
  selfie_photo_path VARCHAR(500) NOT NULL,
  selfie_photo_mime VARCHAR(80) NOT NULL,
  selfie_photo_size INTEGER NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by INTEGER,
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  retention_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  email_verified BOOLEAN NOT NULL DEFAULT false,
  email_verified_at TIMESTAMPTZ,
  CONSTRAINT resident_verification_applications_user_id_key UNIQUE (user_id),
  CONSTRAINT resident_verification_applications_status_check CHECK (status::text = ANY (ARRAY['pending_verification'::character varying, 'active'::character varying, 'rejected'::character varying]::text[])),
  CONSTRAINT resident_verification_applications_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT resident_verification_applications_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX idx_res_verif_status_submitted ON resident_verification_applications USING btree (status, submitted_at DESC);

CREATE TABLE responder_assignment_history (
  id BIGSERIAL PRIMARY KEY,
  responder_user_id INTEGER NOT NULL,
  assignment_type VARCHAR(20) NOT NULL,
  rescue_id INTEGER,
  incident_id INTEGER,
  status VARCHAR(40) NOT NULL,
  notes TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT responder_assignment_history_assignment_type_check CHECK (assignment_type::text = ANY (ARRAY['rescue'::character varying, 'incident'::character varying]::text[])),
  CONSTRAINT responder_assignment_history_incident_id_fkey FOREIGN KEY (incident_id) REFERENCES reports(id) ON DELETE RESTRICT,
  CONSTRAINT responder_assignment_history_rescue_id_fkey FOREIGN KEY (rescue_id) REFERENCES rescue_requests(id) ON DELETE RESTRICT,
  CONSTRAINT responder_assignment_history_responder_user_id_fkey FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_resp_hist_responder ON responder_assignment_history USING btree (responder_user_id);
CREATE INDEX idx_resp_hist_type ON responder_assignment_history USING btree (assignment_type);

CREATE TABLE responder_profiles (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  badge_number VARCHAR(50) NOT NULL,
  callsign VARCHAR(50) DEFAULT NULL,
  assigned_unit VARCHAR(120) NOT NULL,
  department VARCHAR(120) NOT NULL DEFAULT 'Barangay Bayanan Emergency Operations',
  specialization VARCHAR(100) DEFAULT NULL,
  organization VARCHAR(150) DEFAULT NULL,
  custom_organization VARCHAR(150) DEFAULT NULL,
  designation VARCHAR(120) DEFAULT NULL,
  service_id VARCHAR(80) DEFAULT NULL,
  availability_status VARCHAR(20) NOT NULL DEFAULT 'Off Duty',
  current_latitude NUMERIC(10, 8) DEFAULT NULL::numeric,
  current_longitude NUMERIC(11, 8) DEFAULT NULL::numeric,
  last_location_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT responder_profiles_badge_number_key UNIQUE (badge_number),
  CONSTRAINT responder_profiles_user_id_key UNIQUE (user_id),
  CONSTRAINT responder_profiles_availability_status_check CHECK (availability_status::text = ANY (ARRAY['On Duty'::character varying, 'Off Duty'::character varying, 'Unavailable'::character varying]::text[])),
  CONSTRAINT responder_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_responder_availability ON responder_profiles USING btree (availability_status);

CREATE TABLE role_sequences (
  role_id INTEGER NOT NULL PRIMARY KEY,
  role_name VARCHAR(50) NOT NULL,
  prefix VARCHAR(10) NOT NULL,
  next_val INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT role_sequences_prefix_key UNIQUE (prefix),
  CONSTRAINT role_sequences_role_name_key UNIQUE (role_name),
  CONSTRAINT role_sequences_next_val_check CHECK (next_val >= 1),
  CONSTRAINT role_sequences_role_id_fkey FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE RESTRICT
);

CREATE TABLE system_settings (
  id SERIAL PRIMARY KEY,
  setting_key VARCHAR(100) NOT NULL,
  category VARCHAR(30) NOT NULL DEFAULT 'system',
  setting_value TEXT,
  description VARCHAR(255) DEFAULT NULL,
  is_protected BOOLEAN NOT NULL DEFAULT true,
  updated_by INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT system_settings_setting_key_key UNIQUE (setting_key),
  CONSTRAINT system_settings_category_check CHECK (category::text = ANY (ARRAY['eoc'::character varying, 'evacuation'::character varying, 'dispatch'::character varying, 'system'::character varying]::text[])),
  CONSTRAINT system_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_settings_category ON system_settings USING btree (category);
CREATE INDEX idx_settings_key ON system_settings USING btree (setting_key);

CREATE TABLE user_profiles (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  first_name VARCHAR(80) NOT NULL,
  middle_name VARCHAR(80) DEFAULT NULL,
  last_name VARCHAR(80) NOT NULL,
  phone_number VARCHAR(30) DEFAULT NULL,
  street_address VARCHAR(255) DEFAULT NULL,
  barangay VARCHAR(100) NOT NULL DEFAULT 'Barangay Bayanan',
  city VARCHAR(100) NOT NULL DEFAULT 'Muntinlupa City',
  province VARCHAR(100) NOT NULL DEFAULT 'Metro Manila',
  postal_code VARCHAR(20) DEFAULT NULL,
  verification_status VARCHAR(40) NOT NULL DEFAULT 'Unverified Resident',
  barangay_id_number VARCHAR(60) DEFAULT NULL,
  household_members_count SMALLINT NOT NULL DEFAULT 1,
  emergency_contact_name VARCHAR(120) DEFAULT NULL,
  emergency_contact_relationship VARCHAR(60) DEFAULT NULL,
  emergency_contact_phone VARCHAR(30) DEFAULT NULL,
  medical_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  location_verification_status VARCHAR(32) NOT NULL DEFAULT 'pending_review',
  location_verification_method VARCHAR(32) NOT NULL DEFAULT 'none',
  location_accuracy_meters NUMERIC(8, 2),
  location_boundary_distance_meters NUMERIC(10, 2),
  location_verified_lat NUMERIC(10, 7),
  location_verified_lng NUMERIC(10, 7),
  location_verified_at TIMESTAMPTZ,
  location_verified_by INTEGER,
  location_review_reason TEXT,
  CONSTRAINT user_profiles_user_id_key UNIQUE (user_id),
  CONSTRAINT user_profiles_household_members_count_check CHECK (household_members_count >= 1),
  CONSTRAINT user_profiles_location_verification_method_check CHECK (location_verification_method::text = ANY (ARRAY['none'::character varying, 'gps'::character varying, 'manual_admin'::character varying]::text[])),
  CONSTRAINT user_profiles_location_verification_status_check CHECK (location_verification_status::text = ANY (ARRAY['verified'::character varying, 'outside_boundary'::character varying, 'pending_review'::character varying, 'gps_denied'::character varying, 'gps_unavailable'::character varying, 'retry_required'::character varying]::text[])),
  CONSTRAINT user_profiles_verification_status_check CHECK (verification_status::text = ANY (ARRAY['Unverified Resident'::character varying, 'Verified Resident'::character varying]::text[])),
  CONSTRAINT user_profiles_location_verified_by_fkey FOREIGN KEY (location_verified_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT user_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);

-- ============================================================================
-- PL/pgSQL FUNCTIONS & TRIGGERS
-- ============================================================================

CREATE OR REPLACE FUNCTION fn_emergency_broadcast_logs_protect()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Deletion of immutable records in emergency_broadcast_logs is prohibited.';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.message IS DISTINCT FROM OLD.message
    OR NEW.category_id IS DISTINCT FROM OLD.category_id
    OR NEW.advisory_type IS DISTINCT FROM OLD.advisory_type
    OR NEW.target_scope IS DISTINCT FROM OLD.target_scope
    OR NEW.target_zones IS DISTINCT FROM OLD.target_zones
    OR NEW.recipients_count IS DISTINCT FROM OLD.recipients_count
    OR NEW.authorized_by IS DISTINCT FROM OLD.authorized_by
    OR NEW.broadcasted_at IS DISTINCT FROM OLD.broadcasted_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.location_coverage IS DISTINCT FROM OLD.location_coverage
    OR NEW.latitude IS DISTINCT FROM OLD.latitude
    OR NEW.longitude IS DISTINCT FROM OLD.longitude
    OR NEW.location_address IS DISTINCT FROM OLD.location_address THEN
    RAISE EXCEPTION 'Modification of immutable broadcast fields in emergency_broadcast_logs is prohibited.';
  END IF;

  IF OLD.status IN ('Expired', 'Cancelled') AND (NEW.status = 'Active' OR NEW.is_active = TRUE) THEN
    RAISE EXCEPTION 'Expired or cancelled broadcast alerts cannot be reactivated.';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_prevent_audit_modification()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'Modification or deletion of immutable audit/history records in % is prohibited.', TG_TABLE_NAME;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_users_sync_role()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_role_name VARCHAR(50);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF (NEW.role_id IS NULL OR NEW.role_id = 3) AND NEW.role IS NOT NULL THEN
      NEW.role_id := CASE NEW.role
        WHEN 'admin' THEN 1
        WHEN 'responder' THEN 2
        WHEN 'resident' THEN 3
        ELSE NULL
      END;
    END IF;
    IF NEW.role_id IS NULL THEN
      NEW.role_id := 3;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.role_id IS DISTINCT FROM OLD.role_id AND NEW.role IS DISTINCT FROM OLD.role THEN
      IF (NEW.role_id = 1 AND NEW.role <> 'admin')
         OR (NEW.role_id = 2 AND NEW.role <> 'responder')
         OR (NEW.role_id = 3 AND NEW.role <> 'resident') THEN
        RAISE EXCEPTION 'Conflicting simultaneous update to users.role_id and users.role';
      END IF;
    ELSIF NEW.role IS DISTINCT FROM OLD.role AND NEW.role_id = OLD.role_id THEN
      NEW.role_id := CASE NEW.role
        WHEN 'admin' THEN 1
        WHEN 'responder' THEN 2
        WHEN 'resident' THEN 3
        ELSE NULL
      END;
    END IF;
  END IF;

  SELECT name INTO v_role_name FROM roles WHERE id = NEW.role_id LIMIT 1;
  IF v_role_name IS NULL OR NEW.role_id NOT IN (1, 2, 3) THEN
    RAISE EXCEPTION 'Unauthorized or non-existent role_id. Only Administrator (1), Responder (2), and Resident (3) are permitted.';
  END IF;

  IF TG_OP = 'INSERT' AND NEW.role IS NOT NULL THEN
    IF (NEW.role_id = 1 AND NEW.role <> 'admin')
       OR (NEW.role_id = 2 AND NEW.role <> 'responder')
       OR (NEW.role_id = 3 AND NEW.role <> 'resident') THEN
      RAISE EXCEPTION 'Role mismatch between users.role_id and users.role on INSERT';
    END IF;
  END IF;

  NEW.role := CASE NEW.role_id
    WHEN 1 THEN 'admin'
    WHEN 2 THEN 'responder'
    ELSE 'resident'
  END;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_users_user_code_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.user_code IS NOT NULL AND NEW.user_code IS NOT NULL AND NEW.user_code <> OLD.user_code THEN
    RAISE EXCEPTION 'user_code is permanent and immutable; it cannot be modified once assigned.';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_account_status_history_immutable BEFORE DELETE OR UPDATE ON account_status_history FOR EACH ROW EXECUTE FUNCTION fn_prevent_audit_modification();
CREATE TRIGGER trg_audit_logs_immutable BEFORE DELETE OR UPDATE ON audit_logs FOR EACH ROW EXECUTE FUNCTION fn_prevent_audit_modification();
CREATE TRIGGER trg_auth_security_logs_immutable BEFORE DELETE OR UPDATE ON auth_security_logs FOR EACH ROW EXECUTE FUNCTION fn_prevent_audit_modification();
CREATE TRIGGER trg_emergency_broadcast_logs_immutable BEFORE DELETE OR UPDATE ON emergency_broadcast_logs FOR EACH ROW EXECUTE FUNCTION fn_emergency_broadcast_logs_protect();
CREATE TRIGGER trg_evacuation_centers_updated_at BEFORE UPDATE ON evacuation_centers FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_evacuation_routes_updated_at BEFORE UPDATE ON evacuation_routes FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_hospitals_updated_at BEFORE UPDATE ON hospitals FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_incident_status_history_immutable BEFORE DELETE OR UPDATE ON incident_status_history FOR EACH ROW EXECUTE FUNCTION fn_prevent_audit_modification();
CREATE TRIGGER trg_reports_updated_at BEFORE UPDATE ON reports FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_rescue_requests_updated_at BEFORE UPDATE ON rescue_requests FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_rescue_status_history_immutable BEFORE DELETE OR UPDATE ON rescue_status_history FOR EACH ROW EXECUTE FUNCTION fn_prevent_audit_modification();
CREATE TRIGGER trg_responder_profiles_updated_at BEFORE UPDATE ON responder_profiles FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_role_sequences_updated_at BEFORE UPDATE ON role_sequences FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_system_settings_updated_at BEFORE UPDATE ON system_settings FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_user_profiles_updated_at BEFORE UPDATE ON user_profiles FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_users_sync_role_insert BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION fn_users_sync_role();
CREATE TRIGGER trg_users_sync_role_update BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION fn_users_sync_role();
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_users_user_code_immutable BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION fn_users_user_code_immutable();

-- ============================================================================
-- SUPABASE-MANAGED CONFIGURATION (SEPARATE FROM CORE PORTABLE DDL)
-- ============================================================================
-- Note: Supabase manages auth.*, storage.*, realtime.*, and vault.* schemas.
-- Run the statements below ONLY in a Supabase environment:
--
-- ALTER TABLE account_status_history ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE auth_security_logs ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE conversation_participants ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE emergency_broadcast_logs ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE evacuation_center_facilities ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE evacuation_centers ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE evacuation_route_waypoints ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE evacuation_routes ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE hospitals ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE incident_assignments ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE incident_attachments ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE incident_categories ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE incident_status_history ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE incident_updates ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE message_read_status ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE notification_recipients ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE rescue_assignments ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE rescue_attachments ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE rescue_outcomes ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE rescue_requests ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE rescue_status_history ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE rescue_transports ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE rescue_updates ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE responder_assignment_history ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE responder_profiles ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE role_sequences ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE system_settings ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE users ENABLE ROW LEVEL SECURITY;
--
-- Storage Buckets (storage.buckets):
--   Bucket: incident-evidence (public=false, file_size_limit=10485760)
--   Bucket: rescue-completion-evidence (public=false, file_size_limit=10485760)
--   Bucket: rescue-evidence (public=false, file_size_limit=10485760)
--   Bucket: resident-identity-docs (public=false, file_size_limit=5242880)
--
-- Storage RLS Policies (storage.objects):
--   objects.geosafe_incident_evidence_owner_insert (INSERT, roles={authenticated})
--   objects.geosafe_incident_evidence_owner_select (SELECT, roles={authenticated})
--   objects.geosafe_rescue_completion_deny_direct (ALL, roles={anon,authenticated})
--   objects.geosafe_rescue_evidence_owner_insert (INSERT, roles={authenticated})
--   objects.geosafe_rescue_evidence_owner_select (SELECT, roles={authenticated})
