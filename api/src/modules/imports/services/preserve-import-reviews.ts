import { randomUUID } from 'node:crypto';
import type {
  ParsedStatement,
  SavedImportItem,
  ReprocessedImportEntry,
  StatementRow,
} from '../contracts/statement.js';
import { mapInstitutionStatement } from './statement-institution.js';
function sourceIdentity(
  item: Pick<
    StatementRow,
    'transactionDate' | 'amount' | 'balanceAfter' | 'sourceOperationId' | 'description'
  >,
) {
  return JSON.stringify([
    item.transactionDate,
    item.amount,
    item.balanceAfter,
    item.sourceOperationId,
    item.sourceOperationId ? null : item.description,
  ]);
}
// Match source occurrences, not row numbers: a parser update can change grouping.
// Existing defined types are preserved conservatively; older rows do not record
// whether their type was chosen manually or by an earlier mapper.
export function preserveImportReviews(
  statement: ParsedStatement,
  previous: SavedImportItem[],
  resetClassification = false,
): ReprocessedImportEntry[] {
  const matches = new Map<string, SavedImportItem[]>();
  for (const item of previous) {
    const identity = sourceIdentity(item),
      group = matches.get(identity) ?? [];
    group.push(item);
    matches.set(identity, group);
  }
  return mapInstitutionStatement(statement).map((item) => {
    const old = matches.get(sourceIdentity(item))?.shift();
    const transactionType =
      !resetClassification && old && old.transactionType !== 'unclassified'
        ? old.transactionType
        : item.transactionType;
    return {
      ...item,
      categoryChoiceExplicit: resetClassification ? false : old?.categoryChoiceExplicit,
      pocketId: resetClassification ? null : old?.pocketId,
      pocketReferenceDecision: resetClassification ? null : old?.pocketReferenceDecision,
      cardId: resetClassification ? null : old?.cardId,
      cardBillMonth: resetClassification ? null : old?.cardBillMonth,
      counterpartyId: old?.counterpartyId,
      counterpartyName: old?.counterpartyName,
      rememberCounterparty: old?.rememberCounterparty,
      rememberCategory:
        !resetClassification && old?.transactionType === transactionType && old?.rememberCategory,
      id: old?.id ?? randomUUID(),
      selected: old?.selected ?? true,
      linkedTransactionId: old?.linkedTransactionId ?? null,
      confirmNew: old?.confirmNew ?? false,
      refundOfId: old?.refundOfId ?? null,
      categoryId:
        !resetClassification && old?.transactionType === transactionType ? old.categoryId : null,
      transactionType,
      duplicateCandidate: false,
    };
  });
}
