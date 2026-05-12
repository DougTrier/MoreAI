-- Add UNIQUE constraint on agent_contracts.agent_id to support ON CONFLICT upserts.
DROP INDEX IF EXISTS idx_agent_contracts_agent_id;
CREATE UNIQUE INDEX idx_agent_contracts_agent_id ON agent_contracts(agent_id);
