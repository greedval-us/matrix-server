import type { AccessQuery } from './device-access.mts'
import { SEARCH_FIELDS } from '../../modules/search/normalization.mts'
import { invalid, logResultCondition, validateLabel } from './access-policy.mts'
import { accessMetrics, type AnalyticsRows } from './access-metrics.mts'

const backgroundCheck = `(l.\`module\` = 'search' AND l.\`method\` = 'GetIndexStatus'
  OR l.\`module\` = 'records' AND l.\`method\` = 'GetCapabilities')`
const logCounts = `COUNT(*) AS requests,
  COUNT(CASE WHEN l.\`status_code\` = 0 THEN 1 END) AS successes,
  COUNT(CASE WHEN l.\`status_code\` NOT IN (0, 1) THEN 1 END) AS errors,
  COUNT(CASE WHEN l.\`status_code\` = 1 THEN 1 END) AS cancelled`
const checkCount = `COUNT(CASE WHEN ${backgroundCheck} THEN 1 END) AS checks`
const searchRequest = "l.`module` = 'search' AND l.`method` = 'StreamSearch'"
const searchOutcomes = `COUNT(*) AS searchRequests,
  COUNT(CASE WHEN l.\`status_code\` = 0 AND l.\`search_had_matches\` = 1 THEN 1 END) AS withMatches,
  COUNT(CASE WHEN l.\`status_code\` = 0 AND l.\`search_had_matches\` = 0 THEN 1 END) AS withoutMatches`
const keyCounts = `COUNT(*) AS total,
  COUNT(CASE WHEN k.\`activated_at\` IS NOT NULL AND k.\`revoked_at\` IS NULL THEN 1 END) AS bound,
  COUNT(CASE WHEN k.\`activated_at\` IS NULL AND k.\`revoked_at\` IS NULL THEN 1 END) AS pending,
  COUNT(k.\`revoked_at\`) AS revoked`

export class AccessAnalytics {
  private readonly execute: AccessQuery
  constructor(execute: AccessQuery) { this.execute = execute }

  async read(from: string, owner?: string, result = 'all') {
    if (owner !== undefined && validateLabel(owner) !== owner) throw invalid()
    const ownerParams = owner === undefined ? [] : [owner]
    const ownerFilter = owner === undefined ? '' : ' WHERE CAST(k.`label` AS BINARY) = CAST(? AS BINARY)'
    const logFilter = 'WHERE l.`created_at` >= ?' + (ownerFilter
      ? ' AND l.`access_key_id` IN (SELECT k.`id` FROM `access_keys` k' + ownerFilter + ')'
      : '') + (result === 'all' ? '' : ' AND ' + logResultCondition(result))
    const logParams = [from, ...ownerParams]
    const [[keys], [totals], daily, topKeys, owners, operations, errorCodes, search] = await Promise.all([
      this.execute<NonNullable<AnalyticsRows['keys']>>(`
        SELECT ${keyCounts}, COUNT(DISTINCT CAST(k.\`label\` AS BINARY)) AS ownerCount
        FROM \`access_keys\` k${ownerFilter}`, ownerParams),
      this.execute<NonNullable<AnalyticsRows['totals']>>(`
        SELECT ${logCounts}, ${checkCount}, COUNT(DISTINCT l.\`access_key_id\`) AS activeKeys,
          COUNT(DISTINCT CASE WHEN NOT ${backgroundCheck} THEN CAST(k.\`label\` AS BINARY) END) AS activeOwners,
          COALESCE(AVG(l.\`duration_ms\`), 0) AS averageMs, MAX(l.\`created_at\`) AS lastActivity
        FROM \`access_key_logs\` l INNER JOIN \`access_keys\` k ON k.\`id\` = l.\`access_key_id\`
        ${logFilter}`, logParams),
      this.execute<AnalyticsRows['daily'][number]>(`
        SELECT DATE(l.\`created_at\`) AS \`day\`, ${logCounts}, ${checkCount}
        FROM \`access_key_logs\` l ${logFilter}
        GROUP BY \`day\` ORDER BY \`day\``, logParams),
      this.execute<AnalyticsRows['topKeys'][number]>(`
        SELECT k.\`id\`, k.\`label\`, counts.requests, counts.errors
        FROM (
          SELECT l.\`access_key_id\`, ${logCounts}
          FROM \`access_key_logs\` l ${logFilter}
          GROUP BY l.\`access_key_id\` ORDER BY requests DESC, l.\`access_key_id\` LIMIT 10
        ) counts INNER JOIN \`access_keys\` k ON k.\`id\` = counts.\`access_key_id\`
        ORDER BY counts.requests DESC, k.\`id\``, logParams),
      this.execute<AnalyticsRows['owners'][number]>(`
        WITH key_activity AS (
          SELECT l.\`access_key_id\`, ${logCounts}, ${checkCount},
            COUNT(CASE WHEN ${searchRequest} THEN 1 END) AS searchRequests,
            COUNT(CASE WHEN ${searchRequest} AND l.\`status_code\` = 0 AND l.\`search_had_matches\` = 1 THEN 1 END) AS withMatches,
            COUNT(CASE WHEN ${searchRequest} AND l.\`status_code\` = 0 AND l.\`search_had_matches\` = 0 THEN 1 END) AS withoutMatches,
            SUM(l.\`duration_ms\`) AS durationTotal, MAX(l.\`created_at\`) AS lastActivity
          FROM \`access_key_logs\` l ${logFilter}
          GROUP BY l.\`access_key_id\`
        )
        SELECT ANY_VALUE(k.\`label\`) AS label, ${keyCounts}, COUNT(a.\`access_key_id\`) AS activeKeys,
          COALESCE(SUM(a.requests), 0) AS requests, COALESCE(SUM(a.successes), 0) AS successes,
          COALESCE(SUM(a.errors), 0) AS errors, COALESCE(SUM(a.cancelled), 0) AS cancelled,
          COALESCE(SUM(a.checks), 0) AS checks, COALESCE(SUM(a.requests - a.checks), 0) AS actions,
          COALESCE(SUM(a.searchRequests), 0) AS searchRequests,
          COALESCE(SUM(a.withMatches), 0) AS withMatches, COALESCE(SUM(a.withoutMatches), 0) AS withoutMatches,
          COALESCE(SUM(a.durationTotal) / NULLIF(SUM(a.requests), 0), 0) AS averageMs,
          MAX(a.lastActivity) AS lastActivity
        FROM \`access_keys\` k LEFT JOIN key_activity a ON a.\`access_key_id\` = k.\`id\`${ownerFilter}
        GROUP BY CAST(k.\`label\` AS BINARY)
        ORDER BY actions DESC, requests DESC, CAST(k.\`label\` AS BINARY) LIMIT 20`, [...logParams, ...ownerParams]),
      this.execute<AnalyticsRows['operations'][number]>(`
        WITH filtered_logs AS (
          SELECT l.\`module\`, l.\`method\`, l.\`status_code\`, l.\`duration_ms\`, l.\`created_at\`
          FROM \`access_key_logs\` l ${logFilter}
        ), operations AS (
          SELECT l.\`module\`, l.\`method\`, ${logCounts}, AVG(l.\`duration_ms\`) AS averageMs,
            MAX(l.\`created_at\`) AS lastActivity
          FROM filtered_logs l GROUP BY l.\`module\`, l.\`method\`
          ORDER BY requests DESC, l.\`module\`, l.\`method\` LIMIT 50
        ), success_durations AS (
          SELECT l.\`module\`, l.\`method\`, l.\`duration_ms\`, COUNT(*) AS samples
          FROM filtered_logs l INNER JOIN operations o USING (\`module\`, \`method\`)
          WHERE l.\`status_code\` = 0 GROUP BY l.\`module\`, l.\`method\`, l.\`duration_ms\`
        ), ranked_durations AS (
          SELECT \`module\`, \`method\`, \`duration_ms\`,
            SUM(samples) OVER (PARTITION BY \`module\`, \`method\` ORDER BY \`duration_ms\`) AS cumulative,
            SUM(samples) OVER (PARTITION BY \`module\`, \`method\`) AS sampleCount
          FROM success_durations
        ), percentiles AS (
          SELECT \`module\`, \`method\`, MIN(\`duration_ms\`) AS p95SuccessMs
          FROM ranked_durations WHERE cumulative >= CEIL(sampleCount * 0.95) GROUP BY \`module\`, \`method\`
        )
        SELECT o.*, p.p95SuccessMs FROM operations o LEFT JOIN percentiles p USING (\`module\`, \`method\`)
        ORDER BY o.requests DESC, o.\`module\`, o.\`method\``, logParams),
      this.execute<AnalyticsRows['errorCodes'][number]>(`
        SELECT l.\`status_code\` AS code, COUNT(*) AS requests
        FROM \`access_key_logs\` l ${logFilter} AND l.\`status_code\` NOT IN (0, 1)
        GROUP BY l.\`status_code\` ORDER BY requests DESC, code`, logParams),
      this.#readSearchUsage(logFilter, logParams),
    ])
    return accessMetrics({ keys, totals, daily, topKeys, owners, operations, errorCodes, search })
  }

