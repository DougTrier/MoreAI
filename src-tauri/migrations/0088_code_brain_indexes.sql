-- Add missing indexes for Code Brain query performance
CREATE INDEX IF NOT EXISTS idx_solutions_pattern_id ON solutions(pattern_id);
CREATE INDEX IF NOT EXISTS idx_contexts_solution_id ON contexts(solution_id);
CREATE INDEX IF NOT EXISTS idx_cb_variants_parent ON code_brain_variants(parent_fingerprint);
CREATE INDEX IF NOT EXISTS idx_cb_variants_child ON code_brain_variants(child_fingerprint);
