# MoreAI Local State Policy

This directory can contain both curated project context and generated local state.

Tracked:

- `project_memory.md` - curated long-lived project context that helps agents understand prior architectural decisions.

Ignored/generated:

- `workspace_index.json` - generated workspace search/index state.
- `checkpoint.json` - generated session checkpoint state.
- `project_personality.json` - generated local agent preference/personality state.

Generated files must not be used as release inputs and should not be committed.

