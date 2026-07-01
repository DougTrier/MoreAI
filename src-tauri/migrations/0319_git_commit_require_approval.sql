-- Require explicit user approval before an agent can run git commit via run_command.
-- The more-specific "git commit *" pattern overrides the broad "git *" allow rule
-- via the scoring tie-break: longer pattern length wins when base scores are equal.
INSERT OR IGNORE INTO agent_command_policies
    (id, command_pattern, action, actor_scope, reason, audit_chain, created_at, updated_at)
VALUES
    ('policy-require-git-commit',
     'git commit *',
     'require_approval',
     'all',
     'Agent git commit — requires explicit user approval before committing to source control',
     1,
     datetime('now'),
     datetime('now')),
    ('policy-require-git-push',
     'git push *',
     'require_approval',
     'all',
     'Agent git push — requires explicit user approval before pushing to a remote',
     1,
     datetime('now'),
     datetime('now')),
    ('policy-require-git-reset',
     'git reset *',
     'require_approval',
     'all',
     'Agent git reset — requires explicit user approval for history rewriting',
     1,
     datetime('now'),
     datetime('now')),
    ('policy-require-git-rebase',
     'git rebase *',
     'require_approval',
     'all',
     'Agent git rebase — requires explicit user approval for history rewriting',
     1,
     datetime('now'),
     datetime('now'));
