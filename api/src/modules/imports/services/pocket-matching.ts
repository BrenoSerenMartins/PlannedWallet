import { comparableCounterpartyIdentifier } from '../../../core/integration/index.js';
import type { AccountResource } from '../../../core/integration/index.js';

const operations = /^(?:reserva por gastos?|dinheiro reservado|dinheiro retirado)(?: (.*))?$/;

export function pocketMovement(institution: string, type: string, description: string) {
  if (type !== 'transfer') return undefined;
  const label = comparableCounterpartyIdentifier(description);
  const match = institution === 'mercado_pago' ? operations.exec(label) : null;
  return { alias: match?.[1] ? label : null, name: match?.[1] ?? null, recognized: !!match };
}

export function matchPocket(
  pockets: AccountResource[],
  movement: NonNullable<ReturnType<typeof pocketMovement>>,
) {
  if (!movement.alias) return undefined;
  const matches = pockets.filter(
    (pocket) =>
      pocket.pocketAliases?.includes(movement.alias!) ||
      comparableCounterpartyIdentifier(pocket.name) === movement.name,
  );
  return matches.length === 1 ? matches[0].id : undefined;
}
