import type {
  Account,
  Category,
  CategoryGroup,
  CreditCard,
  MonthlyPlan,
  Transaction,
} from '../../shared/api/resources';
import type { components } from '../../shared/api/generated';
import { dateToday } from '../../shared/formatting/money';
import { shiftMonth } from '../../shared/formatting/month';

type Schema = components['schemas'];
const today = dateToday();
const month = today.slice(0, 7);
const account: Account = {
  id: '00000000-0000-4000-8000-000000000101',
  name: 'Conta do dia a dia',
  institution: 'mercado_pago',
  type: 'checking',
  currency: 'BRL',
  openingBalance: 42000,
  openingDate: shiftMonth(month, -1) + '-01',
  balance: 0,
  version: 1,
  archived: false,
  canEditOpeningPosition: false,
};
const groups: CategoryGroup[] = [
  { id: 'demo-expenses', name: 'Dia a dia', type: 'expense', color: '#e5c158', isDefault: true },
  { id: 'demo-income', name: 'Trabalho', type: 'income', color: '#22c55e', isDefault: true },
];
const categories: Category[] = [
  { id: 'demo-market', name: 'Alimentação', ...groupFields(groups[0]) },
  { id: 'demo-transport', name: 'Transporte', ...groupFields(groups[0]) },
  { id: 'demo-salary', name: 'Salário', ...groupFields(groups[1]) },
];
function groupFields(group: CategoryGroup) {
  return { type: group.type, color: group.color, groupId: group.id, groupName: group.name };
}
const transactions: Transaction[] = [];
function movement(
  description: string,
  amount: number,
  categoryId: string | null,
  transactionDate = today,
  importBatchId: string | null = null,
): Transaction {
  return {
    id: crypto.randomUUID(),
    accountId: account.id,
    categoryId,
    transactionDate,
    description,
    amount,
    transactionType: amount > 0 ? 'income' : 'expense',
    version: 1,
    reconciliationStatus: importBatchId ? 'reconciled' : 'pending',
    importBatchId,
    transferGroupId: null,
    brand: null,
    installments: null,
    installmentNumber: null,
    merchant: null,
    counterparty: null,
    sourceOperationId: null,
  };
}
transactions.push(
  movement('Mercado do Bairro', -14875, categories[0].id),
  movement('Bilhete de transporte', -2850, categories[1].id),
  movement('Salário', 325000, categories[2].id, month + '-01'),
);
const cards: CreditCard[] = [];
function cardFrom(input: Schema['SaveCardDto']): CreditCard {
  return {
    ...input,
    paymentAccountId: input.paymentAccountId ?? null,
    id: crypto.randomUUID(),
    accountId: crypto.randomUUID(),
    balance: 0,
    debt: 0,
    credit: 0,
    version: 1,
    archived: false,
    availableLimit: input.limit,
    limitExceeded: 0,
    selectedMonth: month,
    bills: [],
    purchases: [],
  };
}
const sampleCard = cardFrom({
  name: 'Cartão de exemplo',
  artwork: 'mercado-pago-visa',
  closingDay: 5,
  dueDay: 20,
  limit: 450000,
  paymentAccountId: account.id,
});
sampleCard.bills.push({
  id: crypto.randomUUID(),
  cardId: sampleCard.id,
  month,
  closingDate: month + '-05',
  dueDate: month + '-20',
  total: 12300,
  paid: 0,
  remaining: 12300,
  creditApplied: 0,
  state: 'open',
  imported: false,
  entries: [],
  payments: [],
});
sampleCard.debt = 12300;
sampleCard.availableLimit -= sampleCard.debt;
cards.push(sampleCard);
const plans = new Map<string, Schema['SaveMonthlyPlanDto']>();
const openingAmounts = new Map<string, number | null>();
function sum(items: Transaction[], type: Transaction['transactionType']) {
  return items
    .filter((item) => item.transactionType === type)
    .reduce((total, item) => total + Math.abs(item.amount), 0);
}
function planFor(key: string): MonthlyPlan {
  const saved = plans.get(key);
  const planned = new Map(
    (
      saved?.lines ?? [
        { categoryId: categories[0].id, amount: key < month ? 48000 : 55000 },
        { categoryId: categories[1].id, amount: 16000 },
        { categoryId: categories[2].id, amount: 325000 },
      ]
    ).map((line) => [line.categoryId, line.amount]),
  );
  const lines: MonthlyPlan['lines'] = categories.map((category) => {
    const items = transactions.filter(
      (item) => item.categoryId === category.id && item.transactionDate.startsWith(key),
    );
    const type = category.type === 'income' ? 'income' : 'expense';
    const actual = sum(items, type);
    const disabled = saved?.disabledCategoryIds?.includes(category.id) ?? false;
    const savedPlanned = planned.get(category.id) ?? null;
    const expected = disabled ? null : savedPlanned;
    return {
      categoryId: category.id,
      name: category.name,
      type,
      color: category.color,
      groupId: category.groupId,
      groupName: category.groupName,
      actual,
      planned: expected,
      savedPlanned,
      disabled,
      difference:
        expected === null ? null : type === 'income' ? actual - expected : expected - actual,
      archived: false,
      transactionCount: items.length,
    };
  });
  const total = (type: 'income' | 'expense', field: 'actual' | 'planned') =>
    lines
      .filter((line) => line.type === type)
      .reduce((value, line) => value + (line[field] ?? 0), 0);
  const actualIncome = total('income', 'actual');
  const actualExpense = total('expense', 'actual');
  const plannedIncome = total('income', 'planned');
  const cardPlans = saved?.cardPlans ?? [];
  const billAmount = key === month ? sampleCard.debt : 0;
  const billPlan = cardPlans.find(
    (entry) => entry.accountId === sampleCard.accountId && entry.billMonth === key,
  );
  const included = billPlan?.included ?? true;
  const plannedExpense =
    total('expense', 'planned') + (included ? (billPlan?.planned ?? billAmount) : 0);
  const actualResult = actualIncome - actualExpense;
  const plannedResult = plannedIncome - plannedExpense;
  const contribution = saved ? saved.contribution : 30000;
  const opening = openingAmounts.get(key) ?? 42000;
  return {
    month: key,
    version: saved?.version ?? 1,
    contribution,
    notes: saved?.notes ?? '',
    lines,
    cardPlans,
    cardBills: billAmount
      ? [
          {
            cardId: sampleCard.id,
            accountId: sampleCard.accountId,
            name: sampleCard.name,
            billMonth: key,
            dueDate: key + '-20',
            amount: billAmount,
            paid: 0,
            remaining: billAmount,
            version: 1,
            archived: false,
            included,
            planned: billPlan?.planned ?? billAmount,
            automatic: billPlan?.planned == null,
          },
        ]
      : [],
    opening: {
      amount: opening,
      available: opening + actualResult,
      source: openingAmounts.get(key) != null ? 'manual' : 'estimated',
    },
    totals: {
      actualIncome,
      actualExpense,
      actualResult,
      plannedIncome,
      plannedExpense,
      plannedResult,
      incomeDifference: actualIncome - plannedIncome,
      expenseDifference: plannedExpense - actualExpense,
      resultDifference: actualResult - plannedResult,
      afterContribution: plannedResult - (contribution ?? 0),
      missingCategoryCount: 0,
      unclassifiedCount: 0,
      unclassifiedInflow: 0,
      unclassifiedOutflow: 0,
    },
  };
}
const alerts: Schema['AlertsSummaryDto'] = {
  preferences: {
    dueDays: 3,
    budgetPercent: 100,
    bills: true,
    budgets: true,
    budgetEarly: false,
    negativeBalance: true,
    goals: true,
  },
  items: [
    {
      id: 'demo-alert',
      kind: 'bill',
      title: 'Sua fatura de exemplo vence no dia 20.',
      href: '/cards',
      createdAt: new Date().toISOString(),
      readAt: null,
    },
  ],
};
let automatic = false;
type DemoJob = {
  id: string;
  fileName: string;
  status: 'queued' | 'processing' | 'completed';
  createdAt: string;
  detected: {
    kind: string;
    institution: string;
    month: string;
    itemCount: number;
    itemTotal: number;
    sourceFormat: string;
  };
};
const jobs: DemoJob[] = [];

