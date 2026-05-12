-- Phase 19B — add auth_token column to mcp_connections
ALTER TABLE mcp_connections ADD COLUMN auth_token TEXT;
