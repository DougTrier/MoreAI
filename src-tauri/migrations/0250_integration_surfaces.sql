-- Migration 0250 — Integration Surfaces (Phase 8)
-- Extends cli_integrations with category, webhook support, and config_json.
-- Seeds all Phase 8 integration entries (communication, dev tools,
-- automation, enterprise, browser, OS).

-- Extend existing cli_integrations table.
ALTER TABLE cli_integrations ADD COLUMN category    TEXT NOT NULL DEFAULT 'general';
ALTER TABLE cli_integrations ADD COLUMN webhook_secret TEXT;          -- HMAC key for inbound webhooks
ALTER TABLE cli_integrations ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}';

-- Back-fill category for integrations seeded by migration 0225.
UPDATE cli_integrations SET category = 'ai_desktop'  WHERE app_name IN ('claude-desktop','copilot','chatgpt-desktop','antigravity');
UPDATE cli_integrations SET category = 'local_model' WHERE app_name IN ('lm-studio','ollama');
UPDATE cli_integrations SET category = 'ide'         WHERE app_name IN ('cursor','continue-dev','aider','open-interpreter');

-- Phase 8.1 — Communication & Calendar
INSERT OR IGNORE INTO cli_integrations (id, app_name, transport, category) VALUES
    ('int-outlook',         'outlook',          'oauth_api',    'communication'),
    ('int-gmail',           'gmail',            'oauth_api',    'communication'),
    ('int-slack',           'slack',            'oauth_api',    'communication'),
    ('int-teams',           'teams',            'oauth_api',    'communication'),
    ('int-outlook-cal',     'outlook-calendar', 'oauth_api',    'communication'),
    ('int-gcal',            'google-calendar',  'oauth_api',    'communication');

-- Phase 8.2 — Development & Project Tools
INSERT OR IGNORE INTO cli_integrations (id, app_name, transport, category) VALUES
    ('int-github',          'github',           'oauth_api',    'devtools'),
    ('int-gitlab',          'gitlab',           'oauth_api',    'devtools'),
    ('int-jira',            'jira',             'oauth_api',    'devtools'),
    ('int-linear',          'linear',           'oauth_api',    'devtools'),
    ('int-figma',           'figma',            'oauth_api',    'devtools'),
    ('int-postman',         'postman',          'collection',   'devtools'),
    ('int-confluence',      'confluence',       'oauth_api',    'devtools'),
    ('int-notion',          'notion',           'oauth_api',    'devtools');

-- Phase 8.3 — Workflow Automation Bridges
INSERT OR IGNORE INTO cli_integrations (id, app_name, transport, category) VALUES
    ('int-n8n',             'n8n',              'webhook',      'automation'),
    ('int-zapier',          'zapier',           'webhook',      'automation'),
    ('int-make',            'make',             'webhook',      'automation'),
    ('int-power-automate',  'power-automate',   'webhook',      'automation');

-- Phase 8.4 — Enterprise Systems
INSERT OR IGNORE INTO cli_integrations (id, app_name, transport, category) VALUES
    ('int-servicenow',      'servicenow',       'rest_api',     'enterprise'),
    ('int-salesforce',      'salesforce',       'oauth_api',    'enterprise'),
    ('int-sap',             'sap',              'odata',        'enterprise'),
    ('int-active-directory','active-directory', 'ldap',         'enterprise'),
    ('int-sharepoint',      'sharepoint',       'oauth_api',    'enterprise');

-- Phase 7.6 — Browser nodes (Multi-Browser Mesh)
INSERT OR IGNORE INTO cli_integrations (id, app_name, transport, category) VALUES
    ('int-browser-chrome',  'browser-chrome',   'websocket',    'browser'),
    ('int-browser-edge',    'browser-edge',     'websocket',    'browser'),
    ('int-browser-firefox', 'browser-firefox',  'websocket',    'browser'),
    ('int-browser-brave',   'browser-brave',    'websocket',    'browser'),
    ('int-browser-webview', 'browser-webview2', 'internal',     'browser');

-- Phase 8.6 — Data & Analytics
INSERT OR IGNORE INTO cli_integrations (id, app_name, transport, category) VALUES
    ('int-db-proxy',        'database-proxy',   'internal',     'data'),
    ('int-prometheus',      'prometheus',       'rest_api',     'data'),
    ('int-elasticsearch',   'elasticsearch',    'rest_api',     'data');