  async #readSearchUsage(logFilter: string, logParams: string[]) {
    return this.execute<AnalyticsRows['search'][number]>(`
      WITH filtered_searches AS (
        SELECT l.\`id\`, l.\`status_code\`, l.\`duration_ms\`, l.\`search_had_matches\`, l.\`search_fields\`
        FROM \`access_key_logs\` l ${logFilter} AND ${searchRequest}
      ), summary AS (
        SELECT ${searchOutcomes}, AVG(l.\`duration_ms\`) AS averageMs FROM filtered_searches l
      ), successful_durations AS (
        SELECT \`duration_ms\`, COUNT(*) AS samples FROM filtered_searches
        WHERE \`status_code\` = 0 GROUP BY \`duration_ms\`
      ), ranked_durations AS (
        SELECT \`duration_ms\`, SUM(samples) OVER (ORDER BY \`duration_ms\`) AS cumulative,
          SUM(samples) OVER () AS sampleCount FROM successful_durations
      ), field_keys (\`field\`) AS (
        ${SEARCH_FIELDS.map(() => 'SELECT ?').join(' UNION ALL ')}
      ), known_field_uses AS (
        SELECT s.\`id\`, f.\`field\` FROM filtered_searches s
        INNER JOIN field_keys f ON JSON_CONTAINS(s.\`search_fields\`, JSON_QUOTE(f.\`field\`))
      ), field_counts AS (
        SELECT \`field\`, COUNT(*) AS requests FROM known_field_uses GROUP BY \`field\`
      )
      SELECT summary.*, f.\`field\`, f.requests AS fieldRequests,
        (SELECT COUNT(DISTINCT \`id\`) FROM known_field_uses) AS knownFields,
        (SELECT MIN(\`duration_ms\`) FROM ranked_durations WHERE cumulative >= CEIL(sampleCount * 0.95)) AS p95SuccessMs
      FROM summary LEFT JOIN field_counts f ON TRUE ORDER BY f.requests DESC, f.\`field\``, [...logParams, ...SEARCH_FIELDS])
  }
}
