import { mapStatement } from '../movement-engine.js';
import type { ImportEntry, ParsedStatement } from '../../contracts/statement.js';
export function mapAlelo(statement: ParsedStatement): ImportEntry[] {
  return mapStatement(statement, 'alelo');
}
