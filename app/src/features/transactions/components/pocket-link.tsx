import { useState } from 'react';
import type { Account, Transaction } from '../../../shared/api/resources';
import { useFinanceWrite } from '../../../shared/api/use-finance-write';
import { money } from '../../../shared/formatting/money';
import { useFinancialVisibility } from '../../../shared/privacy/financial-visibility';
import { Button } from '../../../shared/ui/primitives';
import { FinanceForm } from '../../../shared/ui/finance-forms';
import { Select } from '../../../shared/ui/controls/select';

export function PocketLink({
  entry,
  pockets,
  onLinked,
}: {
  entry: Transaction;
  pockets: Account[];
  onLinked: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [target, setTarget] = useState('');
  const [coverage, setCoverage] = useState('');
  const write = useFinanceWrite();
  const { visible } = useFinancialVisibility();
  const pocket = pockets.find((item) => item.id === target);
  const reference =
    pocket?.balanceBasis?.kind === 'manual' ? pocket.balanceBasis.referenceDate : undefined;
  const sameDay = reference === entry.transactionDate;
  const covered = sameDay
    ? coverage === 'included'
    : !!reference && entry.transactionDate < reference;
  const amount = visible ? money(Math.abs(entry.amount)) : '••••••';
  return expanded ? (
    <section className="panel">
      <FinanceForm
        label="Confirmar vínculo"
        disabled={!pocket || (sameDay && !coverage)}
        onSubmit={async () => {
          if (!pocket) return;
          await write(
            `/transactions/${entry.id}/pocket-link`,
            {
              pocketId: pocket.id,
              coveredOnReferenceDate: sameDay && covered,
              pocketVersion: pocket.version,
            },
            entry.version,
          );
          onLinked();
        }}
      >
        <label>
          Cofrinho
          <Select
            value={target}
            onChange={(event) => {
              setTarget(event.target.value);
              setCoverage('');
            }}
          >
            <option value="">Escolher cofrinho</option>
            {pockets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </label>
        {sameDay && (
          <label>
            O saldo de referência já inclui este movimento?
            <Select value={coverage} onChange={(event) => setCoverage(event.target.value)}>
              <option value="">Escolher</option>
              <option value="included">Sim, já está incluído</option>
              <option value="outside">Não, movimentar o saldo</option>
            </Select>
          </label>
        )}
        {pocket && (!sameDay || coverage) && (
          <p className="field-help">
            {covered
              ? 'O movimento entra no histórico do cofrinho e o saldo atual permanece igual.'
              : `O saldo do cofrinho vai ${entry.amount < 0 ? 'aumentar' : 'diminuir'} em ${amount}.`}{' '}
            O saldo da conta bancária permanece igual.
          </p>
        )}
      </FinanceForm>
    </section>
  ) : (
    <Button type="button" className="secondary compact" onClick={() => setExpanded(true)}>
      Vincular a cofrinho
    </Button>
  );
}
