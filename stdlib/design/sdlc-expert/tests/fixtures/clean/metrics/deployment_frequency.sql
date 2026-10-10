-- deployment_frequency — reproducible from raw data, percentiles not means.
-- Derived from the change record (L9), which already carries every field needed.
SELECT date_trunc('week', deployed_at) AS week,
       count(*)                        AS n,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY deployed_at - first_commit_at) AS p50,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY deployed_at - first_commit_at) AS p90
FROM   change_records
WHERE  environment = 'production' AND service = 'invoice-service'
GROUP  BY 1
ORDER  BY 1;
