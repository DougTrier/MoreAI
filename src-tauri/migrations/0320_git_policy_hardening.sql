-- Harden the broad Git policy row created by earlier builds.
-- Read-only Git commands still win through more-specific allow rows such as
-- "git status *", "git log *", and "git diff *". Unknown or mutating Git
-- commands must ask the user first.
UPDATE agent_command_policies
   SET action = 'require_approval',
       reason = 'Unknown or mutating Git command — requires explicit user approval',
       audit_chain = 1,
       updated_at = datetime('now')
 WHERE id = 'policy-allow-git-all'
   AND command_pattern = 'git *';
