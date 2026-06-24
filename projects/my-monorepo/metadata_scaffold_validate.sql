SELECT 'document_metadata_count' AS check_name, count(*) AS actual, 26 AS expected
FROM document_metadata dm
JOIN projects p ON p.id = dm.project_id
WHERE p.slug = 'my-monorepo';

SELECT 'authority_edges_count' AS check_name, count(*) AS actual, 108 AS expected
FROM authority_edges ae
JOIN projects p ON p.id = ae.project_id
WHERE p.slug = 'my-monorepo';

SELECT 'conflict_refs_count' AS check_name, count(*) AS actual, 15 AS expected
FROM conflict_refs cr
JOIN projects p ON p.id = cr.project_id
WHERE p.slug = 'my-monorepo';

SELECT 'boot_allowlist_count' AS check_name, count(*) AS actual, 7 AS expected
FROM retrieval_allowlist ra
JOIN projects p ON p.id = ra.project_id
WHERE p.slug = 'my-monorepo' AND ra.policy = 'allow_default';

SELECT 'raw_content_ingested_count' AS check_name, count(*) AS actual, 0 AS expected
FROM document_metadata dm
JOIN projects p ON p.id = dm.project_id
WHERE p.slug = 'my-monorepo' AND dm.raw_content_ingested = true;

SELECT 'authority_edges_null_target_count' AS check_name, count(*) AS actual, 0 AS expected
FROM authority_edges ae
JOIN projects p ON p.id = ae.project_id
WHERE p.slug = 'my-monorepo' AND ae.target_path IS NULL;

SELECT 'boot_docs' AS check_name, array_agg(path ORDER BY path) AS paths
FROM retrieval_allowlist ra
JOIN projects p ON p.id = ra.project_id
WHERE p.slug = 'my-monorepo' AND ra.policy = 'allow_default';

SELECT 'stock_conflicts' AS check_name, array_agg(conflict_id ORDER BY conflict_id) AS conflict_ids
FROM conflict_refs cr
JOIN projects p ON p.id = cr.project_id
WHERE p.slug = 'my-monorepo' AND cr.conflict_id IN ('C-013');

SELECT 'payment_conflicts' AS check_name, array_agg(conflict_id ORDER BY conflict_id) AS conflict_ids
FROM conflict_refs cr
JOIN projects p ON p.id = cr.project_id
WHERE p.slug = 'my-monorepo' AND cr.conflict_id IN ('C-001', 'C-002', 'C-009');

SELECT 'rbac_conflicts' AS check_name, array_agg(conflict_id ORDER BY conflict_id) AS conflict_ids
FROM conflict_refs cr
JOIN projects p ON p.id = cr.project_id
WHERE p.slug = 'my-monorepo' AND cr.conflict_id IN ('C-014');
