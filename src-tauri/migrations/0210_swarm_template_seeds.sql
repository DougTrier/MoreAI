-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
--
-- 0210_swarm_template_seeds.sql — Swarm Template Columns + Seed Data
-- ====================================================================
-- Adds template-specific columns to swarm_configurations and seeds
-- 8 ready-to-run named Swarm Templates. The original 0182 schema only
-- had mode/intent/gpu_lanes/ram_lanes/api_lanes columns. Templates need
-- name, description, lanes_json, and is_template.
--
-- IMMUTABLE: Do not modify this file after applying.

ALTER TABLE swarm_configurations ADD COLUMN is_template INTEGER NOT NULL DEFAULT 0;
ALTER TABLE swarm_configurations ADD COLUMN name TEXT;
ALTER TABLE swarm_configurations ADD COLUMN description TEXT;
ALTER TABLE swarm_configurations ADD COLUMN lanes_json TEXT;

INSERT OR IGNORE INTO swarm_configurations (id, mode, intent, gpu_lanes, ram_lanes, api_lanes, vram_budget_mb, ram_budget_mb, name, description, lanes_json, is_template, created_at) VALUES
('temp-1', 'full', 'code',    '[]', '[]', '[]', 0, 0, 'Code Builder Swarm',      'Planner designs the solution, Coder implements it, Critic finds flaws, Tester validates it.',                                                             '[{"role":"Planner"},{"role":"Coder"},{"role":"Critic"},{"role":"Tester"}]',                                  1, datetime('now')),
('temp-2', 'full', 'general', '[]', '[]', '[]', 0, 0, 'Security Audit Swarm',    'Scanner finds vulnerabilities, Exploiter tests them, Reporter documents findings, Patcher proposes fixes.',                                                 '[{"role":"Scanner"},{"role":"Exploiter"},{"role":"Reporter"},{"role":"Patcher"}]',                           1, datetime('now')),
('temp-3', 'full', 'writing', '[]', '[]', '[]', 0, 0, 'Documentation Swarm',     'Extractor pulls facts from source, Writer drafts the docs, i18n Translator prepares multilingual versions, Publisher formats for delivery.',               '[{"role":"Extractor"},{"role":"Writer"},{"role":"i18n Translator"},{"role":"Publisher"}]',                   1, datetime('now')),
('temp-4', 'full', 'code',    '[]', '[]', '[]', 0, 0, 'Release Candidate Swarm', 'Tester runs test suites, Performance measures benchmarks, Security checks for issues, Changelog writes the release notes.',                                 '[{"role":"Tester"},{"role":"Performance Analyst"},{"role":"Security Reviewer"},{"role":"Changelog Writer"}]', 1, datetime('now')),
('temp-5', 'full', 'general', '[]', '[]', '[]', 0, 0, 'Research Swarm',          'Researcher gathers sources, Analyst extracts insights, Synthesizer combines findings, Editor polishes the report.',                                         '[{"role":"Researcher"},{"role":"Analyst"},{"role":"Synthesizer"},{"role":"Editor"}]',                        1, datetime('now')),
('temp-6', 'full', 'code',    '[]', '[]', '[]', 0, 0, 'Refactor Swarm',          'Auditor identifies problems, Refactorer rewrites cleanly, Validator proves equivalence, Reviewer confirms quality.',                                        '[{"role":"Auditor"},{"role":"Refactorer"},{"role":"Validator"},{"role":"Reviewer"}]',                        1, datetime('now')),
('temp-7', 'full', 'general', '[]', '[]', '[]', 0, 0, 'Red Team Swarm',          'Builder creates the artifact, Adversary attacks it, Auditor scores the result, Gatekeeper decides pass or fail.',                                           '[{"role":"Builder"},{"role":"Adversary"},{"role":"Auditor"},{"role":"Gatekeeper"}]',                         1, datetime('now')),
('temp-8', 'full', 'general', '[]', '[]', '[]', 0, 0, 'UI Polish Swarm',         'Designer proposes visual improvements, Coder implements them, Accessibility checker finds a11y issues, Reviewer confirms quality.',                         '[{"role":"Designer"},{"role":"Coder"},{"role":"Accessibility Checker"},{"role":"Reviewer"}]',                1, datetime('now'));
