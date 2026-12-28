import { recognizeMovement } from '../mappers/movement-engine.js';
import { comparableCounterpartyIdentifier } from '../../../core/integration/index.js';
import type { AccountResource } from '../../../core/integration/index.js';

export function pocketMovement(institution: string, type: string, description: string) {
  if (type !== 'transfer') return undefined;
  const label = comparableCounterpartyIdentifier(description);
  const signal = recognizeMovement(institution, { description, amount: 1 });
  const name = signal.pocketName ?? null;
  return { alias: name ? label : null, name, recognized: signal.kind === 'pocket' };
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
