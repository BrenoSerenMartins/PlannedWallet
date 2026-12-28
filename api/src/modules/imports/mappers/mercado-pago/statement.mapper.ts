import { mapStatement, recognizeMovement } from '../movement-engine.js';
import type { ImportEntry, ParsedStatement } from '../../contracts/statement.js';
export const MERCADO_PAGO_MAPPER_VERSION = 'mercado-pago/account-pdf/2';
export function mercadoPagoMapperVersion(
  format: 'pdf' | 'csv' | 'xlsx',
  reportType = 'account_statement',
) {
  if (reportType === 'settlement') return 'mercado-pago/settlement-csv/4';
  return `mercado-pago/account-${format}/2`;
}
export function classifyMercadoPagoMovement(item: {
  description: string;
  amount: number;
}): ImportEntry['transactionType'] {
  return recognizeMovement('mercado_pago', item).transactionType;
}
export function mapMercadoPago(statement: ParsedStatement): ImportEntry[] {
  return mapStatement(statement, 'mercado_pago');
}
export function mercadoPagoSourceFormat(mapperVersion: string): 'pdf' | 'csv' | 'xlsx' {
  return mapperVersion.includes('-csv/')
    ? 'csv'
    : mapperVersion.includes('-xlsx/')
      ? 'xlsx'
      : 'pdf';
}
