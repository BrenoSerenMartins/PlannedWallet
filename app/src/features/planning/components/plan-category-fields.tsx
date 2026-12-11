import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { jsonBody, request } from '../../../shared/api/client';
import { getRequestWorkspace } from '../../../shared/api/workspace-selection';
import type { Category, CategoryGroup, PlanningLine } from '../../../shared/api/resources';
import { money, parseMoney } from '../../../shared/formatting/money';
import { Button } from '../../../shared/ui/primitives';
import { MoneyField } from '../../../shared/ui/controls/money-field';
import { Tooltip } from '../../../shared/ui/tooltip';
import { CircleMinus, Plus, RotateCcw } from 'lucide-react';

type Kind = 'income' | 'expense';
type Draft = { kind: 'category' | 'group'; type: Kind; groupId: string };

export function PlanCategoryFields({
  lines,
  amounts,
  disabled,
  onAmount,
  onToggle,
  onCreating,
}: {
  lines: PlanningLine[];
  amounts: Record<string, string>;
  disabled: Set<string>;
  onAmount: (id: string, value: string) => void;
  onToggle: (ids: string[], disabled: boolean) => void;
  onCreating: (creating: boolean) => void;
}) {
  const client = useQueryClient();
  const groupsKey = ['planning-category-groups', getRequestWorkspace()];
  const groups = useQuery({
    queryKey: groupsKey,
    queryFn: () => request<CategoryGroup[]>('/category-groups'),
  });
  const [created, setCreated] = useState<PlanningLine[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function changeDraft(next: Draft | null) {
    setDraft(next);
    onCreating(next !== null);
    setName('');
    setAmount('');
    setError('');
  }

  async function create() {
    if (!draft || !name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const group = groups.data?.find((item) => item.id === draft.groupId);
      const planned = draft.kind === 'category' && amount.trim() ? parseMoney(amount) : null;
      if (planned !== null && (planned < 0 || planned > 1000000000000))
        throw new Error('Informe um valor previsto válido.');
      const input = {
        name: name.trim(),
        type: draft.type,
        color: group?.color ?? (draft.type === 'income' ? '#10b981' : '#d4af37'),
      };
      if (draft.kind === 'group') {
        const item = await request<CategoryGroup>('/category-groups', {
          method: 'POST',
          body: jsonBody(input),
        });
        client.setQueryData<CategoryGroup[]>(groupsKey, (previous) => [...(previous ?? []), item]);
      } else {
        const item = await request<Category>('/categories', {
          method: 'POST',
          body: jsonBody({ ...input, groupId: draft.groupId || null }),
        });
        setCreated((previous) => [
          ...previous,
          {
            categoryId: item.id,
            name: item.name,
            type: draft.type,
            color: item.color,
            groupId: item.groupId ?? null,
            groupName:
              group?.name ?? groups.data?.find((entry) => entry.id === item.groupId)?.name ?? null,
            planned,
            actual: 0,
            difference: null,
            transactionCount: 0,
            archived: false,
          },
        ]);
        if (planned !== null) onAmount(item.id, amount);
      }
      changeDraft(null);
      void client.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey.includes('categories') || queryKey.includes('category-groups'),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível adicionar.');
    } finally {
      setBusy(false);
    }
  }

  const all = [
    ...lines,
    ...created.filter((line) => !lines.some((existing) => existing.categoryId === line.categoryId)),
  ].filter((line) => line.categoryId && !line.archived);
  const renderLine = (line: PlanningLine) => {
    const id = line.categoryId!;
    const inactive = disabled.has(id);
    const action = inactive ? 'Reativar' : 'Desativar neste mês';
    const Icon = inactive ? RotateCcw : CircleMinus;
    return (
      <div key={id} className="plan-category-row">
        <label>
          <span>{line.name}</span>
          <MoneyField
            aria-label={`Previsto · ${line.name}`}
            maxLength={20}
            disabled={inactive}
            value={amounts[id] ?? ''}
            onValueChange={(value) => onAmount(id, value)}
          />
        </label>
        <Tooltip text={action}>
          <button
            type="button"
            className="icon-button plan-category-toggle"
            aria-label={`${action} · ${line.name}`}
            onClick={() => onToggle([id], !inactive)}
          >
            <Icon size={17} aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
    );
  };

  return (
    <div className="plan-editor-sections">
      {(['income', 'expense'] as const).map((type) => {
        const section = all.filter((line) => line.type === type);
        const grouped = new Map<string, string>([['', 'Sem grupo']]);
        for (const group of groups.data ?? [])
          if (group.type === type) grouped.set(group.id, group.name);
        for (const line of section)
          if (line.groupId) grouped.set(line.groupId, line.groupName ?? 'Grupo');
        return (
          <fieldset className="plan-fields" key={type}>
            <legend>{type === 'income' ? 'Receitas previstas' : 'Despesas previstas'}</legend>
            <div className="plan-editor-actions">
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => changeDraft({ kind: 'group', type, groupId: '' })}
              >
                <Plus size={14} aria-hidden="true" /> Grupo
              </button>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                data-tour={type === 'expense' ? 'plan-category' : undefined}
                onClick={() => changeDraft({ kind: 'category', type, groupId: '' })}
              >
                <Plus size={14} aria-hidden="true" /> Categoria
              </button>
            </div>
            {draft?.type === type && (
              <div
                className="plan-category-create form-stack"
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
                    event.preventDefault();
                    void create();
                  }
                }}
              >
                <label>
                  Nome {draft.kind === 'group' ? 'do grupo' : 'da categoria'}
                  <input
                    autoFocus
                    maxLength={80}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={busy}
                  />
                </label>
                {draft.kind === 'category' && (
                  <>
                    <label>
                      Grupo
                      <select
                        value={draft.groupId}
                        disabled={busy}
                        onChange={(event) => setDraft({ ...draft, groupId: event.target.value })}
                      >
                        {[...grouped].map(([id, title]) => (
                          <option key={id} value={id}>
                            {id ? title : 'Grupo padrão'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Valor previsto (opcional)
                      <input
                        inputMode="decimal"
                        value={amount}
                        disabled={busy}
                        onChange={(event) => setAmount(event.target.value)}
                      />
                    </label>
                  </>
                )}
                {error && <p role="alert">{error}</p>}
                <div className="plan-editor-actions">
                  <Button
                    type="button"
                    disabled={busy || !name.trim()}
                    onClick={() => void create()}
                  >
                    Adicionar
                  </Button>
                  <Button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => changeDraft(null)}
                  >
                    Cancelar
                  </Button>
                </div>
              </div>
            )}
            {[...grouped].map(([id, title]) => {
              const children = section.filter((line) => (line.groupId ?? '') === id);
              if (id === '' && !children.length) return null;
              const active = children.filter((line) => !disabled.has(line.categoryId!));
              const total = active.reduce((sum, line) => {
                try {
                  return sum + parseMoney(amounts[line.categoryId!] ?? '');
                } catch {
                  return sum;
                }
              }, 0);
              return (
                <details key={id} className="finance-disclosure plan-edit-group">
                  <summary>
                    <span className="plan-edit-group-values">
                      <span>{title}</span>
                      <strong>{money(total)}</strong>
                    </span>
                  </summary>
                  <div className="form-stack">
                    <div className="plan-editor-actions">
                      <button
                        type="button"
                        className="text-button"
                        disabled={busy}
                        onClick={() => changeDraft({ kind: 'category', type, groupId: id })}
                      >
                        <Plus size={14} aria-hidden="true" /> Categoria
                      </button>
                      {children.length > 0 && (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() =>
                            onToggle(
                              children.map((line) => line.categoryId!),
                              active.length > 0,
                            )
                          }
                        >
                          {active.length ? 'Desativar grupo' : 'Reativar grupo'}
                        </button>
                      )}
                    </div>
                    {active.map(renderLine)}
                    {active.length < children.length && (
                      <details className="finance-disclosure">
                        <summary>Desativadas ({children.length - active.length})</summary>
                        {children.filter((line) => disabled.has(line.categoryId!)).map(renderLine)}
                      </details>
                    )}
                  </div>
                </details>
              );
            })}
          </fieldset>
        );
      })}
    </div>
  );
}
