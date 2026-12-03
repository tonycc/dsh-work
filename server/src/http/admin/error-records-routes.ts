import {
  parseErrorOccurrenceFilter,
  parseErrorRange,
  type ErrorRecordsQueryPort,
} from '../../domain/error-records.ts'
import { notFound } from '../../domain/request-errors.ts'
import { envelope, type Router } from '../router.ts'

const basePath = '/api/admin/v1/error-records'

/** 管理端“错误记录”页（安全与运维，模块 `ops` 只读；错误记录方案 6.5，逐条展示见错误记录定位优化方案 6.4）。 */
export function registerErrorRecordsRoutes(router: Router, records: ErrorRecordsQueryPort, adapter: 'postgres' | 'prototype-memory' = 'postgres') {
  router.get(`${basePath}/occurrences`, async (_request, context) =>
    envelope('admin', await records.listOccurrences(parseErrorOccurrenceFilter(context.url.searchParams)), adapter))
  router.get(`${basePath}/occurrences/:occurrenceId`, async (_request, context) => {
    const detail = await records.getOccurrence(context.params.occurrenceId!, parseErrorRange(context.url.searchParams.get('range')))
    if (!detail) throw notFound('没有找到该记录')
    return envelope('admin', detail, adapter)
  })
  router.get(`${basePath}/run-problems`, async (_request, context) =>
    envelope('admin', await records.runProblems(parseErrorRange(context.url.searchParams.get('range'))), adapter))
  router.get(`${basePath}/lookup`, async (_request, context) =>
    envelope('admin', await records.lookup(context.url.searchParams.get('q') ?? ''), adapter))
}
