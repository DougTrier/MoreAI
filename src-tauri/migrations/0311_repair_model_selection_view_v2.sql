-- Copyright 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0311 - Repair model_selection_view_v2 probe join.
-- 0310 correctly avoided editing 0309, but carried forward the historical
-- compatibility-view bug where the latest-probe subquery selected offering_id
-- from probe_results. offering_id belongs to probe_runs, so upgraded profiles
-- could retain a stale/broken view even though the table migrations succeeded.

DROP VIEW IF EXISTS model_selection_view_v2;

CREATE VIEW model_selection_view_v2 AS
SELECT
    o.offering_id,
    o.display_name,
    o.enabled,
    o.availability_status,
    r.route_kind,
    r.locality,
    r.billing_class,
    r.transport_adapter,
    pr.credential_status,
    pr.liveness_status,
    pr.offering_access_status,
    pr.catalog_access_status,
    CASE
        WHEN o.availability_status = 'deprecated' THEN 'hidden'
        WHEN pr.credential_status IN ('invalid', 'missing') THEN 'blocked'
        WHEN pr.liveness_status IN ('timeout', 'error', 'offline') THEN 'blocked'
        WHEN pr.offering_access_status IN ('invalid_credential', 'payment_required', 'forbidden') THEN 'blocked'
        WHEN pr.credential_status = 'unreachable' THEN 'temporarily_unavailable'
        WHEN pr.offering_access_status IN ('rate_limited', 'server_error') THEN 'temporarily_unavailable'
        ELSE 'selectable'
    END AS selection_status
FROM model_offerings o
JOIN routes r ON o.route_id = r.route_id
LEFT JOIN (
    SELECT
        ranked.offering_id,
        ranked.credential_status,
        ranked.liveness_status,
        ranked.offering_access_status,
        ranked.catalog_access_status
    FROM (
        SELECT
            prr.offering_id,
            json_extract(pr.result_json, '$.credential_status') AS credential_status,
            json_extract(pr.result_json, '$.liveness_status') AS liveness_status,
            json_extract(pr.result_json, '$.offering_access_status') AS offering_access_status,
            json_extract(pr.result_json, '$.catalog_access_status') AS catalog_access_status,
            ROW_NUMBER() OVER (
                PARTITION BY prr.offering_id
                ORDER BY prr.started_at DESC, pr.created_at DESC, pr.result_id DESC
            ) AS rn
        FROM probe_results pr
        JOIN probe_runs prr ON pr.run_id = prr.run_id
        WHERE prr.offering_id IS NOT NULL
    ) ranked
    WHERE ranked.rn = 1
) pr ON o.offering_id = pr.offering_id
WHERE o.enabled = 1;
