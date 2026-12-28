import type { Transaction } from '../api/resources';
const labels = {
  manual: 'Manual',
  rule: 'Regra salva',
  history: 'Histórico',
  bank: 'Banco',
  default: 'Padrão',
};
export function CategoryOrigin({ origin }: { origin: Transaction['categoryOrigin'] }) {
  if (!origin || !labels[origin]) return null;
  return (
    <span className="category-origin" title={'Origem da categoria: ' + labels[origin]}>
      {labels[origin]}
    </span>
  );
}
