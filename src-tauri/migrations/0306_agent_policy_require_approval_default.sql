-- ARCH-001 follow-up: Change the catch-all deny policy to require_approval so
-- unknown commands surface as a user-facing dialog instead of a silent block.
-- Also add broad git / cargo / npm patterns so common safe commands auto-allow.

-- Change the default catch-all from deny → require_approval
UPDATE agent_command_policies
   SET action     = 'require_approval',
       reason     = 'Unknown command — requires user approval',
       updated_at = datetime('now')
 WHERE id = 'policy-default-deny';

-- Widen git status to allow flags (git status --short, -s, etc.)
UPDATE agent_command_policies
   SET command_pattern = 'git status *',
       updated_at      = datetime('now')
 WHERE id = 'policy-allow-git-st';

-- Broad allow for all git commands (covers branch, show, remote, stash, etc.)
INSERT OR IGNORE INTO agent_command_policies
    (id, command_pattern, action, actor_scope, reason, audit_chain, created_at, updated_at)
VALUES
    ('policy-allow-git-all',    'git *',        'allow', 'all', 'Safe git read/write commands', 0, datetime('now'), datetime('now')),
    ('policy-allow-cargo-test', 'cargo test *', 'allow', 'all', 'Rust test runner',             0, datetime('now'), datetime('now')),
    ('policy-allow-cargo-run',  'cargo run *',  'allow', 'all', 'Rust binary runner',           0, datetime('now'), datetime('now')),
    ('policy-allow-npm-run',    'npm run *',    'allow', 'all', 'npm script runner',            0, datetime('now'), datetime('now')),
    ('policy-allow-npx',        'npx *',        'allow', 'all', 'npx command runner',           0, datetime('now'), datetime('now')),
    ('policy-allow-dir',        'dir *',        'allow', 'all', 'Windows directory listing',    0, datetime('now'), datetime('now')),
    ('policy-allow-dir-bare',   'dir',          'allow', 'all', 'Windows directory listing',    0, datetime('now'), datetime('now')),
    ('policy-allow-type',       'type *',       'allow', 'all', 'Windows file read',            0, datetime('now'), datetime('now'));