export function createDemoStatement() {
  return new File(
    ['Data,Descrição,Valor\n' + today + ',Padaria da Praça,-28.90\n'],
    'extrato-de-exemplo.csv',
    { type: 'text/csv' },
  );
}

export function demoUpload(path: string, body: FormData) {
  if (path !== '/imports/jobs') unsupported();
  const file = body.get('file');
  const id = crypto.randomUUID();
  const job: DemoJob = {
    id,
    fileName: file instanceof File ? file.name : 'extrato-de-exemplo.csv',
    status: 'queued',
    createdAt: new Date().toISOString(),
    detected: {
      kind: 'account_statement',
      institution: 'mercado_pago',
      month,
      itemCount: 1,
      itemTotal: -2890,
      sourceFormat: 'csv',
    },
  };
  jobs.unshift(job);
  window.setTimeout(() => {
    job.status = 'processing';
  }, 350);
  window.setTimeout(() => {
    transactions.unshift(movement('Padaria da Praça', -2890, categories[0].id, today, job.id));
    job.status = 'completed';
  }, 1000);
  return { id };
}

function unsupported(): never {
  throw new Error('Esta ação está disponível no seu espaço pessoal.');
}

export function demoRequest(path: string, options: RequestInit) {
  const { pathname, searchParams } = new URL(path, window.location.origin);
  const [, resource, id, action] = pathname.split('/');
  const method = options.method ?? 'GET';
  const body = typeof options.body === 'string' ? JSON.parse(options.body) : {};
  const income = sum(transactions, 'income');
  const expense = sum(transactions, 'expense');
  const balance = transactions.reduce((total, item) => total + item.amount, account.openingBalance);
  if (resource === 'accounts' && method === 'GET')
    return id ? { ...account, balance } : [{ ...account, balance }];
  if (resource === 'categories' || resource === 'category-groups') {
    if (method === 'GET') return resource === 'categories' ? categories : groups;
    if (!id && method === 'POST') {
      if (resource === 'categories') {
        const group = groups.find((entry) => entry.id === body.groupId);
        const category = {
          ...body,
          id: crypto.randomUUID(),
          groupId: group?.id ?? null,
          groupName: group?.name ?? null,
        };
        categories.push(category);
        return category;
      }
      const group = { ...body, id: crypto.randomUUID(), isDefault: false };
      groups.push(group);
      return group;
    }
  }
  if (resource === 'transactions') {
    if (id && method === 'GET') {
      if (action === 'sources') return [];
      return transactions.find((item) => item.id === id) ?? unsupported();
    }
    if (!id && method === 'POST') {
      const item = movement(
        body.description,
        body.amount,
        body.categoryId ?? null,
        body.transactionDate,
      );
      transactions.unshift(item);
      return item;
    }
    if (id && method === 'PATCH' && !action) {
      const item = transactions.find((entry) => entry.id === id) ?? unsupported();
      Object.assign(item, body, { version: item.version + 1 });
      return item;
    }
    if (!id && method === 'GET') {
      const query = searchParams.get('search')?.toLocaleLowerCase('pt-BR') ?? '';
      const items = transactions.filter(
        (item) =>
          item.description.toLocaleLowerCase('pt-BR').includes(query) &&
          (!searchParams.get('type') || item.transactionType === searchParams.get('type')) &&
          (!searchParams.get('categoryId') || item.categoryId === searchParams.get('categoryId')) &&
          (!searchParams.get('from') || item.transactionDate >= searchParams.get('from')!) &&
          (!searchParams.get('to') || item.transactionDate < searchParams.get('to')!),
      );
      return { items, nextCursor: null };
    }
  }
  if (resource === 'planning' && id && /^\d{4}-\d{2}$/.test(id)) {
    if (!action && method === 'GET') return planFor(id);
    if (action === 'opening' && method === 'PUT') {
      openingAmounts.set(id, body.amount);
      return planFor(id);
    }
    if (!action && method === 'PUT') {
      plans.set(id, { ...body, version: planFor(id).version + 1 });
      return planFor(id);
    }
    if (action === 'copies' && method === 'POST') {
      const previous = planFor(shiftMonth(id, -1));
      const current = planFor(id);
      plans.set(id, {
        version: current.version + 1,
        contribution: previous.contribution,
        notes: current.notes,
        lines: previous.lines.flatMap((line) =>
          line.categoryId && line.planned !== null
            ? [{ categoryId: line.categoryId, amount: line.planned }]
            : [],
        ),
      });
      return planFor(id);
    }
  }
  if (resource === 'cards') {
    if (!id && method === 'GET') return { today, cards };
    if (!id && method === 'POST') {
      const card = cardFrom(body);
      cards.push(card);
      return card;
    }
    if (method === 'GET' && action === 'recurring') return [];
  }
  if (resource === 'imports') {
    if (id === 'preferences') {
      if (method === 'PUT') automatic = body.automatic === true;
      return { automatic };
    }
    if (method === 'GET' && id === 'jobs')
      return action ? jobs.find((job) => job.id === action) : jobs;
    if (method === 'GET') return [];
  }
  if (resource === 'alerts') {
    if (id === 'sync' && method === 'POST') return alerts;
    if (id === 'preferences' && method === 'PUT') {
      alerts.preferences = body;
      return alerts.preferences;
    }
    if (method === 'PATCH') {
      if (body.action === 'dismiss') alerts.items = alerts.items.filter((item) => item.id !== id);
      else
        alerts.items = alerts.items.map((item) =>
          id === 'read-all' || item.id === id
            ? { ...item, readAt: new Date().toISOString() }
            : item,
        );
      return {};
    }
  }
  if (method === 'GET' && resource === 'dashboard') {
    if (id === 'history') {
      const count = Number(searchParams.get('months') ?? '7');
      const end = searchParams.get('month') ?? month;
      return {
        months: count,
        from: '',
        to: '',
        items: Array.from({ length: count }, (_, index) => ({
          month: shiftMonth(end, index - count + 1),
          income,
          expense,
          count: transactions.length,
          unclassified: 0,
        })),
      };
    }
    return {
      from: searchParams.get('from') ?? '',
      to: searchParams.get('to') ?? '',
      balance,
      income,
      expense,
      unclassified: 0,
      benefitBalance: 0,
      reserveBalance: 0,
      accounts: [{ ...account, balance }],
      recordedResources: balance,
      expenseCategories: [],
      expenseGroups: [{ groupId: groups[0].id, name: groups[0].name, amount: expense, count: 2 }],
      coverage: 'tracked-accounts',
    };
  }
  if (method === 'GET' && resource === 'wealth') {
    const overview: Schema['WealthTotalsDto'] = {
      asOf: today,
      assets: balance,
      liabilities: sampleCard.debt,
      netWorth: balance - sampleCard.debt,
      cash: balance,
      reserves: 0,
      investments: 0,
      otherAssets: 0,
      cardCredit: 0,
      cardDebt: sampleCard.debt,
      overdrafts: 0,
      otherDebts: 0,
      benefitsExcluded: 0,
    };
    return id === 'overview' ? overview : { ...overview, holdings: [], items: [], history: [] };
  }
  if (method === 'GET' && resource === 'commitments')
    return {
      today,
      month: searchParams.get('month') ?? month,
      through: today,
      schedules: [],
      items: [],
      totalItems: 0,
      projection: [],
      overdueCount: 0,
      overdueIncome: 0,
      overdueExpense: 0,
      cardBills: [],
    };
  if (method === 'GET' && ['goals', 'counterparties'].includes(resource))
    return resource === 'goals' ? { goals: [], accounts: [], allocated: 0 } : [];
  return unsupported();
}
