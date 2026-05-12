-- Enforce append-only semantics on copilot_arbitrations.
-- Audit logs must never be modified or deleted after insert.

CREATE TRIGGER IF NOT EXISTS copilot_arbitrations_no_update
BEFORE UPDATE ON copilot_arbitrations
BEGIN
    SELECT RAISE(ABORT, 'copilot_arbitrations is append-only: UPDATE not permitted');
END;

CREATE TRIGGER IF NOT EXISTS copilot_arbitrations_no_delete
BEFORE DELETE ON copilot_arbitrations
BEGIN
    SELECT RAISE(ABORT, 'copilot_arbitrations is append-only: DELETE not permitted');
END;
