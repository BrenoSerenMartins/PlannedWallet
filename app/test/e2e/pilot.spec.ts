import { test, expect, type Page, type Locator } from '@playwright/test';
async function expectNoHorizontalOverflow(page: Page) {
  const layout = await page.evaluate(() => ({
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    overflowing: Array.from(document.querySelectorAll('.page-content *'))
      .filter((element) => element.getBoundingClientRect().right > innerWidth + 1)
      .slice(0, 15)
      .map((element) => ({
        tag: element.tagName,
        className: element.className,
        right: element.getBoundingClientRect().right,
      })),
  }));
  expect(layout.scrollWidth, JSON.stringify(layout)).toBeLessThanOrEqual(layout.width);
}
async function accountAction(page: Page, label: string) {
  await page
    .getByRole('button', { name: /^Ações da conta / })
    .first()
    .click();
  await page.getByRole('button', { name: label, exact: true }).click();
}
async function movementFilterControl(page: Page, name: string) {
  const control = inputControl(page.getByLabel(name, { exact: true }));
  if (!(await control.count()))
    await page.getByRole('button', { name: 'Filtros avançados', exact: true }).click();
  return control;
}
async function chooseSelect(control: Locator, value: string) {
  control = control.and(control.page().getByRole('combobox'));
  if ((await control.getAttribute('aria-expanded')) !== 'true') await control.click();
  const options = control.page().getByRole('listbox');
  await options.locator('[data-value=' + JSON.stringify(value) + ']').click();
  await expect(options).toBeHidden();
}
function inputControl(control: Locator) {
  return control.and(
    control.page().locator('input:not([data-native-control]), textarea, [data-control-trigger]'),
  );
}
async function fillControl(control: Locator, value: string) {
  control = inputControl(control);
  if ((await control.getAttribute('data-control')) === 'month') {
    await control.click();
    const popup = control
      .page()
      .getByRole('dialog', { name: /^Selecionar mês:/ })
      .last();
    if (value) {
      await popup.getByRole('textbox', { name: 'Ano', exact: true }).fill(value.slice(0, 4));
      await popup.locator('[data-month=' + JSON.stringify(value) + ']').click();
    } else await popup.getByRole('button', { name: 'Limpar', exact: true }).click();
    await expect(popup).toBeHidden();
  } else await control.fill(value);
}
async function expectControlValue(control: Locator, value: string) {
  control = inputControl(control);
  if ((await control.getAttribute('data-value')) !== null)
    await expect(control).toHaveAttribute('data-value', value);
  else await expect(control).toHaveValue(value);
}
const user = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'pilot@example.test',
  user_metadata: { full_name: 'Piloto' },
  aud: 'authenticated',
  created_at: '2026-01-01T00:00:00Z',
};
const workspace = {
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Pessoal',
  description: 'Minhas finanças pessoais',
  color: 'emerald',
  isDefault: true,
};
const account = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Meu Mercado Pago',
  institution: 'mercado_pago',
  type: 'checking',
  currency: 'BRL',
  openingBalance: 10000,
  openingDate: '2026-01-01',
  balance: 345678,
  version: 1,
  archived: false,
};
const transaction = {
  id: '33333333-3333-4333-8333-333333333333',
  accountId: account.id,
  categoryId: null,
  transactionDate: '2026-10-01',
  description: 'Compra de supermercado com uma descrição bastante longa para testar o layout',
  amount: -12590,
  transactionType: 'expense',
  version: 1,
  importBatchId: null,
  transferGroupId: null,
};
async function signedIn(page: Page, rememberSpace = true) {
  await page.addInitScript(
    ({ user, rememberSpace }) => {
      const session = {
        access_token: 'synthetic-test-token',
        refresh_token: 'synthetic-refresh',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        expires_in: 3600,
        token_type: 'bearer',
        user,
      };
      localStorage.setItem('sb-hlcrjoqmyohfbajvafhh-auth-token', JSON.stringify(session));
      localStorage.setItem('plannedwallet-theme', 'dark');
      if (rememberSpace)
        localStorage.setItem(
          'plannedwallet-workspace:' + user.id,
          '44444444-4444-4444-8444-444444444444',
        );
      else localStorage.removeItem('plannedwallet-workspace:' + user.id);
    },
    { user, rememberSpace },
  );
  await page.route('https://*.supabase.co/**', (route) => route.fulfill({ json: { user } }));
  await page.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path === '/v1/workspaces') data = [workspace];
    else if (path === '/v1/tours')
      data = [
        { tourId: 'welcome-v1', outcome: 'completed' },
        { tourId: 'planning-v1', outcome: 'completed' },
      ];
    else if (path === '/v1/alerts/sync' || path === '/v1/alerts')
      data = {
        preferences: {
          dueDays: 3,
          budgetPercent: 100,
          bills: true,
          budgets: true,
          negativeBalance: true,
          goals: true,
        },
        items: [],
      };
    else if (path === '/v1/accounts') data = [account];
    else if (path.startsWith('/v1/planning/')) data = monthlyPlan(path.split('/').pop()!, 0);
    else if (path === '/v1/commitments')
      data = commitmentsFixture(
        new URL(route.request().url()).searchParams.get('month') ?? '2026-11',
      );
    else if (path === '/v1/cards') data = { today: '2026-11-01', cards: [] };
    else if (path === '/v1/wealth' || path === '/v1/wealth/overview') data = wealthFixture(false);
    else if (path === '/v1/categories') data = [];
    else if (path === '/v1/transactions') data = { items: [transaction], nextCursor: null };
    else if (path === '/v1/dashboard/history')
      data = historyFixture(
        new URL(route.request().url()).searchParams.get('month')!,
        Number(new URL(route.request().url()).searchParams.get('months')),
      );
    else if (path === '/v1/dashboard')
      data = {
        balance: 345678,
        income: 1000000,
        expense: 654322,
        unclassified: 0,
        expenseGroups: [{ groupId: null, name: 'Outros', amount: 654322, count: 1 }],
        accounts: [account],
        coverage: 'tracked-accounts',
      };
    return route.fulfill({ json: data });
  });
}
function historyFixture(month: string, count: number) {
  const [year, number] = month.split('-').map(Number);
  return {
    months: count,
    from: '',
    to: '',
    items: Array.from({ length: count }, (_, index) => ({
      month: new Date(Date.UTC(year, number - count + index, 1)).toISOString().slice(0, 7),
      income: index === 0 ? 0 : 100000 + index * 10000,
      expense: 50000 + index * 5000,
      count: 2,
      unclassified: 0,
    })),
  };
}
async function appMenuTrigger(page: Page) {
  return page.getByRole('button', { name: 'Abrir mais funções', exact: true });
}
async function openAppMenu(page: Page) {
  const menu = page.getByRole('dialog', { name: 'Menu do espaço' });
  if (!(await menu.isVisible())) await (await appMenuTrigger(page)).click();
}
async function openWorkspaceSwitcher(page: Page) {
  const management = page.getByRole('link', { name: 'Gerenciar espaços', exact: true });
  if ((page.viewportSize()?.width ?? 0) >= 1024) {
    await management.click();
    return;
  }
  await openAppMenu(page);
  await page
    .getByRole('dialog', { name: 'Menu do espaço' })
    .getByRole('link', { name: 'Trocar de espaço', exact: true })
    .click();
}
async function chooseTheme(page: Page, theme: string) {
  const control = page.getByRole('button', { name: `Tema ${theme}`, exact: true }).first();
  if (await control.isVisible()) {
    await control.click();
    return;
  }
  const returnUrl = page.url();
  let settings = page.getByRole('link', { name: 'Ajustes', exact: true });
  if ((page.viewportSize()?.width ?? 0) < 1024) {
    await openAppMenu(page);
    settings = page
      .getByRole('dialog', { name: 'Menu do espaço' })
      .getByRole('link', { name: 'Ajustes', exact: true });
  }
  await settings.click();
  await page.getByRole('button', { name: `Tema ${theme}`, exact: true }).click();
  await page.goBack();
  await expect(page).toHaveURL(returnUrl);
}
test('sign-in themes and accessible form', async ({ page }) => {
  await page.goto('/painel');
  await expect(page.getByRole('heading', { name: 'Entrar na sua conta' })).toBeAttached();
  await page.getByRole('button', { name: 'Tema escuro', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await chooseTheme(page, 'claro');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Começar agora' }).click();
  await expect(page.getByRole('heading', { name: 'Seu próximo passo começa aqui.' })).toBeVisible();
});
for (const width of [360, 390, 768, 1440])
  test(`responsive pilot at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Saldos atuais', exact: true })).toBeVisible();
    await expect(page.getByText('R$ 3.456,78').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'Ocultar valores' }).click();
    await expect(page.locator('.hero-balance')).toHaveText('••••••');
    await page.goto('/accounts');
    await expect(page.getByRole('heading', { name: 'Minhas contas', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog').getByLabel('Saldo inicial (R$)')).toHaveCount(0);
    await expect(page.getByRole('dialog').getByLabel('Data inicial')).toHaveCount(0);
    await fillControl(page.getByRole('dialog').getByLabel('Nome da conta'), 'Nova conta');
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.goto('/transactions');
    await expect(page.getByRole('button', { name: /Compra de supermercado/ })).toBeVisible({
      timeout: 15000,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.goto('/imports');
    await expect(
      page.getByRole('heading', { name: 'Importar extratos e faturas', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selecionar arquivos' })).toBeEnabled();
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Ajustes', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'Tema claro', exact: true }).first().click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({ path: `/tmp/plannedwallet-settings-${width}.png`, fullPage: true });
    await page.goto('/workspaces');
    await expect(page.getByRole('heading', { name: 'Seus espaços' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `/tmp/plannedwallet-spaces-${width}.png`, fullPage: true });
    await page.goto('/');
    await page.screenshot({ path: `/tmp/plannedwallet-dashboard-${width}.png`, fullPage: true });
  });

for (const width of [390, 1440])
  test(`workspace cards open a space and creation uses its scope at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await signedIn(page);
    await page.route('**/v1/workspaces', async (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        return route.fulfill({
          json: { id: '55555555-5555-4555-8555-555555555555', ...body, isDefault: false },
        });
      }
      return route.fulfill({ json: [workspace] });
    });
    await page.goto('/workspaces');
    await expect(page.getByRole('heading', { name: 'Seus espaços' })).toBeVisible();
    await page.getByRole('link', { name: 'Abrir espaço Pessoal' }).click();
    await expect(page.getByRole('region', { name: 'Saldos atuais', exact: true })).toBeVisible();
    if (width < 1024) {
      await chooseSelect(page.getByRole('combobox', { name: 'Espaço ativo' }), 'new-workspace');
      await expect(page.getByRole('dialog', { name: 'Um novo espaço' })).toBeVisible();
    } else {
      await openWorkspaceSwitcher(page);
      await page.getByRole('button', { name: 'Criar espaço', exact: true }).click();
    }
    await fillControl(page.getByLabel('Nome do espaço'), 'Meu negócio');
    await page.getByRole('button', { name: 'Azul', exact: true }).click();
    const selectedRequest = page.waitForRequest(
      (request) =>
        request.url().includes('/v1/dashboard') &&
        request.headers()['x-workspace-id'] === '55555555-5555-4555-8555-555555555555',
    );
    await page.getByRole('button', { name: 'Criar e abrir espaço' }).click();
    await selectedRequest;
    await expect(page.getByRole('region', { name: 'Saldos atuais', exact: true })).toBeVisible();
    const scope = await page.evaluate(() =>
      localStorage.getItem('plannedwallet-workspace:11111111-1111-4111-8111-111111111111'),
    );
    expect(scope).toBe('55555555-5555-4555-8555-555555555555');
  });

const planningIncomeId = '66666666-6666-4666-8666-666666666666';
const planningExpenseId = '77777777-7777-4777-8777-777777777777';
function monthlyPlan(month: string, version = 1) {
  return {
    month,
    version,
    notes: 'Uma intenção para o mês.',
    contribution: 10000,
    lines: [
      {
        categoryId: planningIncomeId,
        difference: -20000,
        name: 'Salário',
        type: 'income',
        color: '#5ee9b5',
        planned: 300000,
        actual: 280000,
        transactionCount: 1,
        archived: false,
      },
      {
        categoryId: planningExpenseId,
        difference: -5000,
        name: 'Alimentação',
        type: 'expense',
        color: '#f08080',
        planned: 50000,
        actual: 55000,
        transactionCount: 3,
        archived: false,
      },
    ],
    totals: {
      incomeDifference: -20000,
      expenseDifference: -5000,
      resultDifference: -25000,
      plannedIncome: 300000,
      plannedExpense: 50000,
      actualIncome: 280000,
      actualExpense: 55000,
      plannedResult: 250000,
      actualResult: 225000,
      afterContribution: 240000,
      missingCategoryCount: 0,
      unclassifiedCount: 0,
      unclassifiedInflow: 0,
      unclassifiedOutflow: 0,
    },
  };
}
for (const width of [360, 1440])
  test(`planning balance breakdown at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 900 });
    const month = '2030-12';
    await page.route('**/v1/planning/**', (route) =>
      route.fulfill({
        json: {
          ...monthlyPlan(month),
          projectedResult: 245000,
          opening: { amount: 10000, available: 235000, source: 'estimated' },
        },
      }),
    );
    await page.goto('/planning?month=' + month);
    await expect(page.locator('.planning-result-value')).toContainText('2.550,00');
    await expect(page.locator('.planning-result-parts')).toContainText('2.450,00');
    await expectNoHorizontalOverflow(page);
    await page.getByText('Conferir saldos', { exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('2.550,00');
    await expectNoHorizontalOverflow(page);
  });
for (const width of [360, 1440])
  test(`monthly planning save, copy and themes at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    const month = '2026-02';
    let plan = monthlyPlan(month);
    let saved = false;
    await page.route('**/v1/planning/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/copies')) {
        expect(request.postDataJSON()).toEqual({ version: 2, sourceVersion: 1 });
        plan = { ...monthlyPlan(month, 3), notes: plan.notes };
        return route.fulfill({ json: plan });
      }
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        expect(
          body.lines.find((l: { categoryId: string }) => l.categoryId === planningExpenseId).amount,
        ).toBe(60000);
        expect(body.version).toBe(1);
        expect(request.headers()['x-workspace-id']).toBe(workspace.id);
        saved = true;
        plan = {
          ...plan,
          version: 2,
          notes: body.notes,
          lines: plan.lines.map((l) => ({
            ...l,
            planned: l.categoryId === planningExpenseId ? 60000 : l.planned,
          })),
          totals: {
            ...plan.totals,
            plannedExpense: 60000,
            plannedResult: 240000,
            afterContribution: 230000,
          },
        };
      }
      return route.fulfill({ json: path.endsWith('/2026-01') ? monthlyPlan('2026-01') : plan });
    });
    await page.goto('/planning');
    await fillControl(page.getByLabel('Mês do planejamento'), month);
    await expect(
      page.getByRole('heading', { name: 'Planejamento mensal', exact: true }),
    ).toBeVisible();
    await page.locator('.budget-group').last().locator(':scope > summary').click();
    await expect(
      page.locator('.budget-line').getByText('Excedido: R$ 50,00', { exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    await page.getByRole('button', { name: 'Editar planejamento', exact: true }).click();
    const editGroup = page.locator('.plan-edit-group').filter({
      has: page.getByLabel('Previsto · Alimentação'),
    });
    await editGroup.locator(':scope > summary').click();
    await fillControl(page.getByLabel('Previsto · Alimentação'), '600,00');
    await fillControl(page.getByLabel('Notas do mês'), 'Notas preservadas');
    await page.getByRole('button', { name: 'Salvar planejamento', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(saved).toBe(true);
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    await page.getByRole('button', { name: 'Editar planejamento', exact: true }).click();
    await expect(page.getByLabel('Notas do mês')).toHaveValue('Notas preservadas');
    await page.getByRole('dialog').getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    await page.getByRole('button', { name: 'Copiar mês anterior', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('substituídos');
    await page.getByRole('button', { name: 'Confirmar cópia do planejamento' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await chooseTheme(page, 'claro');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `/tmp/plannedwallet-planning-${width}.png`, fullPage: true });
  });

test('old statement can be retained for consultation and searched without confirming transactions', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 1000 });
  const id = '88888888-8888-4888-8888-888888888888';
  let history = false;
  const batch = {
    id,
    accountId: account.id,
    fileName: 'synthetic-history.pdf',
    status: 'draft',
    version: 1,
    accountOpeningDate: '2026-10-23',
    statementStartDate: '2026-01-01',
    openingDateMismatch: true,
    openingMismatch: true,
    recordedOpeningBalance: 0,
    openingBalance: 10000,
    closingBalance: 9000,
    items: [
      {
        ...transaction,
        id: '99999999-9999-4999-8999-999999999999',
        sourceRow: 1,
        balanceAfter: 9000,
        selected: true,
        duplicateCandidate: false,
        sourceOperationId: 'source-ref',
        amount: -1000,
        transactionDate: '2026-01-01',
      },
    ],
  };
  await page.route(`**/v1/imports/${id}**`, async (route) => {
    if (route.request().method() === 'POST') {
      expect(new URL(route.request().url()).pathname).toBe(`/v1/imports/${id}/history`);
      history = true;
      batch.status = 'history';
      batch.version = 2;
    }
    return route.fulfill({ json: batch });
  });
  await page.goto(`/imports/${id}`);
  await page.getByText(/^Arquivo e conciliação/).click();
  await expect(
    page.getByText('Diferença no histórico · a importação pode continuar'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar 1 movimento' })).toBeEnabled();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByText('Guardar apenas para consulta', { exact: true }).click();
  await page.getByRole('button', { name: 'Salvar apenas como histórico' }).click();
  await expect(page.getByText('Histórico para consulta · não afeta seus saldos')).toBeVisible();
  expect(history).toBe(true);
  await fillControl(page.getByRole('searchbox', { name: 'Buscar no extrato' }), 'does-not-exist');
  await expect(page.getByText(transaction.description, { exact: true })).toHaveCount(0);
  await fillControl(page.getByRole('searchbox', { name: 'Buscar no extrato' }), '2026-01-01');
  await expect(page.getByText(transaction.description, { exact: true })).toBeVisible();
});

async function automaticStatementFixture(page: Page) {
  await page.route('**/v1/imports/detect', (route) =>
    route.fulfill({
      json: {
        kind: 'account_statement',
        institution: 'mercado_pago',
        itemCount: 1,
        sourceFormat: 'csv',
      },
    }),
  );
}

test('CSV statement upload uses the same review and history workflow', async ({ page }) => {
  await signedIn(page);
  const batch = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    accountId: account.id,
    fileName: 'synthetic.csv',
    status: 'draft',
    sourceFormat: 'csv',
    version: 1,
    accountOpeningDate: '2026-01-01',
    statementStartDate: '2026-10-01',
    openingDateMismatch: false,
    openingMismatch: false,
    recordedOpeningBalance: 10000,
    openingBalance: 10000,
    closingBalance: 9000,
    items: [
      {
        ...transaction,
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        sourceRow: 5,
        amount: -1000,
        balanceAfter: 9000,
        selected: true,
        duplicateCandidate: false,
        sourceOperationId: '123456',
      },
    ],
  };
  await page.route('**/v1/imports', async (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().headers()['content-type']).toContain('multipart/form-data');
      expect(route.request().postData()).toContain('filename="synthetic.csv"');
      return route.fulfill({ json: batch, status: 201 });
    }
    return route.fulfill({ json: [] });
  });
  await page.route(`**/v1/imports/${batch.id}`, (route) => route.fulfill({ json: batch }));
  await page.goto('/imports');
  await automaticStatementFixture(page);
  await expect(page.locator('input[type=file]')).toHaveAttribute('accept', /\.csv.*\.xlsx/);
  await page.locator('input[type=file]').setInputFiles({
    name: 'synthetic.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'INITIAL_BALANCE;CREDITS;DEBITS;FINAL_BALANCE\n100,00;0,00;-10,00;90,00\n\nRELEASE_DATE;TRANSACTION_TYPE;REFERENCE_ID;TRANSACTION_NET_AMOUNT;PARTIAL_BALANCE\n01-10-2026;Pagamento;123456;-10,00;90,00',
    ),
  });
  await chooseSelect(page.getByLabel('Conta de destino'), account.id);
  await page.getByRole('button', { name: 'Continuar para revisar' }).click();
  await expect(page.getByRole('heading', { name: 'Revisar importação' })).toBeVisible();
  await expect(page.getByText(/Arquivo e conciliação · CSV/)).toBeVisible();
  await page.getByText('Guardar apenas para consulta', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Salvar apenas como histórico' })).toBeVisible();
});

test('batch uploads run sequentially, keep successful files after errors and link repeated results', async ({
  page,
}) => {
  await signedIn(page);

  await page.setViewportSize({ width: 390, height: 1000 });
  const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await page.route(`**/v1/imports/jobs/${id}`, (route) =>
    route.fulfill({ json: { status: 'completed', reviewUrl: `/imports/${id}` } }),
  );
  let count = 0,
    active = 0,
    maximum = 0;
  let releaseFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route('**/v1/imports/jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    count++;
    active++;
    maximum = Math.max(maximum, active);
    expect(route.request().headers()['x-workspace-id']).toBe(workspace.id);
    if (count === 1) await first;
    active--;
    if (count === 2)
      return route.fulfill({ status: 422, json: { title: 'Relatório de teste não suportado.' } });
    return route.fulfill({ status: 201, json: { id, status: 'confirmed' } });
  });
  await page.goto('/imports');
  await page.locator('input[type=file]').setInputFiles(
    ['month.pdf', 'invalid.xlsx', 'same-month.csv'].map((name) => ({
      name,
      mimeType: 'text/csv',
      buffer: Buffer.from(name),
    })),
  );
  await expect.poll(() => count).toBe(1);
  await expect(page.getByRole('button', { name: 'Selecionar arquivos' })).toBeDisabled();
  releaseFirst();
  const results = page.getByRole('region', { name: 'Importação automática em lote' });
  await expect(
    results.getByText('Relatório de teste não suportado.', { exact: true }),
  ).toBeVisible();
  await expect(results.getByText('Concluído', { exact: true })).toHaveCount(2);
  await expect(results.getByRole('link', { name: 'Ver importação', exact: true })).toHaveCount(2);
  expect(count).toBe(3);
  expect(maximum).toBe(1);
  await expect(page).toHaveURL(/\/imports$/);
  await expectNoHorizontalOverflow(page);
});

test('stopping the queue finishes only the active file and skips the remaining files', async ({
  page,
}) => {
  await signedIn(page);

  let count = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/v1/imports/jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    count++;
    await pending;
    return route.fulfill({
      status: 201,
      json: { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', status: 'confirmed' },
    });
  });
  await page.goto('/imports');
  await page.locator('input[type=file]').setInputFiles(
    ['first.csv', 'second.csv'].map((name) => ({
      name,
      mimeType: 'text/csv',
      buffer: Buffer.from(name),
    })),
  );
  await expect.poll(() => count).toBe(1);
  await page.getByRole('button', { name: 'Parar acompanhamento', exact: true }).click();
  release();
  await expect(page.getByRole('button', { name: 'Selecionar arquivos' })).toBeEnabled();
  expect(count).toBe(1);
});

test('leaving the upload screen stops subsequent submissions', async ({ page }) => {
  await signedIn(page);

  let requests = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/v1/imports/jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    requests++;
    await pending;
    return route.fulfill({
      json: { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', status: 'confirmed' },
    });
  });
  await page.goto('/imports');
  await page.locator('input[type=file]').setInputFiles(
    ['first.csv', 'second.csv'].map((name) => ({
      name,
      mimeType: 'text/csv',
      buffer: Buffer.from(name),
    })),
  );
  await expect.poll(() => requests).toBe(1);
  let settings = page.getByRole('link', { name: 'Ajustes', exact: true });
  if ((page.viewportSize()?.width ?? 0) < 1024) {
    await openAppMenu(page);
    settings = page
      .getByRole('dialog', { name: 'Menu do espaço' })
      .getByRole('link', { name: 'Ajustes', exact: true });
  }
  await settings.click();
  await expect(page.getByRole('heading', { name: 'Ajustes', exact: true })).toBeVisible();
  const response = page.waitForResponse(
    (response) =>
      response.url().endsWith('/v1/imports/jobs') && response.request().method() === 'POST',
  );
  release();
  await (await response).finished();
  await expect(page.getByRole('heading', { name: 'Ajustes', exact: true })).toBeVisible();
  expect(requests).toBe(1);
});

for (const outcome of ['normal', 'lost-response', 'refresh-failure', 'rejected'] as const)
  test(`Statement confirmation handles ${outcome} without duplicating movements`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width: 390, height: 1000 });
    const id = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const batch = {
      id,
      accountId: account.id,
      fileName: 'settlement_v2-synthetic.csv',
      status: 'draft',
      version: 1,
      reportType: 'account_statement',
      canIntegrate: true,
      sourceFormat: 'csv',
      openingBalance: null,
      closingBalance: null,
      openingMismatch: false,
      openingDateMismatch: false,
      items: [
        {
          ...transaction,
          id: '99999999-9999-4999-8999-999999999999',
          sourceRow: 2,
          selected: true,
          transactionType: 'income',
          action: 'reconcile',
          actionReason: 'Vincular ao lançamento existente.',
          linkedTransactionId: transaction.id,
          confirmNew: false,
          candidateDescriptions: [],
          duplicateLocked: false,
          duplicateCandidate: false,
          balanceAfter: null,
          metadata: {
            eventType: 'SETTLEMENT',
            isReleased: true,
            transactionTimestamp: '2026-10-01T12:00:00-03:00',
            settlementTimestamp: '2026-10-02T12:00:00-03:00',
            grossAmount: 10000,
            netAmount: 9500,
            realAmount: null,
            fees: -500,
            taxes: null,
            paymentMethod: 'visa',
            paymentMethodType: 'credit_card',
            brand: 'Visa',
            installments: 3,
            installmentNumber: 1,
            lastFourDigits: '0042',
          },
        },
      ],
    };
    let confirmations = 0;
    await page.route(`**/v1/imports/${id}**`, async (route) => {
      if (new URL(route.request().url()).pathname.endsWith('/matches'))
        return route.fulfill({
          json: [
            {
              itemId: batch.items[0].id,
              batchId: id,
              fileName: batch.fileName,
              status: 'matched',
              transactionId: transaction.id,
              reason: 'Referência, data e valor correspondem.',
              metadata: batch.items[0].metadata,
            },
          ],
        });
      if (route.request().method() === 'POST') {
        expect(new URL(route.request().url()).pathname).toBe(`/v1/imports/${id}/confirmations`);
        expect(route.request().headers()['idempotency-key']).toBeTruthy();
        confirmations++;
        if (outcome === 'rejected')
          return route.fulfill({
            status: 500,
            json: { title: 'Falha sintética antes de confirmar.' },
          });
        batch.status = 'confirmed';
        batch.version++;
        if (outcome === 'lost-response') return route.abort('failed');
        return route.fulfill({
          json: {
            id,
            status: 'confirmed',
            count: 1,
            reconciled: 0,
            skippedDuplicates: 1,
            balanceBefore: 1000,
            balanceAfter: 5912,
            referenceStatus: 'applied',
          },
        });
      } else if (batch.status === 'confirmed' && outcome === 'refresh-failure') {
        return route.fulfill({ status: 500, json: { title: 'Falha sintética ao atualizar.' } });
      }
      return route.fulfill({ json: batch });
    });
    await page.goto(`/imports/${id}`);
    await expect(page.getByText('1 selecionado · 0 a classificar', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Classificar entradas e saídas' })).toHaveCount(
      0,
    );
    await expect(page.getByLabel('Tipo do movimento 2')).toBeEnabled();
    await page.getByText('Detalhes da liquidação', { exact: true }).click();
    await expect(page.getByText('0042', { exact: true })).toBeVisible();
    await expect(page.getByText('Visa', { exact: true })).toBeVisible();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Confirmar 1 movimento' }).click();
    if (outcome === 'rejected') {
      await expect(page.getByRole('alert')).toContainText('Falha sintética antes de confirmar.');
      await expect(page.getByRole('button', { name: 'Confirmar 1 movimento' })).toBeEnabled();
      await expect(
        page.getByText('Revisão concluída. Somente movimentos novos foram adicionados.'),
      ).toHaveCount(0);
      expect(confirmations).toBe(1);
      return;
    }
    await expect(
      page.getByText('Revisão concluída. Somente movimentos novos foram adicionados.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Revisar para integrar às contas' })).toHaveCount(
      0,
    );
    expect(confirmations).toBe(1);
    if (outcome === 'normal') {
      await expect(page.getByRole('region', { name: 'Resultado da confirmação' })).toContainText(
        'R$ 59,12',
      );
      await expect(page.getByRole('region', { name: 'Resultado da confirmação' })).toContainText(
        'saldo final do extrato Mercado Pago',
      );
    }
    await expect(page.getByRole('button', { name: 'Confirmar 1 movimento' })).toHaveCount(0);
    if (outcome === 'refresh-failure') {
      await expect(page.getByRole('button', { name: 'Atualizar relatório' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Desfazer importação' })).toBeDisabled();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.route(`**/v1/transactions/${transaction.id}`, (route) =>
      route.fulfill({
        json: {
          ...transaction,
          reconciliationStatus: 'reconciled',
          sourceOperationId: 'mp-external-123',
        },
      }),
    );
    await page.route(`**/v1/imports/transaction-sources/${transaction.id}`, (route) =>
      route.fulfill({
        json: [
          {
            itemId: batch.items[0].id,
            batchId: id,
            fileName: batch.fileName,
            status: 'matched',
            transactionId: transaction.id,
            reason: 'Correspondente',
            metadata: batch.items[0].metadata,
          },
        ],
      }),
    );
    await page.goto(`/transactions?transaction=${transaction.id}`);
    await expect(page.getByRole('dialog', { name: 'Detalhes do movimento' })).toBeVisible();
    await expect(page.getByText('Detalhes do Mercado Pago', { exact: true })).toBeVisible();
    await expect(page.getByText('Conferida por arquivo', { exact: true })).toBeVisible();
    await expect(page.getByText('ID externo: mp-external-123', { exact: true })).toBeVisible();
    await page.getByText('Detalhes da liquidação', { exact: true }).click();
    await expect(page.getByText('0042', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ver relatório de origem' })).toHaveAttribute(
      'href',
      `/imports/${id}`,
    );
  });

for (const width of [390, 1440])
  test(`category groups create, organize and select nested categories at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    const groups: { id: string; name: string; type: string; color: string }[] = [];
    const categories: {
      id: string;
      name: string;
      type: string;
      color: string;
      groupId: string | null;
      groupName: string | null;
    }[] = [];
    await page.route('**/v1/category-groups', async (route) => {
      if (route.request().method() === 'POST') {
        groups.push({
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          ...route.request().postDataJSON(),
        });
        return route.fulfill({ status: 201, json: groups[0] });
      }
      return route.fulfill({ json: groups });
    });
    await page.route('**/v1/categories', async (route) => {
      if (route.request().method() === 'POST') {
        const input = route.request().postDataJSON();
        categories.push({
          ...input,
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          groupName: groups.find((g) => g.id === input.groupId)?.name ?? null,
        });
        return route.fulfill({ status: 201, json: categories[0] });
      }
      return route.fulfill({ json: categories });
    });
    await page.goto('/categories');
    await page.getByRole('button', { name: 'Novo grupo', exact: true }).click();
    await fillControl(page.getByRole('dialog').getByLabel('Nome', { exact: true }), 'Casa');
    await page.getByRole('button', { name: 'Criar grupo', exact: true }).click();
    await expect(
      page.getByRole('tabpanel').getByRole('heading', { name: 'Casa', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Adicionar categoria', exact: true }).click();
    await fillControl(page.getByRole('dialog').getByLabel('Nome', { exact: true }), 'Luz');
    await expectControlValue(
      page.getByRole('dialog').getByRole('combobox', { name: 'Grupo', exact: true }),
      groups[0].id,
    );
    await page.getByRole('button', { name: 'Criar categoria', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Editar categoria Luz', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('tabpanel').getByText('Luz', { exact: true })).toBeVisible();
    for (const theme of ['claro', 'escuro']) {
      await chooseTheme(page, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `/tmp/plannedwallet-categories-${theme}-${width}.png`,
        fullPage: true,
      });
    }
    await page.goto('/transactions?new=1');
    await page
      .getByRole('dialog')
      .getByRole('combobox', { name: 'Categoria', exact: true })
      .click();
    await expect(page.getByRole('listbox').locator('[data-group="Casa"]')).toHaveText('Luz');
    await chooseSelect(
      page.getByRole('dialog').getByRole('combobox', { name: 'Categoria', exact: true }),
      categories[0].id,
    );
    await expectControlValue(
      page.getByRole('dialog').getByRole('combobox', { name: 'Categoria', exact: true }),
      categories[0].id,
    );
  });

test('import review separates locked duplicates and supports grouped categories on mobile', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 1000 });
  const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const categoryId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const batch = {
    id,
    accountId: account.id,
    fileName: 'review.csv',
    sourceFormat: 'csv',
    status: 'draft',
    version: 1,
    canIntegrate: true,
    reportType: 'account_statement',
    openingBalance: 10000,
    closingBalance: 8000,
    accountOpeningDate: '2026-01-01',
    statementStartDate: '2026-10-01',
    openingMismatch: false,
    openingDateMismatch: false,
    recordedOpeningBalance: 10000,
    items: [
      {
        ...transaction,
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        description: 'Already recorded',
        sourceRow: 1,
        selected: false,
        duplicateCandidate: true,
        duplicateLocked: true,
        duplicateReason: 'recorded',
        sourceOperationId: 'ref-1',
      },
      {
        ...transaction,
        description: 'New bill',
        sourceRow: 2,
        selected: true,
        duplicateCandidate: false,
        duplicateLocked: false,
        duplicateReason: null,
        sourceOperationId: 'ref-2',
      },
    ],
  };
  await page.route('**/v1/categories', (route) =>
    route.fulfill({
      json: [
        {
          id: categoryId,
          name: 'Luz',
          type: 'expense',
          color: '#5ee9b5',
          groupId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          groupName: 'Casa',
        },
      ],
    }),
  );
  await page.route(`**/v1/imports/${id}**`, async (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      expect(patch.categoryId).toBe(categoryId);
      expect(route.request().url()).toContain(transaction.id);
      batch.items[1].categoryId = patch.categoryId;
      batch.version++;
    }
    return route.fulfill({ json: batch });
  });
  await page.goto(`/imports/${id}`);
  await expect(page.getByLabel('Selecionar movimento 1')).toBeDisabled();
  await expect(page.getByText('1 duplicata excluída automaticamente')).toBeVisible();
  await page.getByRole('button', { name: /Duplicatas/ }).click();
  await expect(page.getByText('New bill', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Selecionar movimento 1')).toBeDisabled();
  await page.getByRole('button', { name: /Prontos/ }).click();
  await expect(page.getByText('Already recorded', { exact: true })).toHaveCount(0);
  await chooseSelect(page.getByLabel('Categoria do movimento 2'), categoryId);
  await expectControlValue(page.getByLabel('Categoria do movimento 2'), categoryId);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '/tmp/plannedwallet-review-390.png', fullPage: true });
});

test('mobile more menu exposes imports and category organization', async ({ page }) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.goto('/');
  await (await appMenuTrigger(page)).click();
  await page
    .getByRole('dialog')
    .getByRole('link', { name: 'Grupos e categorias', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Categorias', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const width of [390, 1440])
  test(`group deletion previews category migration and protects defaults at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    const defaultId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      customId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    let deleted = false;
    const groups = [
      { id: customId, name: 'Casa', type: 'expense', color: '#5ee9b5', isDefault: false },
      { id: defaultId, name: 'Geral', type: 'expense', color: '#8296a0', isDefault: true },
    ];
    const categories = [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        name: 'Luz',
        type: 'expense',
        color: '#5ee9b5',
        groupId: customId,
        groupName: 'Casa',
      },
    ];
    await page.route('**/v1/category-groups', (route) => route.fulfill({ json: groups }));
    await page.route('**/v1/categories', (route) => route.fulfill({ json: categories }));
    await page.route(`**/v1/category-groups/${customId}/deletion-preview`, (route) =>
      route.fulfill({
        json: {
          id: customId,
          name: 'Casa',
          categoryCount: 1,
          destinationGroupId: defaultId,
          destinationGroupName: 'Geral',
          conflictingNames: [],
        },
      }),
    );
    await page.route(`**/v1/category-groups/${customId}`, (route) => {
      expect(route.request().method()).toBe('DELETE');
      deleted = true;
      groups.splice(0, 1);
      categories[0].groupId = defaultId;
      categories[0].groupName = 'Geral';
      return route.fulfill({ json: { deleted: true, movedCategories: 1 } });
    });
    await page.goto('/categories');
    await expect(page.getByRole('tabpanel').getByText('Padrão', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Excluir grupo Geral', exact: true }),
    ).toHaveCount(0);
    await page.getByRole('tab', { name: /Casa/ }).click();
    await page.getByRole('button', { name: 'Excluir grupo Casa', exact: true }).click();
    await expect(
      page.getByRole('dialog').getByText('1 categoria será movida', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect(deleted).toBe(false);
    await page.getByRole('button', { name: 'Excluir grupo Casa', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Excluir grupo', exact: true })
      .click();
    await expect(page.getByRole('tab', { name: /Casa/ })).toHaveCount(0);
    await expect(
      page.getByRole('tabpanel').getByRole('button', { name: 'Editar categoria Luz', exact: true }),
    ).toBeVisible();
    expect(deleted).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `/tmp/plannedwallet-default-group-${width}.png`,
      fullPage: true,
    });
  });

test('a later statement points to unfinished history without proposing a new account opening', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 1000 });
  const currentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    priorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const current = {
    id: currentId,
    accountId: account.id,
    fileName: 'october.pdf',
    sourceFormat: 'pdf',
    status: 'draft',
    version: 1,
    canIntegrate: true,
    reportType: 'account_statement',
    accountOpeningDate: '2026-08-01',
    statementStartDate: '2026-10-01',
    openingDateMismatch: false,
    openingMismatch: true,
    canAdjustOpeningPosition: false,
    openingDifference: 1000,
    recordedOpeningBalance: 12000,
    openingBalance: 13000,
    closingBalance: 12000,
    previousImports: [
      {
        id: priorId,
        fileName: 'september.pdf',
        status: 'draft',
        firstDate: '2026-09-01',
        lastDate: '2026-09-30',
      },
    ],
    items: [
      {
        ...transaction,
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        sourceRow: 1,
        selected: true,
        duplicateLocked: false,
        duplicateCandidate: false,
        transactionType: 'expense',
        amount: -1000,
      },
    ],
  };
  const prior = {
    ...current,
    id: priorId,
    fileName: 'september.pdf',
    statementStartDate: '2026-09-01',
    openingBalance: 12000,
    closingBalance: 13000,
    openingMismatch: false,
    openingDifference: 0,
    previousImports: [],
    items: [{ ...current.items[0], amount: 1000, transactionType: 'income' }],
  };
  await page.route(`**/v1/imports/${currentId}`, (route) => route.fulfill({ json: current }));
  await page.route(`**/v1/imports/${priorId}`, (route) => route.fulfill({ json: prior }));
  await page.goto(`/imports/${currentId}`);
  await page.getByText(/^Arquivo e conciliação/).click();
  await expect(
    page.getByText('Diferença no histórico · a importação pode continuar', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Revisar posição inicial', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Confirmar 1 movimento', exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole('link', { name: 'Conferir movimentações da conta', exact: true }),
  ).toHaveAttribute('href', `/accounts/${account.id}`);
  await page.screenshot({ path: '/tmp/plannedwallet-reconciliation-gap-390.png', fullPage: true });
  await page.getByRole('link', { name: /september.pdf/ }).click();
  await expect(page).toHaveURL(`/imports/${priorId}`);
  await expectControlValue(page.getByLabel('Tipo do movimento 1'), 'income');
  await expect(
    page.getByRole('button', { name: 'Classificar entradas e saídas', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Confirmar 1 movimento', exact: true }),
  ).toBeEnabled();
});

test('reprocessing preserves the current draft on source errors and supports saved data and original-file rereading', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 1000 });
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const batch = {
    id,
    accountId: account.id,
    fileName: 'original.csv',
    sourceFormat: 'csv',
    status: 'draft',
    version: 1,
    canIntegrate: true,
    canReprocess: true,
    reportType: 'account_statement',
    accountOpeningDate: '2026-10-01',
    statementStartDate: '2026-10-01',
    openingDateMismatch: false,
    openingMismatch: false,
    canAdjustOpeningPosition: false,
    openingBalance: 10000,
    closingBalance: 9000,
    recordedOpeningBalance: 10000,
    previousImports: [],
    items: [
      {
        ...transaction,
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        description: 'Dinheiro reservado Cofrinho',
        sourceRow: 1,
        selected: true,
        duplicateLocked: false,
        duplicateCandidate: false,
        transactionType: 'expense',
        amount: -1000,
      },
    ],
  };
  let saved = 0,
    reread = 0,
    reads = 0;
  await page.route(`**/v1/imports/${id}`, (route) => {
    reads++;
    return route.fulfill({ json: batch });
  });
  await page.route(`**/v1/imports/${id}/reprocess`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ version: 1, resetClassification: true });
    expect(route.request().headers()['x-workspace-id']).toBe(workspace.id);
    batch.version++;
    batch.items[0].transactionType = 'transfer';
    saved++;
    return route.fulfill({ json: batch });
  });
  await page.route(`**/v1/imports/${id}/reprocess-file`, (route) => {
    expect(route.request().headers()['content-type']).toContain('multipart/form-data');
    const data = route.request().postData()!;
    if (data.includes('wrong.csv'))
      return route.fulfill({
        status: 422,
        json: { title: 'Selecione o mesmo arquivo original desta importação.' },
      });
    expect(data).toContain('original.csv');
    expect(data).toContain('name="version"\r\n\r\n2');
    expect(data).toContain('name="resetClassification"\r\n\r\nfalse');
    batch.version++;
    reread++;
    return route.fulfill({ json: batch });
  });
  await page.goto(`/imports/${id}`);
  await page.getByRole('button', { name: 'Reprocessar importação', exact: true }).click();
  await expect(
    page.getByRole('dialog').getByRole('checkbox', { name: 'Refazer também os tipos financeiros' }),
  ).not.toBeChecked();
  await page
    .getByRole('dialog')
    .getByRole('checkbox', { name: 'Refazer também os tipos financeiros' })
    .check();
  await page.getByRole('button', { name: 'Reprocessar dados salvos', exact: true }).click();
  await expect(
    page
      .locator('.notification-viewport')
      .getByText('Importação reprocessada. Confira o resultado antes de confirmar.', {
        exact: true,
      }),
  ).toBeVisible();
  expect(saved).toBe(1);
  await expectControlValue(page.getByLabel('Tipo do movimento 1'), 'transfer');
  await page.getByRole('button', { name: 'Reprocessar importação', exact: true }).click();
  const beforeError = reads;
  await page
    .getByRole('dialog')
    .locator('input[type=file]')
    .setInputFiles({ name: 'wrong.csv', mimeType: 'text/csv', buffer: Buffer.from('synthetic') });
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(
    'Selecione o mesmo arquivo original desta importação.',
  );
  expect(batch.version).toBe(2);
  expect(reads).toBe(beforeError);
  await page.screenshot({ path: '/tmp/plannedwallet-reprocess-390.png', fullPage: true });
  await page
    .getByRole('dialog')
    .locator('input[type=file]')
    .setInputFiles({
      name: 'original.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('synthetic'),
    });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(reread).toBe(1);
  expect(batch.version).toBe(3);
});

test('confirmed imports do not offer reprocessing that could rewrite financial history', async ({
  page,
}) => {
  await signedIn(page);
  const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await page.route(`**/v1/imports/${id}`, (route) =>
    route.fulfill({
      json: {
        id,
        accountId: account.id,
        status: 'confirmed',
        version: 2,
        canIntegrate: true,
        canReprocess: false,
        sourceFormat: 'pdf',
        fileName: 'confirmed.pdf',
        openingBalance: 10000,
        closingBalance: 10000,
        recordedOpeningBalance: 10000,
        items: [],
      },
    }),
  );
  await page.goto(`/imports/${id}`);
  await expect(
    page.getByRole('button', { name: 'Desfazer importação', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Reprocessar importação', exact: true }),
  ).toHaveCount(0);
});

for (const width of [390, 1440])
  test(`category tabs pin Geral first and restrict custom colors to groups at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    const groups = [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        name: 'Casa',
        type: 'expense',
        color: '#123456',
        isDefault: false,
      },
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        name: 'Geral',
        type: 'expense',
        color: '#5ee9b5',
        isDefault: true,
      },
      {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        name: 'Geral',
        type: 'income',
        color: '#5ee9b5',
        isDefault: true,
      },
    ];
    const categories = [
      {
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        name: 'Luz',
        type: 'expense',
        color: '#5ee9b5',
        groupId: groups[0].id,
        groupName: 'Casa',
      },
    ];
    let saved: Record<string, unknown> | undefined;
    await page.route('**/v1/category-groups', (route) => route.fulfill({ json: groups }));
    await page.route('**/v1/categories', (route) => {
      if (route.request().method() === 'POST') {
        saved = route.request().postDataJSON();
        return route.fulfill({ json: { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', ...saved } });
      }
      return route.fulfill({ json: categories });
    });
    await page.goto('/categories');
    await expect(page.getByRole('tab').first()).toContainText('Geral');
    await expect(page.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.category-group-panel .category-row')).toHaveCount(0);
    await page.getByRole('tab', { name: /Casa/ }).click();
    await expect(
      page.getByRole('button', { name: 'Editar categoria Luz', exact: true }),
    ).toBeVisible();
    for (const theme of ['claro', 'escuro']) {
      await chooseTheme(page, theme);
      await page.getByRole('tab', { name: /Casa/ }).click();
      const dot = page
        .locator('.category-row')
        .filter({ has: page.getByRole('button', { name: 'Editar categoria Luz', exact: true }) })
        .locator('.category-type-dot');
      expect(await dot.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(
        await page.evaluate(() => {
          const sample = document.createElement('span');
          sample.style.backgroundColor = 'var(--danger)';
          document.body.append(sample);
          const color = getComputedStyle(sample).backgroundColor;
          sample.remove();
          return color;
        }),
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `/tmp/plannedwallet-category-tabs-${theme}-${width}.png`,
        fullPage: true,
      });
    }
    await page.getByRole('button', { name: 'Editar categoria Luz', exact: true }).click();
    await expect(page.getByRole('dialog').locator('input[type=color]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.getByRole('button', { name: 'Editar grupo Casa', exact: true }).click();
    await expectControlValue(page.getByRole('dialog').locator('input[type=color]'), '#123456');
    await page.getByRole('button', { name: 'Restaurar cor padrão', exact: true }).click();
    await expectControlValue(page.getByRole('dialog').locator('input[type=color]'), '#f28a97');
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.getByRole('tab').first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: /Casa/ })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
    await fillControl(page.getByRole('searchbox', { name: 'Buscar grupos e categorias' }), 'Luz');
    await expect(
      page.getByRole('button', { name: 'Editar categoria Luz', exact: true }),
    ).toBeVisible();
    await fillControl(page.getByRole('searchbox', { name: 'Buscar grupos e categorias' }), '');
    await expect(
      page.getByRole('button', { name: 'Editar categoria Luz', exact: true }),
    ).toHaveCount(0);
    await page.getByRole('tab', { name: /Casa/ }).click();
    await page.getByRole('button', { name: 'Adicionar categoria', exact: true }).click();
    await fillControl(page.getByRole('dialog').getByLabel('Nome', { exact: true }), 'Água');
    await page.getByRole('button', { name: 'Criar categoria', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(saved).toMatchObject({ type: 'expense', color: '#f28a97', groupId: groups[0].id });
    await page
      .getByRole('group', { name: 'Tipo de categoria', exact: true })
      .getByRole('button', { name: /^Receitas(?:\s|$)/ })
      .click();
    await expect(page.getByRole('tab').first()).toContainText('Geral');
    await page.getByRole('button', { name: 'Adicionar categoria', exact: true }).click();
    await fillControl(page.getByRole('dialog').getByLabel('Nome', { exact: true }), 'Salário');
    await page.getByRole('button', { name: 'Criar categoria', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(saved).toMatchObject({ type: 'income', color: '#5ee9b5', groupId: groups[2].id });
  });

test('category deletion asks for confirmation and removes the option without deleting financial history', async ({
  page,
}) => {
  await signedIn(page);
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    groupId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const categories = [
    { id, name: 'Luz', type: 'expense', color: '#5ee9b5', groupId, groupName: 'Geral' },
  ];
  let deleted = false;
  await page.route('**/v1/category-groups', (route) =>
    route.fulfill({
      json: [{ id: groupId, name: 'Geral', type: 'expense', color: '#5ee9b5', isDefault: true }],
    }),
  );
  await page.route('**/v1/categories', (route) => route.fulfill({ json: categories }));
  await page.route(`**/v1/categories/${id}`, (route) => {
    expect(route.request().method()).toBe('DELETE');
    deleted = true;
    categories.splice(0);
    return route.fulfill({ json: { id, archived: true } });
  });
  await page.goto('/categories');
  await page.getByRole('button', { name: 'Excluir categoria Luz', exact: true }).click();
  await expect(
    page.getByRole('dialog').getByText(/Movimentações e planejamentos anteriores/),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(deleted).toBe(false);
  await page.getByRole('button', { name: 'Excluir categoria Luz', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Excluir categoria', exact: true })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Editar categoria Luz', exact: true })).toHaveCount(
    0,
  );
  expect(deleted).toBe(true);
});

for (const width of [390, 1440])
  test(`planning includes Outros in actual totals and compares planned versus actual at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    const plan = monthlyPlan('2026-10');
    const others = {
      categoryId: null,
      groupId: null,
      groupName: 'Outros',
      name: 'Outros',
      type: 'expense',
      color: '#f28a97',
      planned: null,
      actual: 5000,
      difference: null,
      transactionCount: 197,
      archived: false,
    };
    const payload = {
      ...plan,
      lines: [...plan.lines, others],
      totals: {
        ...plan.totals,
        actualExpense: 60000,
        actualResult: 220000,
        missingCategoryCount: 197,
        expenseDifference: -10000,
        resultDifference: -30000,
      },
    };
    await page.route('**/v1/planning/**', (route) => route.fulfill({ json: payload }));
    await page.goto('/planning');
    await expect(page.getByText('197 itens em Outros', { exact: true })).toBeVisible();
    const expenses = page.getByRole('article', { name: 'Despesas', exact: true });
    await expect(expenses).toContainText('R$ 600,00');
    await expect(expenses).toContainText('Excedido R$ 100,00');
    const incomeCard = page.getByRole('article', { name: 'Receitas', exact: true });
    await expect(incomeCard).toContainText('Previsto R$ 3.000,00');
    await expect(incomeCard).toContainText('R$ 2.800,00');
    await expect(
      page.getByRole('article', { name: 'Aporte planejado', exact: true }),
    ).toContainText('R$ 100,00');
    const line = page
      .locator('.budget-line')
      .filter({ has: page.getByText('Outros', { exact: true }) });
    await page.locator('.budget-group').filter({ has: line }).locator(':scope > summary').click();
    await expect(line).toContainText('R$ 50,00');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `/tmp/plannedwallet-planning-comparison-${width}.png`,
      fullPage: true,
    });
  });

for (const width of [390, 1440])
  test(`Alelo benefit separation, upload and manual balance adjustment at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1100 });
    const benefit = {
      ...account,
      id: '88888888-8888-4888-8888-888888888888',
      name: 'Alelo Alimentação',
      institution: 'alelo',
      type: 'benefit_food',
      openingBalance: 0,
      openingDate: '2026-01-01',
      balance: 12000,
    };
    const reserve = {
      ...account,
      id: '99999999-9999-4999-8999-999999999999',
      name: 'Reserva',
      type: 'reserve',
      balance: 20000,
    };
    await page.route('**/v1/accounts', (route) =>
      route.fulfill({ json: [account, benefit, reserve] }),
    );
    await page.route('**/v1/dashboard*', (route) =>
      route.fulfill({
        json: {
          balance: account.balance,
          benefitBalance: 12000,
          reserveBalance: 20000,
          recordedResources: account.balance + 32000,
          income: 100000,
          expense: 50000,
          unclassified: 0,
          accounts: [account, benefit, reserve],
          coverage: 'tracked-accounts',
        },
      }),
    );
    await page.goto('/');
    await expect(
      page.locator('.balance-hero').getByText('Saldo disponível', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Benefícios · uso restrito', { exact: true })).toBeVisible();
    await page.goto('/accounts');
    await chooseSelect(
      page.getByRole('combobox', { name: 'Tipo de conta', exact: true }),
      'benefits',
    );
    await expect(page.getByRole('link', { name: 'Alelo Alimentação', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: account.name, exact: true })).toHaveCount(0);
    await accountAction(page, 'Corrigir saldo');
    await fillControl(page.getByLabel('Saldo atual correto (R$)'), '192,20');
    await fillControl(page.getByLabel('Motivo da correção'), 'Saldo conferido no Meu Alelo');
    await expect(page.getByText('Diferença a registrar: R$ 72,20')).toBeVisible();
    let posted = 0;
    await page.route(`**/v1/accounts/${benefit.id}/balance-adjustments`, async (route) => {
      posted++;
      expect(route.request().postDataJSON()).toEqual({
        targetBalance: 19220,
        expectedBalance: 12000,
        expectedVersion: benefit.version,
        reason: 'Saldo conferido no Meu Alelo',
      });
      expect(route.request().headers()['idempotency-key']).toBeTruthy();
      return route.fulfill({ json: { id: transaction.id } });
    });
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Registrar correção de saldo', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Corrigir saldo atual' })).toHaveCount(0);
    expect(posted).toBe(1);
    await page.goto('/imports');
    await page.route('**/v1/imports/detect', (route) =>
      route.fulfill({
        json: {
          kind: 'account_statement',
          institution: 'alelo',
          reportType: 'benefit_statement',
          itemCount: 1,
          sourceFormat: 'pdf',
        },
      }),
    );
    const batchId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const batch = {
      id: batchId,
      accountId: benefit.id,
      institution: 'alelo',
      reportType: 'benefit_statement',
      reconciliationCapability: 'partial',
      status: 'draft',
      version: 1,
      canIntegrate: true,
      canReprocess: true,
      sourceFormat: 'pdf',
      fileName: 'alelo.pdf',
      openingBalance: null,
      closingBalance: null,
      openingMismatch: false,
      openingDateMismatch: false,
      items: [
        {
          ...transaction,
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          sourceRow: 1,
          sourceOperationId: null,
          transactionType: 'expense',
          description: 'Synthetic benefit purchase',
          amount: -1000,
          selected: true,
          action: 'create',
          actionReason: 'Novo movimento identificado na fonte.',
          linkedTransactionId: null,
          confirmNew: false,
          candidateDescriptions: [],
          duplicateLocked: false,
          duplicateCandidate: false,
          metadata: null,
          categoryId: null,
        },
      ],
    };
    await page.route('**/v1/imports', async (route) => {
      if (route.request().method() === 'POST') {
        expect(route.request().postDataBuffer()?.toString()).toContain(benefit.id);
        return route.fulfill({ json: batch });
      }
      return route.fulfill({ json: [] });
    });
    await page.route(`**/v1/imports/${batchId}`, (route) => route.fulfill({ json: batch }));
    await page.locator('input[type=file]').setInputFiles({
      name: 'alelo.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-synthetic'),
    });
    await chooseSelect(page.getByLabel('Conta de destino'), benefit.id);
    await page.getByRole('button', { name: 'Continuar para revisar' }).click();
    await expect(
      page.getByText('Alelo Alimentação · histórico parcial', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Synthetic benefit purchase', { exact: true })).toBeVisible();
    await expect(page.getByText('Novo · pendente de conciliação', { exact: true })).toBeVisible();
    await page.screenshot({ path: `/tmp/plannedwallet-alelo-review-${width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

test('first statement initializes opening automatically and refund review links original spending', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 1100 });
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
  const item = {
    ...transaction,
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    sourceRow: 1,
    sourceOperationId: 'mp-refund',
    metadata: null,
    selected: true,
    action: 'create',
    actionReason: 'Novo movimento',
    duplicateLocked: false,
    duplicateCandidate: false,
    categoryId: null,
    linkedTransactionId: null,
    confirmNew: false,
    refundOfId: null,
    refundCandidates: [],
    candidateDescriptions: [],
  };
  const opening = {
    id,
    accountId: account.id,
    fileName: 'first.csv',
    status: 'draft',
    version: 1,
    canIntegrate: true,
    reportType: 'account_statement',
    sourceFormat: 'csv',
    willInitializeOpening: true,
    openingMismatch: true,
    openingDateMismatch: true,
    openingBalance: 10000,
    closingBalance: 9000,
    recordedOpeningBalance: 0,
    statementStartDate: '2026-01-01',
    items: [{ ...item, amount: -1000 }],
  };
  await page.route(`**/v1/imports/${id}`, (route) => route.fulfill({ json: opening }));
  await page.goto(`/imports/${id}`);
  await expect(
    page.getByText('Saldo anterior ao período identificado no extrato', { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Confirmar 1 movimento', exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByText('A posição inicial da conta precisa de revisão.', { exact: true }),
  ).toHaveCount(0);
  const metadata = {
    eventType: 'REFUND',
    transactionTimestamp: '2026-10-02T12:00:00-03:00',
    settlementTimestamp: '2026-10-05T12:00:00-03:00',
    grossAmount: 1000,
    netAmount: 300,
    realAmount: null,
    fees: 0,
    taxes: 0,
    paymentMethod: null,
    paymentMethodType: null,
    brand: null,
    installments: null,
    installmentNumber: null,
    lastFourDigits: null,
    isReleased: true,
  };
  const edi = {
    ...opening,
    reportType: 'account_statement',
    willInitializeOpening: false,
    openingMismatch: false,
    openingDateMismatch: false,
    openingBalance: null,
    closingBalance: null,
    items: [
      {
        ...item,
        amount: 300,
        transactionType: 'unclassified',
        selected: false,
        action: 'review',
        metadata,
        refundCandidates: [
          {
            id: transaction.id,
            description: 'Compra original · disponível para devolver: R$ 10,00',
          },
        ],
      },
    ],
  };
  await page.route(`**/v1/imports/${id}`, (route) => route.fulfill({ json: edi }));
  await page.route(`**/v1/imports/${id}/items/${item.id}`, (route) => {
    expect(route.request().postDataJSON().refundOfId).toBe(transaction.id);
    edi.version++;
    Object.assign(edi.items[0], {
      refundOfId: transaction.id,
      transactionType: 'expense',
      selected: true,
      action: 'create',
    });
    return route.fulfill({ json: edi });
  });
  await page.reload();
  await chooseSelect(page.getByLabel('Origem da devolução 1'), transaction.id);
  await expect(
    page.getByText('Devolução vinculada · reduz a categoria original', { exact: true }),
  ).toBeVisible();
  await expectControlValue(page.getByLabel('Tipo do movimento 1'), 'expense');
  await expect(page.getByLabel('Tipo do movimento 1')).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'Confirmar 1 movimento', exact: true }),
  ).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('account forms use automatic defaults and preserve existing baseline amounts on edits', async ({
  page,
}) => {
  await signedIn(page);
  const writes: Record<string, unknown>[] = [];
  await page.route('**/v1/accounts', async (route) => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { ...account, ...writes.at(-1) } });
    }
    return route.fulfill({ json: [account] });
  });
  await page.route(`**/v1/accounts/${account.id}`, async (route) => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { ...account, ...writes.at(-1) } });
  });
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Saldo inicial (R$)')).toHaveCount(0);
  await expect(dialog.getByLabel('Data inicial')).toHaveCount(0);
  await dialog.getByLabel('Instituição').click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText([
    'Banco do Brasil',
    'C6 Bank',
    'Alelo',
    'Mercado Pago',
  ]);
  await chooseSelect(dialog.getByLabel('Instituição'), 'alelo');
  await expectControlValue(dialog.getByRole('combobox', { name: /^Tipo/ }), 'benefit_food');
  await chooseSelect(dialog.getByLabel('Instituição'), 'mercado_pago');
  await expectControlValue(dialog.getByRole('combobox', { name: /^Tipo/ }), 'checking');
  await fillControl(dialog.getByLabel('Nome da conta'), 'Imported wallet');
  await dialog.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]).toEqual({
    name: 'Imported wallet',
    institution: 'mercado_pago',
    type: 'checking',
    defaultIncomeCategoryId: null,
    defaultExpenseCategoryId: null,
  });
  await accountAction(page, 'Editar conta');
  await fillControl(dialog.getByLabel('Nome da conta'), 'Renamed account');
  await dialog.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[1]).toEqual({
    name: 'Renamed account',
    institution: 'mercado_pago',
    type: 'checking',
    defaultIncomeCategoryId: null,
    defaultExpenseCategoryId: null,
  });
});

const automationCategory = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  name: 'Mercado',
  type: 'expense',
  color: '#ff8899',
};
const automationAgent = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  name: 'Supermercado Exemplo',
  enabled: true,
  version: 1,
  identifiers: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
      counterpartyId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      accountId: account.id,
      sourceKind: 'settlement',
      identifierKind: 'store_id',
      value: 'STORE-TEST',
      enabled: true,
    },
  ],
  rules: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
      counterpartyId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      accountId: account.id,
      transactionType: 'expense',
      categoryId: automationCategory.id,
      enabled: true,
      version: 1,
    },
  ],
};

test('a transaction can explicitly remember an agent category without imposing a registration-date cutoff', async ({
  page,
}) => {
  await signedIn(page);
  let saved: Record<string, unknown> | undefined;
  await page.route('**/v1/counterparties', (r) => r.fulfill({ json: [] }));
  await page.route('**/v1/categories', (r) => r.fulfill({ json: [automationCategory] }));
  await page.route('**/v1/transactions', async (r) => {
    if (r.request().method() === 'POST') {
      saved = r.request().postDataJSON();
      return r.fulfill({ json: { ...transaction, ...saved } });
    }
    return r.fulfill({ json: { items: [transaction], nextCursor: null } });
  });
  await page.goto('/transactions?new=1');
  const dialog = page.getByRole('dialog');
  await fillControl(dialog.getByLabel('Valor (R$)'), '12,50');
  await fillControl(dialog.getByLabel('Descrição', { exact: true }), 'Supermercado Exemplo');
  await fillControl(dialog.getByLabel('Data', { exact: true }), '2025-01-01');
  await expect(dialog.getByLabel('Data', { exact: true })).not.toHaveAttribute('min', /.+/);
  await chooseSelect(
    dialog.getByRole('combobox', { name: 'Categoria', exact: true }),
    automationCategory.id,
  );
  await dialog
    .locator('summary')
    .filter({ hasText: /^Pessoa ou estabelecimento/ })
    .click();
  await chooseSelect(
    dialog.getByRole('combobox', { name: 'Pessoa ou estabelecimento', exact: true }),
    'new',
  );
  await fillControl(dialog.getByLabel('Nome da pessoa ou estabelecimento'), 'Supermercado Exemplo');
  await dialog.getByLabel(/Aplicar categoria ao histórico e aos próximos/).check();
  await dialog.getByRole('button', { name: 'Registrar movimento', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(saved).toMatchObject({
    counterpartyName: 'Supermercado Exemplo',
    rememberCategory: true,
    categoryId: automationCategory.id,
    transactionDate: '2025-01-01',
    amount: -1250,
  });
});
for (const width of [390, 1440])
  test(`agent table applies a statement description relation to history at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1100 });
    let related = false;
    await page.route('**/v1/counterparties', (r) => r.fulfill({ json: [automationAgent] }));
    await page.route('**/v1/categories', (r) => r.fulfill({ json: [automationCategory] }));
    await page.route('**/v1/counterparties/rule-preview', (r) =>
      r.fulfill({ json: { updated: 7 } }),
    );
    await page.route(`**/v1/counterparties/${automationAgent.id}/relations`, async (r) => {
      expect(r.request().postDataJSON()).toMatchObject({
        identifierKind: 'description',
        sourceKind: 'account_statement',
        value: 'Pix enviado Mercado Exemplo',
        accountId: account.id,
        categoryId: automationCategory.id,
      });
      related = true;
      return r.fulfill({ json: { id: automationAgent.rules[0].id, updated: 7 } });
    });
    await page.goto('/counterparties');
    await expect(
      page.getByRole('heading', { name: 'Pessoas e empresas', exact: true }),
    ).toBeVisible();
    await page.getByText(automationAgent.name, { exact: true }).click();
    await page.getByText('Criar regra de categoria', { exact: true }).click();
    await chooseSelect(
      page.getByRole('combobox', { name: 'Conta da regra', exact: true }),
      account.id,
    );
    await page.getByRole('combobox', { name: 'Origem do lançamento', exact: true }).click();
    await expect(page.getByRole('listbox').locator('[data-value="settlement"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await fillControl(
      page.getByLabel('Descrição como aparece no extrato', { exact: true }),
      'Pix enviado Mercado Exemplo',
    );
    await chooseSelect(
      page.getByRole('combobox', { name: 'Categoria automática', exact: true }),
      automationCategory.id,
    );
    await expect(page.getByText('7 lançamentos anteriores serão atualizados.')).toBeVisible();
    await page.getByRole('button', { name: 'Aplicar regra ao histórico', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: '7 lançamentos atualizados' }),
    ).toBeVisible();
    expect(related).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `/tmp/plannedwallet-counterparty-${width}.png`, fullPage: true });
    await chooseTheme(page, 'claro');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

test('import review saves learning intent for confirmation and shows the automatic category explanation', async ({
  page,
}) => {
  await signedIn(page);
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const batch = {
    id,
    accountId: account.id,
    fileName: 'agent-statement.pdf',
    sourceFormat: 'pdf',
    reportType: 'account_statement',
    status: 'draft',
    version: 1,
    canIntegrate: true,
    openingMismatch: false,
    openingDateMismatch: false,
    openingBalance: 10000,
    closingBalance: 9000,
    items: [
      {
        ...transaction,
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        sourceRow: 1,
        selected: true,
        duplicateCandidate: false,
        duplicateLocked: false,
        action: 'create',
        sourceOperationId: 'synthetic-agent-operation',
        balanceAfter: 9000,
        categoryId: automationCategory.id,
        classificationRuleId: automationAgent.rules[0].id as string | null,
        counterpartyId: automationAgent.id as string | null,
        counterpartyName: null as string | null,
        rememberCategory: false,
      },
    ],
  };
  let learned = false;
  await page.route('**/v1/counterparties', (r) => r.fulfill({ json: [automationAgent] }));
  await page.route('**/v1/categories', (r) => r.fulfill({ json: [automationCategory] }));
  await page.route(`**/v1/imports/${id}`, (r) => r.fulfill({ json: batch }));
  await page.route(`**/v1/imports/${id}/items/${batch.items[0].id}`, async (r) => {
    const body = r.request().postDataJSON();
    expect(body).toMatchObject({
      counterpartyId: automationAgent.id,
      rememberCategory: true,
    });
    expect(body).not.toHaveProperty('categoryId');
    learned = true;
    Object.assign(batch.items[0], body);
    batch.version++;
    return r.fulfill({ json: batch });
  });
  await page.goto(`/imports/${id}`);
  await expect(page.getByText('Categoria automática · regra salva', { exact: true })).toBeVisible();
  await chooseSelect(
    page.getByRole('combobox', { name: 'Pessoa ou estabelecimento', exact: true }),
    automationAgent.id,
  );
  await page.getByLabel(/Aplicar categoria ao histórico e aos próximos/).check();
  await page
    .getByRole('button', { name: 'Salvar relação para a confirmação', exact: true })
    .click();
  await expect(page.getByRole('button', { name: 'Atualizar relação', exact: true })).toBeVisible();
  expect(learned).toBe(true);
  await expect(
    page.getByRole('button', { name: 'Confirmar 1 movimento', exact: true }),
  ).toBeEnabled();
  await expect(page.getByText('Categoria automática · regra salva', { exact: true })).toBeVisible();
});

test('retained EDI is read-only and cannot post or reprocess new movements', async ({ page }) => {
  await signedIn(page);
  const id = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
  await page.route(`**/v1/imports/${id}`, (route) =>
    route.fulfill({
      json: {
        id,
        accountId: account.id,
        fileName: 'legacy-edi.csv',
        status: 'draft',
        version: 1,
        reportType: 'settlement',
        canIntegrate: false,
        canReprocess: false,
        openingBalance: null,
        closingBalance: null,
        sourceFormat: 'csv',
        items: [{ ...transaction, sourceRow: 1, selected: true, action: 'create', metadata: null }],
      },
    }),
  );
  let mutations = 0;
  await page.route(`**/v1/imports/${id}/**`, async (route) => {
    mutations++;
    await route.fulfill({ status: 500, json: {} });
  });
  await page.goto(`/imports/${id}`);
  await expect(
    page.getByText('Relatório EDI antigo · disponível para consulta', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /Confirmar|Reprocessar/ })).toHaveCount(0);
  await expect(page.getByLabel('Tipo do movimento 1')).toBeDisabled();
  expect(mutations).toBe(0);
});

for (const width of [390, 1440])
  test(`accepts a suggested identity without forcing a category at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1100 });
    const maria = { ...automationAgent, name: 'Maria Oliveira', identifiers: [], rules: [] };
    await page.route('**/v1/counterparties', (route) => route.fulfill({ json: [maria] }));
    await page.route('**/v1/counterparties/suggestions', (route) => {
      expect(route.request().method()).toBe('POST');
      const input = route.request().postDataJSON();
      return route.fulfill({
        json: input.value.includes('Maria')
          ? [{ counterpartyId: maria.id, name: maria.name, reason: 'abbreviation' }]
          : [],
      });
    });
    let saved: Record<string, unknown> | undefined;
    await page.route('**/v1/transactions', (route) => {
      if (route.request().method() === 'POST') {
        saved = route.request().postDataJSON();
        return route.fulfill({ json: { ...transaction, ...saved } });
      }
      return route.fulfill({ json: { items: [], nextCursor: null } });
    });
    await page.goto('/transactions?new=1');
    const dialog = page.getByRole('dialog');
    await fillControl(dialog.getByLabel('Valor (R$)'), '25,00');
    await fillControl(
      dialog.getByLabel('Descrição', { exact: true }),
      'Pagamento cartão Maria Oliv',
    );
    await expect(
      dialog.getByText('Possível pessoa ou estabelecimento', { exact: true }),
    ).toBeVisible();
    expect(saved).toBeUndefined();
    await dialog
      .getByRole('button', {
        name: 'Vincular Maria Oliveira e reconhecer esta descrição',
        exact: true,
      })
      .click();
    await expectControlValue(
      dialog.getByRole('combobox', { name: 'Pessoa ou estabelecimento', exact: true }),
      maria.id,
    );
    await expect(dialog.getByLabel('Só neste lançamento')).toBeChecked();
    await dialog.getByLabel('Reconhecer esta descrição nesta conta').check();
    await expect(dialog.getByLabel('Aplicar categoria ao histórico e aos próximos')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Registrar movimento', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(saved).toMatchObject({
      counterpartyId: maria.id,
      rememberCounterparty: true,
      rememberCategory: false,
      amount: -2500,
    });
    expect(saved?.categoryId ?? null).toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

test('links an additional statement description from the person page without requiring a category', async ({
  page,
}) => {
  await signedIn(page);
  await page.route('**/v1/counterparties', (route) =>
    route.fulfill({ json: [{ ...automationAgent, name: 'Maria Oliveira' }] }),
  );
  let input: Record<string, unknown> | undefined;
  await page.route(`**/v1/counterparties/${automationAgent.id}/identifiers`, (route) => {
    input = route.request().postDataJSON();
    return route.fulfill({ json: { linked: 3, categorized: 0 } });
  });
  await page.goto('/counterparties');
  await page.getByText('Maria Oliveira', { exact: true }).click();
  await page.getByText('Adicionar descrição de reconhecimento', { exact: true }).click();
  await chooseSelect(
    page.getByRole('combobox', { name: 'Conta da descrição', exact: true }),
    account.id,
  );
  await fillControl(
    page.getByLabel('Nova descrição do extrato', { exact: true }),
    'Pagamento cartão Maria Oliveira',
  );
  await page
    .getByRole('button', { name: 'Vincular descrição e aplicar ao histórico', exact: true })
    .click();
  await expect(page.getByRole('status')).toContainText(
    '3 lançamentos vinculados; 0 categorias atualizadas',
  );
  expect(input).toEqual({
    accountId: account.id,
    sourceKind: 'account_statement',
    value: 'Pagamento cartão Maria Oliveira',
  });
});

for (const width of [390, 1440])
  test(`corrects and undoes the balance base in its own history at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1100 });
    const a = {
      ...account,
      balance: 4605,
      openingBalance: 0,
      balanceBasis: { kind: 'unknown', originId: undefined as string | undefined },
    };
    const auditId = '77777777-7777-4777-8777-777777777777';
    let corrected = false,
      financialWrites = 0;
    await page.route('**/v1/accounts', (route) => route.fulfill({ json: [a] }));
    await page.route('**/v1/transactions', (route) => {
      if (route.request().method() !== 'GET') financialWrites++;
      return route.fulfill({ json: { items: [], nextCursor: null } });
    });
    await page.route(`**/v1/accounts/${a.id}/balance-adjustments`, (route) => {
      expect(route.request().postDataJSON()).toMatchObject({
        targetBalance: 5912,
        expectedBalance: 4605,
        expectedVersion: 1,
      });
      corrected = true;
      a.balance = 5912;
      a.openingBalance = 1307;
      a.version = 2;
      a.balanceBasis = { kind: 'manual', originId: auditId };
      return route.fulfill({
        json: { id: auditId, operation: 'manual', previousBase: 0, newBase: 1307 },
      });
    });
    await page.route(`**/v1/accounts/${a.id}/balance-history`, (route) =>
      route.fulfill({
        json: corrected
          ? [
              {
                id: auditId,
                accountId: a.id,
                operation: 'manual',
                previousBase: 0,
                newBase: 1307,
                reason: 'Saldo conferido no banco',
                createdAt: '2026-10-30T12:00:00Z',
                details: { targetBalance: 5912 },
                previousBasis: { kind: 'unknown' },
                newBasis: { kind: 'manual', originId: auditId },
                undoOfId: null,
              },
            ]
          : [],
      }),
    );
    await page.route(`**/v1/accounts/${a.id}/balance-adjustments/${auditId}/reversals`, (route) => {
      expect(route.request().headers()['if-match']).toBe('2');
      a.balance = 4605;
      a.openingBalance = 0;
      a.version = 3;
      a.balanceBasis = { kind: 'unknown', originId: undefined };
      return route.fulfill({ json: { id: 'undone' } });
    });
    await page.goto('/accounts');
    await accountAction(page, 'Corrigir saldo');
    await fillControl(page.getByLabel('Saldo atual correto (R$)'), '59,12');
    await fillControl(page.getByLabel('Motivo da correção'), 'Saldo conferido no banco');
    await expect(page.getByText(/Nenhum lançamento financeiro será criado/)).toBeVisible();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Registrar correção de saldo', exact: true }).click();
    await expect(page.getByText('R$ 59,12', { exact: true })).toBeVisible();
    await page.getByText('Referência e histórico', { exact: true }).click();
    await page.getByRole('button', { name: 'Histórico de saldo', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Histórico de saldo' });
    await expect(dialog.getByText('Saldo conferido no banco', { exact: true })).toBeVisible();
    page.once('dialog', (prompt) => prompt.accept());
    await dialog.getByRole('button', { name: 'Desfazer correção', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('R$ 46,05', { exact: true })).toBeVisible();
    expect(financialWrites).toBe(0);
  });

test('offers optional current balance after a balance-less import without requiring starting fields', async ({
  page,
}) => {
  await signedIn(page);
  const id = '88888888-8888-4888-8888-888888888888';
  const a = {
    ...account,
    institution: 'alelo',
    type: 'benefit_food',
    balance: 70000,
    balanceBasis: { kind: 'unknown' },
  };
  const batch = {
    id,
    accountId: a.id,
    fileName: 'alelo.pdf',
    version: 2,
    status: 'confirmed',
    reportType: 'benefit_statement',
    canIntegrate: true,
    canReprocess: false,
    openingBalance: null,
    closingBalance: null,
    openingMismatch: false,
    balanceBasis: { kind: 'unknown' },
    items: [],
  };
  await page.route(`**/v1/accounts/${a.id}`, (route) => route.fulfill({ json: a }));
  await page.route(`**/v1/imports/${id}`, (route) => route.fulfill({ json: batch }));
  let writes = 0;
  await page.route(`**/v1/accounts/${a.id}/balance-adjustments`, (route) => {
    writes++;
    return route.fulfill({ json: { id: 'audit' } });
  });
  await page.goto(`/imports/${id}`);
  await expect(page.getByText('Quer alinhar o saldo da conta?', { exact: true })).toBeVisible();
  expect(writes).toBe(0);
  await page.getByRole('button', { name: 'Informar saldo atual (opcional)', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Conferir saldo atual' });
  await expect(dialog.getByLabel('Saldo atual correto (R$)')).toBeVisible();
  await expect(dialog.getByLabel('Saldo inicial (R$)')).toHaveCount(0);
  await expect(dialog.getByLabel('Data inicial')).toHaveCount(0);
});

for (const width of [360, 390, 768, 1440]) {
  test(`overview separates current balances from month analysis and preserves drilldown at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    const benefit = {
      ...account,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Alelo',
      type: 'benefit_food',
      balance: 23000,
    };
    const reserve = {
      ...account,
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'Cofrinho',
      type: 'reserve',
      balance: 20,
    };
    await page.route('**/v1/dashboard?*', (route) => {
      const from = new URL(route.request().url()).searchParams.get('from');
      return route.fulfill({
        json: {
          balance: 5912,
          benefitBalance: 23000,
          reserveBalance: 20,
          income: from === '2026-09-01' ? 10000 : 496635,
          expense: from === '2026-09-01' ? 12000 : 509704,
          unclassified: 0,
          accounts: [{ ...account, balance: 5912 }, benefit, reserve],
          expenseGroups: [{ groupId: null, name: 'Outros', amount: 12000, count: 3 }],
          coverage: 'tracked-accounts',
        },
      });
    });
    await page.route('**/v1/planning/*', (route) =>
      route.fulfill({
        json: monthlyPlan(new URL(route.request().url()).pathname.split('/').pop()!),
      }),
    );
    await page.goto('/?month=2026-09');
    await expect(page.getByRole('region', { name: 'Saldos atuais', exact: true })).toBeVisible();
    await expect(page.locator('.sidebar')).toHaveCount(0);
    await expect(page.locator('.hero-balance')).toHaveText('R$ 59,12');
    await expect(page.getByRole('region', { name: 'Saldos atuais' })).toContainText('R$ 230,00');
    await expect(page.getByRole('region', { name: 'Saldos atuais' })).toContainText('R$ 0,20');
    await expect(page.getByText('Resultado e composição do mês')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Ver movimentos do período' })).toContainText(
      'R$ 2.250,00',
    );
    await expect(page.locator('.result-kpi')).toContainText('R$ 2.250,00');
    await expect(page.locator('.expense-kpi')).toContainText('R$ 500,00');
    await expect(page.locator('.expense-groups')).toHaveCount(0);
    await page.getByRole('button', { name: 'Ver contas', exact: true }).click();
    await expect(page.locator('.balance-hero .account-line')).toHaveCount(3);
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.locator('.hero-balance')).toHaveText('••••••');
    await expect(page.locator('.home-month-column')).not.toContainText('R$');
    await expect(page.locator('.balance-hero .account-overview')).not.toContainText('R$');
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await fillControl(page.getByLabel('Mês da visão geral'), '2026-08');
    await expectControlValue(page.getByLabel('Mês da visão geral'), '2026-08');
    await expect(page.locator('.hero-balance')).toHaveText('R$ 59,12');
    await page.goBack();
    await expectControlValue(page.getByLabel('Mês da visão geral'), '2026-09');
    for (const theme of ['claro', 'escuro']) {
      await chooseTheme(page, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `/tmp/plannedwallet-overview-${width}-${theme}.png`,
        fullPage: true,
      });
    }
    await page.locator('.expense-kpi').click();
    await expect(page).toHaveURL(/from=2026-09-01.*to=2026-09-30.*type=expense/);
    await expectControlValue(await movementFilterControl(page, 'De'), '2026-09-01');
    await expectControlValue(await movementFilterControl(page, 'Até'), '2026-09-30');
    await page.goBack();
    const navigation = page.getByRole('navigation', {
      name: width >= 1024 ? 'Navegação principal' : 'Ações rápidas',
    });
    await navigation
      .getByRole('link', { name: width >= 1024 ? 'Planejamento' : 'Planejar', exact: true })
      .click();
    await fillControl(page.getByLabel('Mês do planejamento'), '2026-09');
    await expectControlValue(page.getByLabel('Mês do planejamento'), '2026-09');
  });
}

test('overview preserves balances when historical analysis fails and supports retry', async ({
  page,
}) => {
  await signedIn(page);
  let failing = true;
  await page.route('**/v1/dashboard?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('from') === '2020-02-01' && failing)
      return route.fulfill({ status: 503, json: { message: 'Synthetic unavailable period' } });
    return route.fulfill({
      json: {
        balance: 5912,
        benefitBalance: 0,
        reserveBalance: 0,
        income: 0,
        expense: 0,
        unclassified: 0,
        accounts: [{ ...account, balance: 5912 }],
        expenseGroups: [],
        coverage: 'tracked-accounts',
      },
    });
  });
  await page.goto('/?month=2020-02');
  await expect(page.locator('.hero-balance')).toHaveText('R$ 59,12');
  await expect(page.getByRole('alert')).toContainText('Não foi possível carregar');
  failing = false;
  await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(page.locator('.expense-kpi > strong')).toHaveText('R$ 550,00');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

for (const width of [390, 1440]) {
  test(`workspace shortcuts keep the current page at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/planning');
    await expect(page.locator('.app-loading')).toHaveCount(0);
    if (width >= 1024) {
      await page.getByRole('button', { name: 'Recolher menu' }).click();
      await page.reload();
      await expect(page.getByRole('button', { name: 'Expandir menu' })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Espaço ativo' })).toBeVisible();
      await expect(page.locator('.desktop-sidebar')).toHaveCSS('width', '76px');
    } else await (await appMenuTrigger(page)).click();
    await page.getByRole('button', { name: 'Registrar lançamento' }).click();
    const dialog = page.getByRole('dialog', { name: 'Novo lançamento' });
    await expect(dialog.getByLabel('Valor (R$)')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/planning/);
  });
  test(`navigation menu restores keyboard focus and exposes secondary tools at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
    if (width >= 1024) {
      const switcher = page.getByRole('combobox', { name: 'Espaço ativo' });
      await switcher.focus();
      await page.keyboard.press('Enter');
      const list = page.getByRole('listbox');
      await expect(list.getByRole('option', { name: workspace.name })).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Menu do espaço' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(list).toHaveCount(0);
      await expect(switcher).toBeFocused();
      return;
    }
    const trigger = await appMenuTrigger(page);
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('dialog', { name: 'Menu do espaço' });
    await expect(menu.getByRole('button', { name: /^Tema / })).toHaveCount(0);
    await expect(menu.getByRole('button', { name: 'Sair da conta', exact: true })).toHaveCount(0);
    const wealth = menu.getByRole('link', { name: 'Investimentos e patrimônio', exact: true });
    await expect(wealth).toBeVisible();
    if (await page.getByRole('tooltip').count()) {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('tooltip')).toHaveCount(0);
    }
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
}

for (const width of [360, 768, 1440])
  test(`monthly charts switch range, format and category view while preserving privacy at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    await page.route('**/v1/dashboard?*', (route) =>
      route.fulfill({
        json: {
          balance: 5912,
          benefitBalance: 0,
          reserveBalance: 0,
          income: 100000,
          expense: 50000,
          unclassified: 0,
          accounts: [account],
          expenseGroups: [{ groupId: 'g', name: 'Casa', amount: 50000, count: 2 }],
          expenseCategories: [
            { categoryId: 'c', name: 'Luz', groupName: 'Casa', amount: 50000, count: 2 },
          ],
        },
      }),
    );
    await page.goto('/analytics?month=2026-10');
    const history = page.getByRole('region', { name: 'Evolução mensal', exact: true });
    await expect(history.locator('svg g[role="button"]')).toHaveCount(4);
    await chooseSelect(history.getByLabel('Intervalo do comparativo', { exact: true }), '7');
    await expect(history.locator('svg g[role="button"]')).toHaveCount(7);
    await history.getByRole('button', { name: 'Trocar para linhas', exact: true }).click();
    await expect(history.locator('polyline')).toHaveCount(2);
    await chooseSelect(history.getByLabel('Intervalo do comparativo', { exact: true }), '12');
    await expect(history.locator('svg g[role="button"]')).toHaveCount(12);
    await history.getByText('Ver valores mês a mês', { exact: true }).click();
    await expect(history.locator('tbody tr')).toHaveCount(12);
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(history.locator('svg.history-chart')).toHaveCount(0);
    await expect(history).not.toContainText('R$');
    await expect(history.locator('tbody')).toHaveCount(0);
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await expect(history.locator('svg.history-chart')).toBeVisible();
    await history.locator('svg g[role="button"]').first().focus();
    await page.keyboard.press('Enter');
    await expect(history.locator('.history-selection')).toContainText('novembro de 2025');
    await history.getByRole('button', { name: 'Abrir mês', exact: true }).click();
    await expectControlValue(page.getByLabel('Mês das métricas'), '2025-11');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

test('a sole active space opens automatically without a saved selection; multiple spaces retain selection screen', async ({
  page,
}) => {
  await signedIn(page, false);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Saldos atuais', exact: true })).toBeVisible();
  await openWorkspaceSwitcher(page);
  await expect(page.getByRole('heading', { name: 'Seus espaços' })).toBeVisible();
  await page.route('**/v1/workspaces', (route) =>
    route.fulfill({
      json: [
        workspace,
        {
          ...workspace,
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          name: 'Outro',
          isDefault: false,
        },
      ],
    }),
  );
  await page.goto('/');
  await expect(page).toHaveURL(/\/workspaces$/);
});

for (const width of [390, 1440])
  test(`workspace removal has confirmation, retention and restoration at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    let deleted = false;
    const trashed = {
      ...workspace,
      deletedAt: new Date().toISOString(),
      deleteAfter: new Date(Date.now() + 7 * 86400000).toISOString(),
    };
    await page.route('**/v1/workspaces**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() === 'DELETE') {
        deleted = true;
        return route.fulfill({ json: trashed });
      }
      if (path.endsWith('/restorations')) {
        deleted = false;
        return route.fulfill({ json: workspace });
      }
      if (path.endsWith('/trash')) return route.fulfill({ json: deleted ? [trashed] : [] });
      return route.fulfill({ json: deleted ? [] : [workspace] });
    });
    await page.goto('/workspaces');
    await page.getByRole('button', { name: 'Excluir espaço Pessoal', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Excluir espaço?' });
    await expect(dialog).toContainText('7 dias');
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect(deleted).toBe(false);
    await page.getByRole('button', { name: 'Excluir espaço Pessoal', exact: true }).click();
    await page.getByRole('button', { name: 'Mover para a lixeira', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Abrir espaço Pessoal', exact: true })).toHaveCount(
      0,
    );
    await page.locator('.workspace-trash summary').click();
    await expect(page.locator('.workspace-trash')).toContainText('Disponível para restaurar até');
    await page.getByRole('button', { name: 'Restaurar', exact: true }).click();
    await expect(
      page.getByRole('link', { name: 'Abrir espaço Pessoal', exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

for (const width of [320, 430, 1024, 1280, 1920])
  test(`premium layout and bank source at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 900 });
    const bank = {
      ...account,
      balance: 5912,
      balanceBasis: {
        kind: 'statement',
        referencePoint: 'closing',
        referenceDate: '2026-10-30',
        referenceBalance: 5912,
        referenceKey: 'a'.repeat(64),
        originId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        importId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        reviewRequired: false,
      },
    };
    await page.route('**/v1/accounts', (route) => route.fulfill({ json: [bank] }));
    await page.route('**/v1/dashboard?*', (route) =>
      route.fulfill({
        json: {
          balance: 5912,
          benefitBalance: 0,
          reserveBalance: 0,
          income: 100000,
          expense: 50000,
          unclassified: 0,
          accounts: [bank],
          expenseGroups: [],
          expenseCategories: [],
        },
      }),
    );
    await page.goto('/');
    await page.getByRole('button', { name: 'Ver contas', exact: true }).click();
    await expect(page.locator('.current-balances')).toContainText('Ref. 30/10/2026');
    await expect(
      page.getByRole('link', { name: /^Ver origem/ }).filter({ visible: true }),
    ).toHaveAttribute('href', '/imports/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    const privacy = page
      .getByRole('button', { name: 'Ocultar valores', exact: true })
      .and(page.locator(':visible'));
    const box = await privacy.boundingBox();
    expect(Math.round(box!.width * 100) / 100).toBeGreaterThanOrEqual(44);
    expect(Math.round(box!.height * 100) / 100).toBeGreaterThanOrEqual(44);
    for (const theme of ['claro', 'escuro']) {
      await chooseTheme(page, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `/tmp/plannedwallet-premium-home-${width}-${theme}.png`,
        fullPage: true,
      });
    }
    await page.goto('/accounts');
    await page.getByText('Referência e histórico', { exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Atualizar por extratos', exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `/tmp/plannedwallet-premium-accounts-${width}.png`,
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
    await fillControl(page.getByLabel('Nome da conta'), 'Conta com texto preservado');
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Adicionar conta', exact: true }),
    ).toBeInViewport();
    if (width <= 700) {
      await page.setViewportSize({ width, height: 480 });
      const dialog = await page.getByRole('dialog').boundingBox();
      // Chromium may report subpixel noise at the viewport boundary.
      expect(Math.round(dialog!.height * 100) / 100).toBeLessThanOrEqual(480);
      await expectControlValue(page.getByLabel('Nome da conta'), 'Conta com texto preservado');
    }
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.goto('/workspaces');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

test('transaction detail panel preserves URL filters and browser back', async ({ page }) => {
  await signedIn(page);
  await page.route(`**/v1/transactions/${transaction.id}`, (route) =>
    route.fulfill({ json: transaction }),
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/transactions?from=2026-10-01&to=2026-10-31&type=expense');
  await fillControl(page.getByLabel('Buscar movimentos'), 'supermercado');
  await page.getByRole('button', { name: /Compra de supermercado/ }).click();
  await expect(page.locator('.dialog-detail')).toBeVisible();
  await expectControlValue(page.getByLabel('Descrição', { exact: true }), transaction.description);
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectControlValue(page.getByLabel('Buscar movimentos'), 'supermercado');
  await expectControlValue(await movementFilterControl(page, 'De'), '2026-10-01');
});

test('bulk category review affects only visible editable rows and keeps duplicate touch targets locked', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 900 });
  const categoryId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await page.route('**/v1/categories', (route) =>
    route.fulfill({
      json: [
        {
          id: categoryId,
          name: 'Casa',
          type: 'expense',
          color: '#f28a97',
          groupName: 'Geral',
          groupId: null,
        },
      ],
    }),
  );
  const items = [
    {
      ...transaction,
      id: '11111111-aaaa-4111-8111-111111111111',
      description: 'Luz da casa',
      sourceRow: 1,
      amount: -100,
      selected: true,
      duplicateLocked: false,
      duplicateCandidate: false,
      action: 'create',
      transactionType: 'expense',
      categoryId: null as string | null,
      metadata: null,
      candidateDescriptions: [],
      linkedTransactionId: null,
    },
    {
      ...transaction,
      id: '22222222-aaaa-4222-8222-222222222222',
      description: 'Mercado',
      sourceRow: 2,
      amount: -200,
      selected: true,
      duplicateLocked: false,
      duplicateCandidate: false,
      action: 'create',
      transactionType: 'expense',
      categoryId: null as string | null,
      metadata: null,
      candidateDescriptions: [],
      linkedTransactionId: null,
    },
    {
      ...transaction,
      id: '33333333-aaaa-4333-8333-333333333333',
      description: 'Duplicata',
      sourceRow: 3,
      amount: -100,
      selected: false,
      duplicateLocked: true,
      duplicateCandidate: true,
      action: 'recorded',
      transactionType: 'expense',
      categoryId: null as string | null,
      metadata: null,
      candidateDescriptions: [],
      linkedTransactionId: transaction.id,
    },
  ];
  const batch = {
    id,
    accountId: account.id,
    institution: 'mercado_pago',
    status: 'draft',
    version: 1,
    canIntegrate: true,
    canReprocess: false,
    sourceFormat: 'csv',
    fileName: 'synthetic.csv',
    reportType: 'account_statement',
    openingBalance: 1000,
    closingBalance: 600,
    openingMismatch: false,
    reconciliationCapability: 'running_balance',
    items,
  };
  let writes = 0;
  await page.route(`**/v1/imports/${id}**`, (route) => {
    if (route.request().method() === 'POST') {
      expect(new URL(route.request().url()).pathname).toBe(`/v1/imports/${id}/items/reviews`);
      const body = route.request().postDataJSON();
      expect(body.itemIds).toEqual([items[0].id]);
      expect(body.categoryId).toBe(categoryId);
      items[0].categoryId = categoryId;
      batch.version++;
      writes++;
    }
    return route.fulfill({ json: batch });
  });
  await page.goto(`/imports/${id}`);
  const target = await page.locator('.review-select-target').first().boundingBox();
  expect(target!.width).toBeGreaterThanOrEqual(48);
  await expect(page.getByLabel('Selecionar movimento 3')).toBeDisabled();
  await fillControl(page.getByRole('searchbox', { name: 'Buscar no extrato' }), 'Luz');
  await page.locator('.import-bulk summary').click();
  await chooseSelect(page.getByLabel('Categoria do lote'), categoryId);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Aplicar a 1 movimentos', exact: true }).click();
  await expect.poll(() => writes).toBe(1);
  expect(items[1].categoryId).toBeNull();
  await expectControlValue(page.getByLabel('Categoria do movimento 1'), categoryId);
});

test('premium accessibility with OS text scaling, reduced motion and narrow reflow', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedOSTextScale', { scale: 2 });
  await page.goto('/');
  await expect(page.locator('.current-balances')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: 'Adicionar conta', exact: true }),
  ).toBeInViewport();
  await fillControl(page.getByLabel('Nome da conta'), 'Conta com texto ampliado');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await cdp.send('Emulation.setEmulatedOSTextScale', { scale: 1 });
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 320,
    height: 720,
    deviceScaleFactor: 4,
    mobile: false,
  });
  await page.goto('/');
  await expect(page.locator('.current-balances')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('legacy accounts keep their institution and balance when renamed', async ({ page }) => {
  await signedIn(page);
  const legacy = { ...account, institution: 'nubank', name: 'Conta anterior' };
  let saved: Record<string, unknown> | undefined;
  await page.route('**/v1/accounts', (route) => route.fulfill({ json: [legacy] }));
  await page.route(`**/v1/accounts/${account.id}`, (route) => {
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { ...legacy, ...saved } });
  });
  await page.goto('/accounts');
  await accountAction(page, 'Editar conta');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Instituição')).toBeDisabled();
  await expectControlValue(dialog.getByLabel('Instituição'), 'nubank');
  await fillControl(dialog.getByLabel('Nome da conta'), 'Conta preservada');
  await dialog.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(saved).toEqual({
    name: 'Conta preservada',
    institution: 'nubank',
    type: account.type,
    defaultIncomeCategoryId: null,
    defaultExpenseCategoryId: null,
  });
});

function commitmentsFixture(month = '2026-11', populated = false) {
  const rule = {
    id: '55555555-5555-4555-8555-555555555555',
    accountId: account.id,
    categoryId: null,
    description: 'Internet residencial',
    amount: 9000,
    transactionType: 'expense',
    frequency: 'monthly',
    startDate: `${month}-10`,
    endDate: null,
    endedOn: null,
    version: 1,
  };
  return {
    today: `${month}-15`,
    month,
    through: `${month}-30`,
    schedules: populated ? [rule] : [],
    items: populated
      ? [
          {
            ...rule,
            scheduleId: rule.id,
            dueDate: `${month}-10`,
            status: 'overdue',
            transactionId: null,
            actualAmount: null,
          },
        ]
      : [],
    totalItems: populated ? 1 : 0,
    projection: [
      {
        accountId: account.id,
        name: account.name,
        kind: 'cash',
        balance: 10000,
        income: 0,
        expense: populated ? 9000 : 0,
        projected: populated ? 1000 : 10000,
        overdue: populated ? 1 : 0,
      },
    ],
    overdueCount: populated ? 1 : 0,
    overdueIncome: 0,
    overdueExpense: populated ? 9000 : 0,
  };
}
for (const skip of [true, false]) {
  test(`first workspace onboarding can be ${skip ? 'skipped' : 'completed with encryption'}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: skip ? 390 : 1440, height: 850 });
    await signedIn(page);
    let current = { ...workspace, onboardingPending: true };
    await page.route('**/v1/workspaces', (route) => route.fulfill({ json: [current] }));
    await page.route(`**/v1/workspaces/${workspace.id}/onboarding`, (route) => {
      expect(route.request().postDataJSON()).toEqual(
        skip ? { tourOutcome: 'skipped' } : { name: 'Minha casa', encrypted: true },
      );
      current = { ...current, onboardingPending: false };
      return route.fulfill({ json: current });
    });
    await page.goto('/');
    const setup = page.getByRole('dialog', { name: 'Bem-vindo ao PlannedWallet' });
    await expect(setup).toBeVisible();
    await setup.getByLabel('Nome do espaço').fill('Minha casa');
    await setup.getByRole('button', { name: 'Continuar', exact: true }).click();
    await setup.getByRole('switch', { name: 'Criptografar dados financeiros' }).check();
    if (skip) {
      await setup.getByRole('button', { name: 'Pular todo o tour' }).click();
    } else {
      await setup.getByRole('button', { name: 'Começar tour' }).click();
      const demo = page.frameLocator('iframe[title="Conheça o PlannedWallet"]');
      await expect(demo.getByRole('heading', { name: 'Abra as importações' })).toBeVisible();
      await demo.getByRole('button', { name: 'Pular tour' }).click();
    }
    await expect(setup).toHaveCount(0);
    await expect(page.locator('iframe[title="Conheça o PlannedWallet"]')).toHaveCount(0);
    await page.reload();
    await expect(setup).toHaveCount(0);
  });
}

test('an existing account sees the tour until its skip is recorded on the server', async ({
  page,
}) => {
  await signedIn(page);
  let skipped = false;
  await page.route('**/v1/tours', (route) => {
    if (route.request().method() === 'PUT') {
      expect(route.request().postDataJSON()).toEqual({
        tourIds: ['welcome-v1', 'planning-v1'],
        outcome: 'skipped',
      });
      skipped = true;
    }
    return route.fulfill({
      json: skipped
        ? ['welcome-v1', 'planning-v1'].map((tourId) => ({ tourId, outcome: 'skipped' }))
        : [],
    });
  });
  await page.goto('/planning?month=2026-12');
  const tour = page.frameLocator('iframe[title="Conheça o PlannedWallet"]');
  await expect(tour.getByRole('heading', { name: 'Abra as importações' })).toBeVisible();
  await tour.getByRole('button', { name: 'Pular tour' }).click();
  await expect(page.locator('iframe[title="Conheça o PlannedWallet"]')).toHaveCount(0);
  await expect(page).toHaveURL(/month=2026-12/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Planejamento mensal' })).toBeVisible();
  await expect(page.locator('iframe[title="Conheça o PlannedWallet"]')).toHaveCount(0);
  expect(skipped).toBeTruthy();
});

test('guided tour uses the app screens and keeps demonstration writes off the API', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 850 });
  let completed = false;
  await page.route('**/v1/tours', (route) => {
    if (route.request().method() === 'PUT') {
      expect(route.request().postDataJSON()).toEqual({
        tourIds: ['welcome-v1', 'planning-v1'],
        outcome: 'completed',
      });
      completed = true;
    }
    return route.fulfill({
      json: completed
        ? [
            { tourId: 'welcome-v1', outcome: 'completed' },
            { tourId: 'planning-v1', outcome: 'completed' },
          ]
        : [],
    });
  });
  const network: string[] = [];
  await page.route('**/v1/**', (route) => {
    if (route.request().frame().parentFrame()) {
      network.push(route.request().url());
      return route.abort();
    }
    return route.fallback();
  });
  await page.goto('/');
  const demo = page.frameLocator('iframe[title="Conheça o PlannedWallet"]');
  const nav = demo.getByRole('navigation', { name: 'Navegação móvel' });
  const next = demo.getByRole('button', { name: 'Continuar', exact: true });
  await expect(nav.getByRole('link', { name: 'Importar' })).toHaveAttribute(
    'data-tour-highlight',
    '',
  );
  await nav.getByRole('link', { name: 'Importar' }).click();
  await demo.getByRole('button', { name: 'Enviar extrato de exemplo' }).click();
  await expect(demo.getByText('Concluído', { exact: true })).toBeVisible();
  await next.click();
  await nav.getByRole('link', { name: 'Extrato' }).click();
  await demo.getByRole('searchbox', { name: 'Buscar movimentos' }).fill('Padaria');
  await expect(demo.getByText('Padaria da Praça')).toBeVisible();
  await expect(demo.getByText('Mercado do Bairro')).toHaveCount(0);
  await next.click();
  await nav.getByRole('button', { name: 'Abrir mais funções' }).click();
  await demo.getByRole('link', { name: 'Grupos e categorias' }).click();
  await demo.getByRole('button', { name: 'Adicionar categoria' }).click();
  await demo
    .getByRole('dialog', { name: 'Nova categoria' })
    .getByLabel('Nome', { exact: true })
    .fill('Compras de exemplo');
  await demo.getByRole('button', { name: 'Criar categoria' }).click();
  await expect(demo.getByText('Compras de exemplo', { exact: true })).toBeVisible();
  await next.click();
  await nav.getByRole('link', { name: 'Cartões', exact: true }).click();
  await demo.getByRole('button', { name: 'Novo cartão' }).click();
  await demo.getByLabel('Nome do cartão').fill('Cartão Viagem');
  await demo.getByRole('button', { name: 'Adicionar cartão' }).click();
  await expect(demo.getByRole('button', { name: 'Cartão Viagem' })).toBeVisible();
  await next.click();
  await demo.getByRole('button', { name: 'Abrir notificações' }).click();
  await demo.getByRole('button', { name: 'Marcar como lido', exact: true }).click();
  await expect(demo.getByRole('button', { name: 'Marcar como lido', exact: true })).toHaveCount(0);
  await demo
    .getByRole('dialog', { name: 'Notificações' })
    .getByRole('button', { name: 'Fechar' })
    .click();
  await next.click();
  await nav.getByRole('link', { name: 'Planejar' }).click();
  await expect(demo.getByRole('heading', { name: 'Seu mês em números' })).toBeVisible();
  await next.click();
  await demo.getByRole('button', { name: 'Mais ações do planejamento' }).click();
  await demo.getByRole('button', { name: 'Copiar mês anterior' }).click();
  await demo.getByRole('button', { name: 'Confirmar cópia do planejamento' }).click();
  await expect(
    demo
      .getByRole('region', { name: 'Notificações' })
      .getByText('Planejamento salvo. Seus lançamentos e saldos foram preservados.'),
  ).toBeVisible();
  await next.click();
  await demo.getByRole('button', { name: 'Mais ações do planejamento' }).click();
  await demo.getByRole('button', { name: 'Editar planejamento' }).click();
  const editor = demo.getByRole('dialog', { name: 'Preparar planejamento' });
  await editor.locator('[data-tour="plan-category"]').click();
  await editor.getByLabel('Nome da categoria').fill('Internet de exemplo');
  await editor.getByLabel('Valor previsto (opcional)').fill('90,00');
  await editor.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await editor.getByRole('button', { name: 'Salvar planejamento' }).click();
  await expect(editor).toHaveCount(0);
  await next.click();
  await demo.getByRole('button', { name: 'Mais ações do planejamento' }).click();
  await demo.getByRole('button', { name: 'Editar planejamento' }).click();
  await editor.getByRole('checkbox', { name: /Cartão de exemplo/ }).uncheck();
  await editor.getByRole('button', { name: 'Salvar planejamento' }).click();
  await expect(demo.getByRole('region', { name: 'Compromissos de cartão' })).toHaveCount(0);
  await next.click();
  await demo.getByRole('button', { name: 'Concluir', exact: true }).click();
  await expect(page.locator('iframe[title="Conheça o PlannedWallet"]')).toHaveCount(0);
  await expect.poll(() => completed).toBeTruthy();
  expect(network).toEqual([]);
});

test('the full tour can be reopened on desktop without changing the active space', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 1440, height: 850 });
  await page.goto('/settings?view=account');
  await page.getByRole('button', { name: 'Refazer tour guiado' }).click();
  const demo = page.frameLocator('iframe[title="Conheça o PlannedWallet"]');
  const sidebar = demo.getByRole('navigation', { name: 'Navegação principal' });
  const imports = sidebar.getByRole('link', { name: 'Importações' });
  await expect(imports).toHaveAttribute('data-tour-highlight', '');
  await imports.click();
  await expect(demo.getByRole('button', { name: 'Enviar extrato de exemplo' })).toHaveAttribute(
    'data-tour-highlight',
    '',
  );
  await demo.getByRole('button', { name: 'Pular tour' }).click();
  await expect(page.getByRole('button', { name: 'Refazer tour guiado' })).toBeVisible();
  await expect(page).toHaveURL(/settings\?view=account$/);
});

test('the planning tour is available from the monthly actions and can be skipped', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/planning?month=2026-12');
  await page.getByRole('button', { name: 'Mais ações do planejamento' }).click();
  await page.getByRole('button', { name: 'Ver tour do planejamento' }).click();
  const demo = page.frameLocator('iframe[title="Tour do planejamento"]');
  await expect(demo.getByText('Espaço de demonstração', { exact: true })).toBeVisible();
  await demo.getByRole('button', { name: 'Pular tour' }).click();
  await expect(page.locator('iframe[title="Tour do planejamento"]')).toHaveCount(0);
  await expect(page).toHaveURL(/month=2026-12/);
});

for (const width of [320, 390, 768, 1440])
  test(`commitments and cashflow remain usable at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 900 });
    const data = commitmentsFixture('2026-11', true);
    await page.route('**/v1/commitments?*', (route) => route.fulfill({ json: data }));
    await page.goto('/planning?view=commitments&month=2026-11');
    await expect(page.getByRole('heading', { name: 'Contas e recebimentos' })).toBeVisible();
    await expect(page.locator('.forecast-result')).toContainText('R$ 10,00');
    const filters = page.locator('.commitment-filters');
    const [status, accountFilter] = await filters.getByRole('combobox').evaluateAll((controls) =>
      controls.map((control) => ({
        top: control.getBoundingClientRect().top,
        height: control.getBoundingClientRect().height,
      })),
    );
    expect(status.top).toBeCloseTo(accountFilter.top);
    expect(status.height).toBeCloseTo(accountFilter.height);
    if (width <= 767) {
      const search = (await filters.getByRole('searchbox').boundingBox())!;
      expect(search.y + search.height).toBeLessThan(status.top);
    }
    await page.getByRole('button', { name: 'Novo compromisso', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Adicionar compromisso', exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `/tmp/plannedwallet-commitment-form-${width}.png`,
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.getByRole('button', { name: 'Pagar', exact: true }).click();
    await expect(
      page.getByRole('dialog').getByRole('group', { name: 'Como concluir' }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `/tmp/plannedwallet-commitment-payment-${width}.png`,
      fullPage: false,
    });
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.goto('/');
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.locator('.forecast-preview-result > strong')).toHaveText('••••••');
    await chooseTheme(page, 'claro');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
test('creates a monthly commitment with no opening balance or automatic financial posting', async ({
  page,
}) => {
  await signedIn(page);
  let saved: Record<string, unknown> | undefined;
  let receipt = '';
  await page.route('**/v1/commitments', (route) => {
    saved = route.request().postDataJSON();
    receipt = route.request().headers()['idempotency-key'];
    return route.fulfill({ json: { id: '55555555-5555-4555-8555-555555555555', ...saved } });
  });
  const financialWrites: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/v1/transactions'))
      financialWrites.push(r.url());
  });
  await page.goto('/planning?view=commitments&month=2026-11');
  await page.getByRole('button', { name: 'Novo compromisso', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await fillControl(dialog.getByLabel('Descrição', { exact: true }), 'Internet');
  await chooseSelect(dialog.getByRole('combobox', { name: /^Conta$/ }), account.id);
  await fillControl(dialog.getByLabel('Valor previsto (R$)', { exact: true }), '90,00');
  await fillControl(dialog.getByLabel('Primeiro vencimento', { exact: true }), '2026-11-10');
  await dialog.getByRole('button', { name: 'Adicionar compromisso', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(saved).toMatchObject({
    accountId: account.id,
    description: 'Internet',
    amount: 9000,
    frequency: 'monthly',
    transactionType: 'expense',
    startDate: '2026-11-10',
    categoryId: null,
  });
  expect(receipt).toBeTruthy();
  expect(financialWrites).toEqual([]);
});
test('links an imported payment without creating another transaction and preserves retry identity', async ({
  page,
}) => {
  await signedIn(page);
  const data = commitmentsFixture('2026-11', true);
  let attempts = 0;
  const keys: string[] = [];
  const bodies: unknown[] = [];
  await page.route('**/v1/commitments?*', (route) => route.fulfill({ json: data }));
  await page.route('**/v1/commitments/*/occurrences/*/candidates?*', (route) =>
    route.fulfill({
      json: [
        {
          ...transaction,
          description: 'Pagamento Internet',
          amount: -9000,
          transactionDate: '2026-11-10',
        },
      ],
    }),
  );
  await page.route('**/v1/commitments/*/occurrences/2026-11-10', (route) => {
    attempts++;
    keys.push(route.request().headers()['idempotency-key']);
    bodies.push(route.request().postDataJSON());
    if (attempts === 1)
      return route.fulfill({ status: 503, json: { title: 'Falha temporária. Tente novamente.' } });
    data.items[0].status = 'settled';
    data.items[0].transactionId = transaction.id as never;
    data.projection[0].expense = 0;
    data.projection[0].projected = 10000;
    return route.fulfill({
      json: {
        id: data.schedules[0].id,
        date: '2026-11-10',
        status: 'settled',
        transactionId: transaction.id,
      },
    });
  });
  const financialWrites: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/v1/transactions'))
      financialWrites.push(r.url());
  });
  await page.goto('/planning?view=commitments&month=2026-11');
  await page.getByRole('button', { name: 'Pagar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await chooseSelect(dialog.getByLabel('Lançamento realizado'), transaction.id);
  await dialog.getByRole('button', { name: 'Confirmar vínculo', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Falha temporária');
  await dialog.getByRole('button', { name: 'Confirmar vínculo', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(bodies[0]).toEqual({
    action: 'link',
    transactionId: transaction.id,
    transactionVersion: 1,
  });
  expect(financialWrites).toEqual([]);
  await expect(page.locator('.forecast-result')).toContainText('R$ 100,00');
});

test('registers the actual payment amount through the commitment workflow', async ({ page }) => {
  await signedIn(page);
  const data = commitmentsFixture('2026-11', true);
  let body: Record<string, unknown> | undefined;
  await page.route('**/v1/commitments?*', (route) => route.fulfill({ json: data }));
  await page.route('**/v1/commitments/*/occurrences/2026-11-10', (route) => {
    body = route.request().postDataJSON();
    data.items[0].status = 'settled';
    data.projection[0].expense = 0;
    data.projection[0].balance = 500;
    data.projection[0].projected = 500;
    return route.fulfill({ json: { status: 'settled', transactionId: transaction.id } });
  });
  await page.goto('/planning?view=commitments&month=2026-11');
  await page.getByRole('button', { name: 'Pagar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Registrar pagamento', exact: true }).click();
  await fillControl(dialog.getByLabel('Data realizada', { exact: true }), '2026-10-30');
  await fillControl(dialog.getByLabel('Valor realizado (R$)', { exact: true }), '95,00');
  await dialog.getByRole('button', { name: 'Confirmar pagamento', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(body).toEqual({ action: 'create', transactionDate: '2026-10-30', amount: 9500 });
  await expect(page.locator('.forecast-result')).toContainText('R$ 5,00');
});

const financeCardId = '55555555-5555-4555-8555-555555555551';
const financeHoldingId = '77777777-7777-4777-8777-777777777771';
function cardsFixture() {
  return {
    today: '2026-11-01',
    cards: [
      {
        id: financeCardId,
        accountId: '66666666-6666-4666-8666-666666666661',
        paymentAccountId: account.id,
        name: 'Cartão pessoal',
        closingDay: 10,
        dueDay: 20,
        limit: 30000,
        archived: false,
        version: 1,
        balance: -12000,
        debt: 12000,
        credit: 0,
        availableLimit: 18000,
        limitExceeded: 0,
        selectedMonth: '2026-11',
        purchases: [
          {
            id: '55555555-5555-4555-8555-555555555552',
            cardId: financeCardId,
            categoryId: null,
            description: 'Compra de mercado',
            purchaseDate: '2026-10-31',
            amount: 12000,
            installments: 1,
            firstBillMonth: '2026-11',
            canceled: false,
            version: 1,
          },
        ],
        bills: [
          {
            id: '55555555-5555-4555-8555-555555555553',
            cardId: financeCardId,
            month: '2026-11',
            closingDate: '2026-11-10',
            dueDate: '2026-11-20',
            total: 12000,
            paid: 0,
            creditApplied: 0,
            remaining: 12000,
            state: 'open',
            entries: [
              {
                id: '55555555-5555-4555-8555-555555555554',
                cardId: financeCardId,
                purchaseId: '55555555-5555-4555-8555-555555555552',
                transactionId: transaction.id,
                billMonth: '2026-11',
                kind: 'purchase',
                installmentNumber: 1,
                amount: -12000,
                description: 'Compra de mercado · 1/1',
                active: true,
              },
            ],
            payments: [],
          },
        ],
      },
    ],
  };
}
function wealthFixture(populated = true) {
  const totals = {
    asOf: '2026-11-01',
    assets: populated ? 455678 : 345678,
    liabilities: populated ? 12000 : 0,
    netWorth: populated ? 443678 : 345678,
    cash: 345678,
    reserves: 0,
    investments: populated ? 110000 : 0,
    otherAssets: 0,
    cardCredit: 0,
    cardDebt: populated ? 12000 : 0,
    overdrafts: 0,
    otherDebts: 0,
    benefitsExcluded: 0,
  };
  return {
    ...totals,
    holdings: populated
      ? [
          {
            id: financeHoldingId,
            accountId: '88888888-8888-4888-8888-888888888881',
            name: 'CDB Reserva',
            provider: 'Custódia manual',
            productType: 'fixed_income',
            capital: 100000,
            marketValue: 110000,
            valuationDate: '2026-11-01',
            valuationMethod: 'manual',
            openedDate: '2026-11-01',
            lastEventId: null,
            archived: false,
            version: 1,
            unrealized: 10000,
            realized: 0,
            totalResult: 10000,
            stale: false,
            events: [],
          },
        ]
      : [],
    items: [],
    history: populated
      ? [
          {
            id: '99999999-9999-4999-8999-999999999991',
            kind: 'snapshot',
            createdAt: '2026-11-01T12:00:00Z',
            data: totals,
          },
        ]
      : [],
  };
}
async function financeFixtures(page: Page) {
  const cards = cardsFixture();
  const wealth = wealthFixture();
  await page.route('**/v1/cards', (r) => r.fulfill({ json: cards }));
  await page.route('**/v1/cards', (r) => r.fulfill({ json: cards }));
  await page.route('**/v1/wealth', (r) => r.fulfill({ json: wealth }));
  await page.route('**/v1/wealth/overview', (r) => r.fulfill({ json: wealth }));
  return { cards, wealth };
}
for (const width of [320, 390, 768, 1440])
  test(`cards and wealth responsive workflows at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await financeFixtures(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/cards?month=2026-11');
    await expect(
      page.getByRole('heading', { name: 'Cartões e faturas', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.credit-card-frame').first()).toContainText('R$ 120,00');
    const billStats = page.locator('.card-bill-stats');
    const credits = billStats.getByText('Créditos aplicados', { exact: true });
    const help = billStats.getByRole('button', { name: 'Ajuda: Créditos aplicados na fatura' });
    await expect(help).toBeVisible();
    const [labelBox, helpBox] = await Promise.all([credits.boundingBox(), help.boundingBox()]);
    expect(helpBox!.x).toBeGreaterThanOrEqual(labelBox!.x + labelBox!.width);
    await expect(billStats.locator('dd').last()).toHaveText('R$ 120,00');
    const values = await billStats.locator('dd').evaluateAll((elements) =>
      elements.map((element) => {
        const { x, y } = element.getBoundingClientRect();
        return { x, y };
      }),
    );
    expect(values[1].x).toBeGreaterThan(values[0].x);
    expect(Math.abs(values[0].y - values[1].y)).toBeLessThan(1);
    expect(Math.abs(values[2].y - values[3].y)).toBeLessThan(1);

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'Compra', exact: true }).click();
    await expect(
      page.getByRole('dialog').getByLabel('Valor total da compra (R$)', { exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `/tmp/plannedwallet-card-purchase-${width}.png`,
      fullPage: false,
    });
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.getByRole('button', { name: 'Pagar ou vincular', exact: true }).click();
    await expect(
      page.getByRole('dialog').getByRole('group', { name: 'Modo de pagamento da fatura' }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.goto('/wealth');
    await expect(
      page.getByRole('heading', { name: 'Investimentos e patrimônio', exact: true }),
    ).toBeVisible();
    await expect(page.getByText('CDB Reserva', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'Atualizar valor', exact: true }).click();
    await expect(
      page
        .getByRole('dialog')
        .getByLabel('Valor total atualizado da posição (R$)', { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `/tmp/plannedwallet-investment-value-${width}.png`,
      fullPage: false,
    });
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await chooseTheme(page, 'claro');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'Evolução', exact: true }).click();
    await expect(page.locator('.wealth-chart')).toBeVisible();
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.locator('.wealth-chart')).toHaveCount(0);
    await expect(page.locator('.wealth-net-worth strong')).toHaveText('••••••');
  });
test('creates a credit card and sends an exact installment purchase without debiting the bank', async ({
  page,
}) => {
  await signedIn(page);
  const { cards } = await financeFixtures(page);
  const writes: unknown[] = [];
  await page.route('**/v1/cards', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: cards.cards[0] });
  });
  await page.route('**/v1/cards/*/purchases', (route) => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { ...cards.cards[0].purchases[0], firstBillMonth: '2026-11' } });
  });
  await page.goto('/cards?month=2026-11');
  await page.getByRole('button', { name: 'Novo cartão', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await fillControl(dialog.getByLabel('Nome do cartão', { exact: true }), 'Meu cartão');
  await fillControl(dialog.getByLabel('Limite informado (R$)', { exact: true }), '2.500,00');
  await dialog.getByRole('button', { name: 'Adicionar cartão', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]).toMatchObject({
    name: 'Meu cartão',
    paymentAccountId: null,
    closingDay: 10,
    dueDay: 20,
    limit: 250000,
  });
  await page.getByRole('button', { name: 'Compra', exact: true }).click();
  dialog = page.getByRole('dialog');
  await fillControl(dialog.getByLabel('Descrição da compra', { exact: true }), 'Compra parcelada');
  await fillControl(dialog.getByLabel('Valor total da compra (R$)', { exact: true }), '100,01');
  await fillControl(dialog.getByLabel('Quantidade de parcelas', { exact: true }), '3');
  await fillControl(dialog.getByLabel('Data da compra', { exact: true }), '2026-10-31');
  await fillControl(dialog.getByLabel('Primeira fatura (opcional)', { exact: true }), '2026-11');
  await dialog.getByRole('button', { name: 'Registrar compra', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[1]).toMatchObject({
    amount: 10001,
    installments: 3,
    firstBillMonth: '2026-11',
    purchaseDate: '2026-10-31',
  });
});
test('links a card payment from the statement with an idempotent retry', async ({ page }) => {
  await signedIn(page);
  const { cards } = await financeFixtures(page);
  const keys: string[] = [];
  const writes: unknown[] = [];
  await page.route('**/v1/cards/*/candidates?*', (r) =>
    r.fulfill({
      json: [
        {
          ...transaction,
          amount: -12000,
          description: 'Pagamento do cartão',
          transactionDate: '2026-10-31',
          managedKind: null,
          refundOfId: null,
        },
      ],
    }),
  );
  await page.route('**/v1/cards/*/bills/*/payments', (r) => {
    keys.push(r.request().headers()['idempotency-key']);
    writes.push(r.request().postDataJSON());
    if (keys.length === 1)
      return r.fulfill({ status: 503, json: { title: 'Tente confirmar novamente.' } });
    cards.cards[0].bills[0].remaining = 0;
    cards.cards[0].bills[0].paid = 12000;
    cards.cards[0].debt = 0;
    return r.fulfill({ json: { id: 'synthetic-payment' } });
  });
  await page.goto('/cards?month=2026-11');
  await page.getByRole('button', { name: 'Pagar ou vincular', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await chooseSelect(dialog.getByLabel('Saída do extrato', { exact: true }), transaction.id);
  await dialog.getByRole('button', { name: 'Vincular pagamento', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Tente confirmar');
  await dialog.getByRole('button', { name: 'Vincular pagamento', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(keys[0]).toBe(keys[1]);
  expect(writes[0]).toMatchObject({
    mode: 'link',
    amount: 12000,
    accountId: account.id,
    transactionId: transaction.id,
    transactionVersion: 1,
    date: '2026-10-31',
  });
});
test('values a holding without financial posting and records a redemption with separated capital', async ({
  page,
}) => {
  await signedIn(page);
  const { wealth } = await financeFixtures(page);
  const writes: Record<string, unknown>[] = [];
  await page.route('**/v1/wealth/holdings/*/operations', (r) => {
    const body = r.request().postDataJSON();
    writes.push(body);
    if (body.kind === 'valuation') wealth.holdings[0].marketValue = 120000;
    return r.fulfill({ json: wealth.holdings[0] });
  });
  await page.goto('/wealth');
  await page.getByRole('button', { name: 'Atualizar valor', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await fillControl(
    dialog.getByLabel('Valor total atualizado da posição (R$)', { exact: true }),
    '1.200,00',
  );
  await dialog.getByRole('button', { name: 'Salvar avaliação', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]).toMatchObject({ kind: 'valuation', marketValue: 120000 });
  expect(writes[0].accountId).toBeUndefined();
  await page.getByRole('button', { name: 'Ver detalhes', exact: false }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Resgate', exact: true }).click();
  dialog = page.getByRole('dialog');
  await chooseSelect(dialog.getByLabel('Conta da movimentação', { exact: true }), account.id);
  await fillControl(dialog.getByLabel('Valor líquido recebido (R$)', { exact: true }), '600,00');
  await dialog.getByRole('button', { name: 'Estimar capital proporcional', exact: true }).click();
  await expectControlValue(
    dialog.getByLabel('Capital que está sendo resgatado (R$)', { exact: true }),
    '500,00',
  );
  await expect(dialog.locator('.finance-review')).toContainText('R$ 100,00');
  await dialog.getByRole('button', { name: 'Registrar movimentação', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[1]).toMatchObject({
    kind: 'redemption',
    amount: 60000,
    capitalRemoved: 50000,
    accountId: account.id,
  });
});
test('registers an existing investment and an asset without duplicating a bank movement', async ({
  page,
}) => {
  await signedIn(page);
  const { wealth } = await financeFixtures(page);
  const writes: Record<string, unknown>[] = [];
  const financial: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/v1/transactions')) financial.push(r.url());
  });
  await page.route('**/v1/wealth/holdings', (r) => {
    writes.push(r.request().postDataJSON());
    return r.fulfill({ json: wealth.holdings[0] });
  });
  await page.route('**/v1/wealth/items', (r) => {
    writes.push(r.request().postDataJSON());
    return r.fulfill({ json: { id: 'asset' } });
  });
  await page.goto('/wealth');
  await page.getByRole('button', { name: 'Novo investimento', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await fillControl(
    dialog.getByLabel('Nome do investimento', { exact: true }),
    'Aplicação existente',
  );
  await fillControl(dialog.getByLabel('Capital já investido (R$)', { exact: true }), '1.000,00');
  await fillControl(dialog.getByLabel('Valor total atualizado (R$)', { exact: true }), '1.100,00');
  await dialog.getByRole('button', { name: 'Cadastrar investimento', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]).toMatchObject({ capital: 100000, marketValue: 110000 });
  await page.getByRole('button', { name: 'Bens e dívidas', exact: true }).click();
  await page.getByRole('button', { name: 'Adicionar posição', exact: true }).click();
  dialog = page.getByRole('dialog');
  await fillControl(dialog.getByLabel('Nome do bem ou dívida', { exact: true }), 'Moto');
  await fillControl(dialog.getByLabel('Valor atual informado (R$)', { exact: true }), '10.000,00');
  await dialog.getByRole('button', { name: 'Adicionar posição', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[1]).toMatchObject({ name: 'Moto', kind: 'asset', value: 1000000 });
  expect(financial).toEqual([]);
});

test('links a historical investment movement already included in the current position', async ({
  page,
}) => {
  await signedIn(page);
  const { wealth } = await financeFixtures(page);
  let saved: Record<string, unknown> | undefined;
  await page.route('**/v1/wealth/holdings/*/candidates?*', (r) =>
    r.fulfill({
      json: [
        {
          ...transaction,
          description: 'Aporte antigo',
          amount: -10000,
          transactionDate: '2026-10-10',
          managedKind: null,
          refundedAmount: 0,
          refundOfId: null,
        },
      ],
    }),
  );
  await page.route('**/v1/wealth/holdings/*/operations', (r) => {
    saved = r.request().postDataJSON();
    return r.fulfill({ json: wealth.holdings[0] });
  });
  await page.goto('/wealth');
  await page.getByRole('button', { name: 'Ver detalhes', exact: false }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Aporte', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Já está no extrato', exact: true }).click();
  await chooseSelect(dialog.getByLabel('Conta da movimentação', { exact: true }), account.id);
  await chooseSelect(dialog.getByLabel('Movimento do extrato', { exact: true }), transaction.id);
  await dialog
    .getByLabel('Este movimento já está incluído na posição cadastrada', { exact: true })
    .check();
  await dialog.getByRole('button', { name: 'Registrar movimentação', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(saved).toMatchObject({
    kind: 'contribution',
    date: '2026-10-10',
    amount: 10000,
    includedInPosition: true,
    transactionId: transaction.id,
  });
  expect(saved?.marketValue).toBeUndefined();
});
test('cards and wealth support enlarged text and narrow reflow', async ({ page }) => {
  await signedIn(page);
  await financeFixtures(page);
  await page.setViewportSize({ width: 320, height: 850 });
  await page.goto('/cards?month=2026-11');
  await page.addStyleTag({ content: 'html{font-size:200% !important}' });
  await expect(page.getByRole('heading', { name: 'Cartões e faturas', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: '/tmp/plannedwallet-cards-large-text.png', fullPage: true });
  await page.goto('/wealth');
  await page.addStyleTag({ content: 'html{font-size:200% !important}' });
  await expect(
    page.getByRole('heading', { name: 'Investimentos e patrimônio', exact: true }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: '/tmp/plannedwallet-wealth-large-text.png', fullPage: true });
});

for (const width of [360, 1440])
  test(`benefit credit planning month is configurable and recalculates without changing bank dates at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    let following = false;
    let version = 1;
    const aleloId = '77777777-7777-4777-8777-777777777777';
    await page.route(`**/v1/accounts/${aleloId}/benefit-planning-month`, async (route) => {
      expect(route.request().method()).toBe('PATCH');
      expect(route.request().headers()['if-match']).toBe(String(version));
      const body = route.request().postDataJSON();
      following = body.benefitCreditMonth === 'following';
      version++;
      await route.fulfill({
        json: { ...account, id: aleloId, version, benefitCreditMonth: body.benefitCreditMonth },
      });
    });
    await page.route('**/v1/planning/**', async (route) => {
      const plan = monthlyPlan('2026-11');
      await route.fulfill({
        json: {
          ...plan,
          benefitAccounts: [
            {
              id: aleloId,
              name: 'Alelo VA',
              version,
              benefitCreditMonth: following ? 'following' : 'received',
            },
          ],
          totals: {
            ...plan.totals,
            plannedIncome: 70000,
            actualIncome: following ? 70000 : 0,
            incomeDifference: following ? 0 : -70000,
          },
        },
      });
    });
    await page.goto('/planning?month=2026-11');
    await page.getByText('Regra de créditos VA/VR', { exact: true }).click();
    const notice = page.getByRole('region', { name: 'Competência do VA/VR' });
    const income = page.getByRole('article', { name: 'Receitas', exact: true });
    await expect(income.getByText('R$ 0,00', { exact: true })).toBeVisible();
    await notice.getByRole('button', { name: 'Usar no mês seguinte' }).click();
    await expect(
      notice.getByText('Créditos de outubro de 2026 entram em novembro de 2026.'),
    ).toBeVisible();
    await expect(income.locator('strong').first()).toHaveText('R$ 700,00');
    await expect(income).toContainText('Previsto R$ 700,00');
    await page.reload();
    await page.getByText('Regra de créditos VA/VR', { exact: true }).click();
    await expect(notice.getByRole('button', { name: 'Usar mês do recebimento' })).toBeVisible();
    await notice.getByRole('button', { name: 'Usar mês do recebimento' }).click();
    await expect(income.getByText('R$ 0,00', { exact: true })).toBeVisible();
    expect(following).toBe(false);
    expect(version).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

const redesignedRoutes = [
  ['/', 'Visão geral'],
  ['/?view=analysis', 'Visão geral'],
  ['/analytics', 'Métricas'],
  ['/transactions', 'Movimentações'],
  ['/accounts', 'Minhas contas'],
  ['/planning', 'Planejamento mensal'],
  ['/planning?view=commitments', 'Contas e recebimentos'],
  ['/imports', 'Importar extratos e faturas'],
  ['/categories', 'Categorias'],
  ['/counterparties', 'Pessoas e empresas'],
  ['/cards', 'Cartões e faturas'],
  ['/wealth', 'Investimentos e patrimônio'],
  ['/settings', 'Ajustes'],
  ['/workspaces', 'Seus espaços'],
] as const;
for (const width of [390, 1440])
  for (const theme of ['light', 'dark'])
    test(`shared interface remains usable across all routes at ${width}px in ${theme}`, async ({
      page,
    }, info) => {
      await signedIn(page);
      await page.addInitScript(
        (value) => localStorage.setItem('plannedwallet-theme', value),
        theme,
      );
      await page.setViewportSize({ width, height: 1000 });
      for (const [path, title] of redesignedRoutes) {
        await page.goto(path);
        const heading = page.getByRole('heading', {
          level: 1,
          name: title,
          exact: title !== 'Seus espaços',
        });
        if (path === '/' || path.startsWith('/?')) {
          await expect(page.getByRole('region', { name: 'Saldos atuais' })).toBeVisible();
        } else {
          await expect(heading).toBeVisible({ timeout: 15000 });
        }
        await expect(page.locator('h1')).toHaveCount(1);
        await expect(page.locator('.app-loading')).toHaveCount(0);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(
            document
              .getAnimations()
              .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
              .map((a) => a.finished.catch(() => {})),
          );
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          path,
        ).toBe(true);
        const action = page.locator('.page-header-actions button:visible').first();
        if (await action.count()) {
          const target = await action.boundingBox();
          expect(
            Math.round(target!.height * 100) / 100,
            `${path}: primary action target`,
          ).toBeGreaterThanOrEqual(44);
        }
        await page.screenshot({
          path: info.outputPath(`${path.replace(/[^a-z0-9]/gi, '_') || 'overview'}.png`),
          fullPage: true,
        });
      }
    });
test('additional finance modules are discoverable from the shared mobile navigation', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const more = await appMenuTrigger(page);
  await more.click();
  const menu = page.getByRole('dialog', { name: 'Menu do espaço' });
  await menu.getByRole('link', { name: 'Cartões e faturas' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Cartões e faturas' })).toBeVisible();
  await expect(menu).not.toBeVisible();
  await more.click();
  await menu.getByRole('link', { name: 'Investimentos e patrimônio' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Investimentos e patrimônio' }),
  ).toBeVisible();
});
test('new shared forms and account controls remain usable with a narrow viewport and large text', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/accounts');
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await page.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Adicionar conta', exact: true }),
  ).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const field = dialog.getByRole('textbox', { name: 'Nome da conta', exact: true });
  await fillControl(field, 'Minha conta');
  await expectControlValue(field, 'Minha conta');
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Adicionar conta', exact: true })).toBeFocused();
});

test('overview keeps current balances independent of month selection and links to metrics', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/?month=2026-10&view=analysis');
  await expect(page.getByRole('region', { name: 'Saldos atuais', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Fluxo financeiro', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Últimos movimentos', exact: true }),
  ).toBeVisible();
  const before = await page.locator('.hero-balance').innerText();
  await fillControl(page.getByLabel('Mês da visão geral'), '2026-09');
  await expectControlValue(page.getByLabel('Mês da visão geral'), '2026-09');
  expect(new URL(page.url()).searchParams.has('view')).toBe(false);
  await expect(page.locator('.hero-balance')).toHaveText(before);
  await page
    .getByRole('button', { name: 'Ocultar valores', exact: true })
    .and(page.locator(':visible'))
    .click();
  await expect(
    page.getByRole('region', { name: 'Fluxo financeiro', exact: true }),
  ).not.toContainText('R$');
  await expect(page.locator('.hero-balance')).toHaveText('••••••');
});
test('account filters explain empty results and keep account and card workspaces connected', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/accounts');
  await chooseSelect(page.getByLabel('Tipo de conta', { exact: true }), 'benefits');
  await expect(
    page.getByRole('heading', { name: 'Nenhuma conta neste filtro', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.account-record')).toHaveCount(0);
  await chooseSelect(page.getByLabel('Tipo de conta', { exact: true }), 'all');
  await expect(page.locator('.account-record')).toHaveCount(1);
  const navigation = page.getByRole('navigation', { name: 'Navegação principal', exact: true });
  await test.step('Open cards from the accounts navigation', async () => {
    await navigation.getByRole('link', { name: 'Cartões e faturas', exact: true }).click();
    await expect(page).toHaveURL(/\/cards(?:\?|$)/);
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Cartões e faturas' })).toBeVisible();
  await test.step('Return to balances from the accounts navigation', async () => {
    await navigation.getByRole('link', { name: 'Contas', exact: true }).click();
    await expect(page).toHaveURL(/\/accounts(?:\?|$)/);
  });
  await expect(page.locator('.account-record')).toHaveCount(1);
});
test('directory creation is isolated from browsing, retains failed input and refreshes automation filters', async ({
  page,
}) => {
  await signedIn(page);
  let created = false;
  let fail = true;
  await page.route('**/v1/counterparties', async (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ name: 'Mercado do bairro' });
      if (fail) return route.fulfill({ status: 500, json: { message: 'Falha temporária' } });
      created = true;
      return route.fulfill({ json: { ...automationAgent, name: 'Mercado do bairro', rules: [] } });
    }
    return route.fulfill({
      json: created ? [{ ...automationAgent, name: 'Mercado do bairro', rules: [] }] : [],
    });
  });
  await page.goto('/counterparties');
  await expect(page.getByRole('button', { name: 'Cadastrar', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Novo cadastro', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova pessoa ou estabelecimento' });
  await fillControl(dialog.getByLabel('Nome', { exact: true }), 'Mercado do bairro');
  await dialog.getByRole('button', { name: 'Cadastrar', exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expectControlValue(dialog.getByLabel('Nome', { exact: true }), 'Mercado do bairro');
  fail = false;
  await dialog.getByRole('button', { name: 'Cadastrar', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.counterparty-panel > summary')).toContainText('Mercado do bairro');
  await chooseSelect(page.getByLabel('Filtrar automação', { exact: true }), 'automated');
  await expect(page.getByRole('heading', { name: 'Nenhum cadastro neste filtro' })).toBeVisible();
  await chooseSelect(page.getByLabel('Filtrar automação', { exact: true }), 'manual');
  await expect(page.locator('.counterparty-panel')).toHaveCount(1);
});
test('visible date controls remove one bound without losing movement type or the other date', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/transactions?type=income&from=2026-10-01&to=2026-10-31');
  await fillControl(await movementFilterControl(page, 'De'), '');
  const url = new URL(page.url());
  expect(url.searchParams.has('from')).toBe(false);
  expect(url.searchParams.get('to')).toBe('2026-10-31');
  expect(url.searchParams.get('type')).toBe('income');
  await expectControlValue(await movementFilterControl(page, 'Até'), '2026-10-31');
  await page.getByRole('button', { name: 'Ver movimentos', exact: true }).click();
  await expect(page.getByRole('button', { name: /Compra de supermercado/ })).toBeVisible();
});
test('settings retain the chosen section on reload and offer labelled theme previews', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/settings?view=data');
  await expect(page.getByRole('button', { name: 'Dados', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Dados', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Aparência', exact: true }).click();
  await page.getByRole('button', { name: 'Tema claro', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Tema escuro', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.settings-shortcut')).toHaveCount(0);
  await page.getByRole('button', { name: 'Conta', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sair da conta', exact: true })).toBeVisible();
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Gerenciar espaços', exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole('navigation', { name: 'Navegação principal' })
      .getByRole('link', { name: 'Gerenciar espaços', exact: true }),
  ).toBeVisible();
});

async function saveAccountForFeedback(page: Page, clock = false, spaces?: (typeof workspace)[]) {
  // Measure layout independently of the page-entry translate animation, including with a fake clock.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page);
  let current = { ...account };
  await page.route('**/v1/accounts', (route) => route.fulfill({ json: [current] }));
  await page.route(`**/v1/accounts/${account.id}`, (route) => {
    current = { ...current, ...route.request().postDataJSON(), version: current.version + 1 };
    return route.fulfill({ json: current });
  });
  if (spaces) await page.route('**/v1/workspaces', (route) => route.fulfill({ json: spaces }));
  if (clock) await page.clock.install();
  await page.goto('/accounts');
  await expect(page.locator('.account-record')).toBeVisible();
  const before = await page.locator('.account-record').boundingBox();
  await accountAction(page, 'Editar conta');
  const dialog = page.getByRole('dialog', { name: 'Editar conta', exact: true });
  await fillControl(dialog.getByLabel('Nome da conta', { exact: true }), 'Minha conta');
  await dialog.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.locator('.notification-viewport').getByText('Conta salva.', { exact: true }),
  ).toBeVisible();
  const after = await page.locator('.account-record').boundingBox();
  expect(after!.y).toBe(before!.y);
}
for (const width of [390, 1440])
  test(`save feedback floats without changing page layout and remains available in the notification center at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await saveAccountForFeedback(page);
    await expect(page.locator('.accounts-page .form-success')).toHaveCount(0);
    await page
      .locator('.notification-viewport')
      .getByRole('button', { name: 'Dispensar notificação', exact: true })
      .click();
    await expect(page.locator('.notification-toast')).toHaveCount(0);
    await page.getByRole('button', { name: 'Abrir notificações', exact: true }).click();
    const history = page.getByRole('dialog', { name: 'Notificações', exact: true });
    await expect(history.getByText('Conta salva.', { exact: true })).toBeVisible();
    await history.getByRole('button', { name: 'Limpar notificações', exact: true }).click();
    await expect(history.getByText('Nenhuma notificação', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
for (const width of [390, 1440])
  test(`financial notifications keep alerts and controls visible at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 844 });
    const alert = {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      kind: 'bill',
      title: 'Fatura Mercado Pago vence em 10/12/2026.',
      href: '/cards',
      createdAt: '2026-12-07T12:00:00Z',
      readAt: null as string | null,
    };
    let dismissed = false;
    let releaseRead!: () => void;
    const readResponse = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    await page.route('**/v1/alerts/sync', (route) =>
      route.fulfill({
        json: {
          items: dismissed ? [] : [alert],
          preferences: {
            dueDays: 3,
            budgetPercent: 80,
            bills: true,
            budgets: true,
            negativeBalance: true,
            goals: true,
          },
        },
      }),
    );
    await page.route(`**/v1/alerts/${alert.id}`, async (route) => {
      if (route.request().postDataJSON().action === 'read') {
        await readResponse;
        alert.readAt = alert.createdAt;
      } else dismissed = true;
      return route.fulfill({ json: {} });
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Abrir notificações', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Notificações', exact: true });
    await expect(dialog.getByText(alert.title)).toBeVisible();
    await expect(dialog.getByText('Nenhuma notificação', { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('link', { name: 'Ver detalhes' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await dialog.getByRole('button', { name: 'Marcar como lido' }).click();
    await expect(dialog.getByRole('button', { name: 'Marcar como lido' })).toHaveCount(0);
    releaseRead();
    await dialog.getByRole('button', { name: 'Dispensar alerta' }).click();
    await expect(dialog.getByText('Nenhuma notificação', { exact: true })).toBeVisible();
    await dialog.getByText('Preferências de alertas', { exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Salvar preferências' })).toBeVisible();
  });
test('marks all financial alerts in one request and keeps individual controls usable', async ({
  page,
}) => {
  await signedIn(page);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const items = ['Alerta da fatura', 'Alerta do orçamento'].map((title, index) => ({
    id: `alert-${index}`,
    title,
    kind: 'bill',
    href: '/cards',
    createdAt: '2026-12-07T12:00:00Z',
    readAt: null,
  }));
  await page.route('**/v1/alerts/sync', (route) =>
    route.fulfill({
      json: {
        items,
        preferences: {
          dueDays: 3,
          budgetPercent: 80,
          bills: true,
          budgets: true,
          negativeBalance: true,
          goals: true,
        },
      },
    }),
  );
  await page.route('**/v1/alerts/read-all', async (route) => {
    expect(route.request().method()).toBe('PATCH');
    await barrier;
    await route.fulfill({ json: { status: 'updated' } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Abrir notificações', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Notificações', exact: true });
  await dialog.getByRole('button', { name: 'Marcar todas como lidas' }).click();
  await expect(dialog.getByRole('button', { name: 'Marcando…' })).toBeDisabled();
  await expect(dialog.getByRole('link', { name: 'Ver detalhes' }).first()).toBeEnabled();
  release();
  await expect(dialog.getByRole('button', { name: 'Marcar como lido', exact: true })).toHaveCount(
    0,
  );
  await expect(dialog.getByText(items[0].title)).toBeVisible();
});

test('restores a dismissed financial alert when the background write fails', async ({ page }) => {
  await signedIn(page);
  const alert = {
    id: 'failing-alert',
    title: 'Fatura próxima',
    kind: 'bill',
    href: '/cards',
    createdAt: '2026-12-07T12:00:00Z',
    readAt: null,
  };
  await page.route('**/v1/alerts/sync', (route) =>
    route.fulfill({
      json: {
        items: [alert],
        preferences: {
          dueDays: 3,
          budgetPercent: 80,
          bills: true,
          budgets: true,
          negativeBalance: true,
          goals: true,
        },
      },
    }),
  );
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/v1/alerts/${alert.id}`, async (route) => {
    await barrier;
    await route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Abrir notificações', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Notificações', exact: true });
  await dialog.getByRole('button', { name: 'Dispensar alerta' }).click();
  await expect(dialog.getByText(alert.title)).toHaveCount(0);
  release();
  await expect(dialog.getByText(alert.title)).toBeVisible();
  await expect(page.locator('.notification-viewport')).toContainText(
    'Não foi possível dispensar o alerta.',
  );
});

test('notification timeout pauses while reading and dismissed feedback remains in session history', async ({
  page,
}) => {
  await saveAccountForFeedback(page, true);
  const toast = page.locator('.notification-toast');
  await toast.hover();
  await page.clock.fastForward(12000);
  await expect(toast).toBeVisible();
  await page.getByLabel('Tipo de conta', { exact: true }).hover();
  await page.clock.fastForward(8000);
  await expect(toast).toHaveCount(0);
  await page.getByRole('button', { name: 'Abrir notificações', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: 'Notificações' }).getByText('Conta salva.', { exact: true }),
  ).toBeVisible();
});
test('notification history is cleared when switching financial spaces', async ({ page }) => {
  const other = {
    ...workspace,
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Outro',
    isDefault: false,
  };
  await saveAccountForFeedback(page, false, [workspace, other]);
  await chooseSelect(page.getByRole('combobox', { name: 'Espaço ativo' }), other.id);
  await expect(page).toHaveURL('/');
  await expect(
    page.getByRole('combobox', { name: 'Espaço ativo' }).filter({ hasText: 'Outro' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Abrir notificações', exact: true }).click();
  const notifications = page.getByRole('dialog', { name: 'Notificações', exact: true });
  await expect(notifications).toBeVisible();
  await expect(notifications).not.toContainText('Conta salva.');
  await expect(notifications.getByText('Nenhuma notificação', { exact: true })).toBeVisible();
});
test('keyboard tooltips dismiss before the dialog and preserve its close action', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Adicionar conta', exact: true });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Fechar', exact: true })).toBeFocused();
  await expect(page.getByRole('tooltip').filter({ hasText: 'Fechar' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Adicionar conta', exact: true })).toBeFocused();
});
test.describe('help on touch screens', () => {
  test.use({ hasTouch: true });
  test('financial help opens with a tap and icon actions still work with the first tap', async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width: 320, height: 850 });
    await page.goto('/planning?month=2026-11');
    const help = page.getByRole('button', { name: 'Ajuda: Receitas', exact: true });
    await help.tap();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText('Receitas realizadas e previstas no mês selecionado.');
    const box = await tooltip.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    await page.getByLabel('Mês do planejamento', { exact: true }).tap();
    await expect(tooltip).toHaveCount(0);
    await page.goto('/?month=2026-10');
    await page.getByLabel('Mês da visão geral', { exact: true }).tap();
    await page.getByRole('button', { name: 'Setembro de 2026', exact: true }).tap();
    await expectControlValue(page.getByLabel('Mês da visão geral'), '2026-09');
  });
});

test('an operation completing after a space switch cannot add feedback to the new space', async ({
  page,
}) => {
  await signedIn(page);
  const other = {
    ...workspace,
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Outro',
    isDefault: false,
  };
  await page.route('**/v1/workspaces', (route) => route.fulfill({ json: [workspace, other] }));
  let release!: () => void;
  let started = false;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/v1/accounts/${account.id}`, async (route) => {
    started = true;
    await pending;
    return route.fulfill({ json: { ...account, name: 'Minha conta', version: 2 } });
  });
  await page.goto('/accounts');
  await accountAction(page, 'Editar conta');
  const dialog = page.getByRole('dialog', { name: 'Editar conta', exact: true });
  await fillControl(dialog.getByLabel('Nome da conta', { exact: true }), 'Minha conta');
  await dialog.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await expect.poll(() => started).toBe(true);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await openWorkspaceSwitcher(page);
  await page.getByRole('link', { name: 'Abrir espaço Outro', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(
    page.getByRole('combobox', { name: 'Espaço ativo' }).filter({ hasText: 'Outro' }),
  ).toBeVisible();
  const response = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.url().endsWith(`/accounts/${account.id}`),
  );
  release();
  await (await response).finished();
  await page.getByRole('button', { name: 'Abrir notificações', exact: true }).click();
  const notifications = page.getByRole('dialog', { name: 'Notificações', exact: true });
  await expect(notifications).toBeVisible();
  await expect(notifications).not.toContainText('Conta salva.');
});

for (const width of [390, 1440])
  test(`compact headers keep planning actions reachable without a saved-state toolbar at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.route('**/v1/planning/2026-10', (route) =>
      route.fulfill({ json: monthlyPlan('2026-10', 1) }),
    );
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/planning?month=2026-11');
    await expect(page.locator('.app-header .header-create')).toHaveCount(0);
    await expect(page.locator('.app-header .workspace-pill')).toHaveCount(0);
    await expect(page.getByText('Planejamento salvo', { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Copiar mês anterior', exact: true }),
    ).not.toBeVisible();
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    await expect(page.getByLabel('Contas no realizado', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Preparar meu mês', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }),
    ).toBeFocused();
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    await page.getByRole('button', { name: 'Copiar mês anterior', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Revisar cópia do mês anterior' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }),
    ).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
for (const example of [
  {
    now: '2024-03-15',
    previousFrom: '2024-02-01',
    previousTo: '2024-02-29',
    exclusive: '2024-03-01',
  },
  {
    now: '2026-01-15',
    previousFrom: '2025-12-01',
    previousTo: '2025-12-31',
    exclusive: '2026-01-01',
  },
])
  test(`visible period presets include the final day and retain other filters from ${example.now}`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.clock.install({ time: new Date(`${example.now}T12:00:00Z`) });
    const queries: URLSearchParams[] = [];
    await page.route('**/v1/transactions?*', (route) => {
      queries.push(new URL(route.request().url()).searchParams);
      return route.fulfill({ json: { items: [transaction], nextCursor: null } });
    });
    await page.goto('/transactions?type=expense');
    await chooseSelect(await movementFilterControl(page, 'Período dos movimentos'), 'previous');
    await expectControlValue(await movementFilterControl(page, 'De'), example.previousFrom);
    await expectControlValue(await movementFilterControl(page, 'Até'), example.previousTo);
    await expect
      .poll(() =>
        queries.some(
          (q) =>
            q.get('from') === example.previousFrom &&
            q.get('to') === example.exclusive &&
            q.get('type') === 'expense',
        ),
      )
      .toBe(true);
    await chooseSelect(await movementFilterControl(page, 'Período dos movimentos'), 'all');
    await expectControlValue(await movementFilterControl(page, 'De'), '');
    await expectControlValue(await movementFilterControl(page, 'Até'), '');
    expect(new URL(page.url()).searchParams.get('type')).toBe('expense');
  });
test('invalid date ranges are explained beside the visible controls without issuing an invalid query', async ({
  page,
}) => {
  await signedIn(page);
  const queries: URLSearchParams[] = [];
  await page.route('**/v1/transactions?*', (route) => {
    queries.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { items: [transaction], nextCursor: null } });
  });
  await page.goto('/transactions?type=income&from=2026-10-01&to=2026-10-31');
  await expect(page.getByRole('table')).toBeVisible();
  await fillControl(await movementFilterControl(page, 'De'), '2026-11-01');
  await expect(
    page.getByRole('dialog', { name: 'Filtros avançados', exact: true }).getByRole('alert'),
  ).toContainText('A data inicial deve ser anterior ou igual');
  await expect(await movementFilterControl(page, 'De')).toHaveAttribute('aria-invalid', 'true');
  expect(queries.some((q) => q.get('from') === '2026-11-01' && q.get('to') === '2026-11-01')).toBe(
    false,
  );
  await fillControl(await movementFilterControl(page, 'De'), '2026-10-30');
  await page.getByRole('button', { name: 'Ver movimentos', exact: true }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
for (const width of [390, 1440])
  test(`movement columns and detail navigation remain readable at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    let releaseDetails!: () => void;
    const detailsResponse = new Promise<void>((resolve) => {
      releaseDetails = resolve;
    });
    await page.route(`**/v1/transactions/${transaction.id}`, async (route) => {
      await detailsResponse;
      await route.fulfill({ json: transaction });
    });
    await page.goto('/transactions?from=2026-10-01&to=2026-10-31');
    const table = page.getByRole('table', { name: /Movimentos registrados/ });
    await expect(page.locator('.movements-workbench')).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    await expect(table).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(table.getByRole('columnheader')).toHaveCount(3);
    await expect(table.getByRole('row')).toHaveCount(3);
    await expect(await movementFilterControl(page, 'De')).toBeVisible();
    await expect(await movementFilterControl(page, 'Até')).toBeVisible();
    await page.getByRole('button', { name: 'Ver movimentos', exact: true }).click();
    await table.getByRole('button', { name: /Situação:/ }).click();
    await expect(page.getByRole('tooltip')).toContainText('Pendente de conciliação');
    await page.getByRole('tooltip').click();
    expect(new URL(page.url()).searchParams.has('transaction')).toBe(false);
    await table.getByRole('button', { name: /Compra de supermercado/ }).click();
    await expect(page.getByRole('dialog', { name: 'Detalhes do movimento' })).toBeVisible();
    await expectControlValue(
      page.getByLabel('Descrição', { exact: true }),
      transaction.description,
    );
    releaseDetails();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
test('reduced motion keeps drawers, menus and tab indicators static', async ({ page }) => {
  await signedIn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Adicionar conta', exact: true });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((node) => getComputedStyle(node).animationName)).toBe('none');
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await page.goto('/wealth');
  const indicator = page.locator('.view-switcher-indicator').first();
  expect(await indicator.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe('0s');
});

test('filter changes preserve the visible ledger while preventing reuse of the old pagination cursor', async ({
  page,
}) => {
  await signedIn(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queries: URLSearchParams[] = [];
  const income = {
    ...transaction,
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    description: 'Receita do mês',
    amount: 10000,
    transactionType: 'income',
  };
  await page.route('**/v1/transactions?*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    if (params.get('type') === 'income') {
      await pending;
      return route.fulfill({ json: { items: [income], nextCursor: null } });
    }
    return route.fulfill({ json: { items: [transaction], nextCursor: 'old-filter-cursor' } });
  });
  await page.goto('/transactions');
  await expect(page.locator('.movement-table')).toContainText(transaction.description);
  await page
    .getByRole('group', { name: 'Tipos de movimentos' })
    .getByRole('button', { name: 'Receitas', exact: true })
    .click();
  await expect(page.locator('.ledger-table-area')).toHaveAttribute('inert', '');
  await expect(page.locator('.movement-table')).toContainText(transaction.description);
  const more = page.getByRole('button', { name: 'Carregar mais movimentos', exact: true });
  await expect.poll(async () => !(await more.count()) || (await more.isDisabled())).toBe(true);
  release();
  await expect(page.locator('.movement-table')).toContainText(income.description);
  await expect(page.locator('.ledger-table-area')).not.toHaveAttribute('inert', '');
  expect(queries.some((q) => q.get('type') === 'income' && q.has('cursor'))).toBe(false);
});

for (const width of [390, 1440]) {
  test(`styled month picker supports Portuguese labels and uncluttered planning spacing at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/planning?month=2026-11');
    const month = page.getByRole('combobox', { name: 'Mês do planejamento', exact: true });
    await expect(month).toContainText('Nov 2026');
    await month.click();
    const popup = page.getByRole('dialog', {
      name: 'Selecionar mês: Mês do planejamento',
      exact: true,
    });
    await expect(
      popup.getByRole('button', { name: 'Novembro de 2026', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(popup.getByRole('button', { name: 'Limpar', exact: true })).toHaveCount(0);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await expectControlValue(month, '2026-10');
    await expect(month).toBeFocused();
    const box = await page.locator('.planning-metrics').boundingBox();
    const section = await page.locator('.budget-section').first().boundingBox();
    expect(box).not.toBeNull();
    expect(section).not.toBeNull();
    expect(section!.y - (box!.y + box!.height)).toBeGreaterThanOrEqual(12);
    await expect(page.locator('.budget-section').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

test('planning keeps editing in contextual actions and always includes every account', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/planning?month=2026-11');
  await expect(page.getByLabel('Contas no realizado', { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Preparar meu mês', exact: true }),
  ).not.toBeVisible();
  const menu = page.getByRole('button', { name: 'Mais ações do planejamento', exact: true });
  await menu.click();
  await page.getByRole('button', { name: 'Preparar meu mês', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Preparar planejamento', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(menu).toBeFocused();
});

test('date calendar keeps localized display and ISO filters, with independent nested month selection', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/transactions?from=2026-10-01&to=2026-10-31');
  const from = await movementFilterControl(page, 'De');
  await expect(from).toHaveValue('01/10/2026');
  await page.getByRole('button', { name: 'Abrir calendário: De', exact: true }).click();
  const calendar = page.getByRole('dialog', { name: 'Selecionar data: De', exact: true });
  await expect(calendar).toBeVisible();
  await calendar.getByRole('combobox', { name: 'Mês do calendário', exact: true }).click();
  const months = page.getByRole('dialog', {
    name: 'Selecionar mês: Mês do calendário',
    exact: true,
  });
  await months.getByRole('button', { name: 'Setembro de 2026', exact: true }).click();
  await expect(months).toBeHidden();
  await expect(calendar).toBeVisible();
  await calendar.locator('[data-date="2026-09-15"]').click();
  await expect(calendar).toBeHidden();
  await expect(from).toHaveValue('15/09/2026');
  await expectControlValue(from, '2026-09-15');
  await expect(page).toHaveURL(/from=2026-09-15/);
  await expect(from).toBeFocused();
});

test('invalid typed dates prevent a financial form from saving the previous date', async ({
  page,
}) => {
  await signedIn(page);
  let writes = 0;
  await page.route('**/v1/transactions', async (route) => {
    if (route.request().method() === 'POST') writes++;
    return route.fulfill({ json: transaction });
  });
  await page.goto('/transactions?new=1');
  const form = page.getByRole('dialog');
  await form.getByLabel('Descrição', { exact: true }).fill('Teste de data');
  await form.getByLabel('Valor (R$)', { exact: true }).fill('10,00');
  const date = form.getByLabel('Data', { exact: true });
  await date.fill('31/02/2026');
  await date.press('Tab');
  await expect(date).toHaveAttribute('aria-invalid', 'true');
  await form.getByRole('button', { name: 'Registrar movimento', exact: true }).click();
  expect(writes).toBe(0);
  await expect(form).toBeVisible();
  await expect(date).toBeFocused();
});

test('mobile intro reveals the brand once per tab', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedIn(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const intro = page.locator('.app-loading-intro');
  await expect(intro).toContainText('PlannedWallet');
  await expect(intro.locator('.logo-symbol')).toBeVisible();
  await expect(intro).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.app-shell')).not.toHaveClass(/app-entry/);
  await expect(intro).toHaveCount(0);
});

test('app entry fades once per tab and keeps reduced motion static', async ({ page }) => {
  await signedIn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('.app-shell')).toHaveCSS('animation-name', 'none');
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('plannedwallet:entered')))
    .toBe('yes');
  await page.reload();
  await expect(page.locator('.app-shell')).not.toHaveClass(/app-entry/);
  const announcer = page.locator('.sr-only').first();
  await expect(announcer).toHaveCSS('position', 'absolute');
  await expect(announcer).toHaveCSS('width', '1px');
});

for (const width of [390, 1440]) {
  test(`day ledger groups loaded movements while preserving identity, account and detail actions at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    const incoming = {
      ...transaction,
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      amount: 20000,
      transactionType: 'income',
      description: 'Crédito identificado',
    };
    const prior = {
      ...transaction,
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      transactionDate: '2026-09-30',
      description: 'Compra do dia anterior',
    };
    await page.route('**/v1/transactions?*', (route) =>
      route.fulfill({ json: { items: [transaction, incoming, prior], nextCursor: null } }),
    );
    await page.route(`**/v1/transactions/${transaction.id}`, (route) =>
      route.fulfill({ json: transaction }),
    );
    await page.goto('/transactions');
    const ledger = page.getByRole('table', { name: /Movimentos registrados/ });
    const october = ledger
      .locator('tbody')
      .filter({ has: page.locator('time[datetime="2026-10-01"]') });
    await expect(october.locator('.movement-entry')).toHaveCount(2);
    await expect(october.locator('time')).toHaveCount(1);
    await expect(october).toContainText('Crédito identificado');
    await expect(october.locator('.movement-account-label')).toHaveText([
      account.name,
      account.name,
    ]);
    await expect(ledger.locator('tbody')).toHaveCount(2);
    await expect(ledger.locator('.movement-day-count')).toHaveText([
      '2 movimentos carregados neste dia',
      '1 movimento carregado neste dia',
    ]);
    const first = ledger.getByRole('button', { name: /Abrir despesa: Compra de supermercado/ });
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Detalhes do movimento' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
  test(`account actions are contextual and return focus after editing at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.route('**/v1/accounts', (route) =>
      route.fulfill({
        json: [
          account,
          {
            ...account,
            id: 'demo-alelo',
            name: 'Alelo',
            institution: 'alelo',
            type: 'benefit_food',
          },
        ],
      }),
    );
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/accounts');
    const cards = page.locator('.accounts-grid > .account-record');
    await expect(cards).toHaveCount(2);
    const first = (await cards.nth(0).boundingBox())!;
    const second = (await cards.nth(1).boundingBox())!;
    if (width >= 1220) {
      expect(Math.abs(second.y - first.y)).toBeLessThan(2);
      expect(second.x - first.x - first.width).toBeGreaterThanOrEqual(12);
    } else {
      expect(second.y - first.y - first.height).toBeGreaterThanOrEqual(12);
    }
    const search = (await page.getByRole('searchbox', { name: 'Buscar contas' }).boundingBox())!;
    const filter = (await page.getByRole('combobox', { name: 'Tipo de conta' }).boundingBox())!;
    const create = (await page.getByRole('button', { name: 'Adicionar conta' }).boundingBox())!;
    expect(Math.abs(search.y - create.y)).toBeLessThan(12);
    if (width >= 1024) {
      expect(filter.x).toBeGreaterThan(search.x + search.width);
      expect(create.x).toBeGreaterThan(filter.x + filter.width);
    } else {
      expect(filter.y).toBeGreaterThan(search.y + search.height);
    }
    const trigger = page.getByRole('button', {
      name: `Ações da conta ${account.name}`,
      exact: true,
    });
    await expect(
      page.getByRole('button', { name: 'Corrigir saldo', exact: true }),
    ).not.toBeVisible();
    await trigger.click();
    await page.getByRole('button', { name: 'Editar conta', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Editar conta', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

for (const width of [320, 390, 768]) {
  test(`mobile layout audit fits all destinations at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await signedIn(page);
    await financeFixtures(page);
    await page.route('**/v1/counterparties', (route) => route.fulfill({ json: [automationAgent] }));
    await page.route('**/v1/categories', (route) => route.fulfill({ json: [automationCategory] }));
    await page.route('**/v1/commitments?*', (route) =>
      route.fulfill({ json: commitmentsFixture('2026-11', true) }),
    );
    const routes = [
      '/',
      '/transactions',
      '/accounts',
      '/cards',
      '/planning',
      '/planning?view=commitments',
      '/wealth',
      '/categories',
      '/counterparties',
      '/imports',
      '/settings',
      '/settings?view=data',
      '/settings?view=account',
      '/wealth?view=items',
      '/wealth?view=history',
      '/workspaces',
    ];
    for (const path of routes) {
      await page.goto(path);
      await expect(page.locator('main').first()).toBeVisible({ timeout: 15000 });
      await expect(page.getByRole('status', { name: 'Carregando', exact: true })).toHaveCount(0);
      if (path === '/planning' && width <= 600) {
        const income = await page.locator('.metric-income').boundingBox();
        const expense = await page.locator('.metric-expense').boundingBox();
        const result = await page.locator('.metric-result').boundingBox();
        expect(result!.y).toBeLessThan(income!.y);
        expect(Math.abs(income!.y - expense!.y)).toBeLessThan(1);
        expect(result!.width).toBeGreaterThan(income!.width * 1.9);
      }
      if (path !== '/workspaces') {
        const bar = page.getByRole('navigation', { name: 'Navegação móvel', exact: true });
        const bounds = await bar.boundingBox();
        expect(bounds).not.toBeNull();
        expect(Math.abs(bounds!.y + bounds!.height - 828)).toBeLessThanOrEqual(1);
        expect(bounds!.x).toBeGreaterThanOrEqual(16);
        for (const item of await bar.locator('a, button').all()) {
          const itemBounds = await item.boundingBox();
          expect(itemBounds!.y).toBeGreaterThanOrEqual(bounds!.y);
          expect(itemBounds!.y + itemBounds!.height).toBeLessThanOrEqual(
            bounds!.y + bounds!.height,
          );
        }
      }
      const overflow = await page.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
        offenders: [...document.querySelectorAll('main *')]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return (
              r.width > 0 &&
              r.right > innerWidth + 1 &&
              getComputedStyle(el).position !== 'fixed' &&
              !el.closest('[hidden]')
            );
          })
          .slice(0, 8)
          .map((el) => el.className),
      }));
      expect(overflow.scroll, `${path}: ${JSON.stringify(overflow)}`).toBeLessThanOrEqual(width);
      if (width === 390 && ['/', '/planning', '/wealth', '/accounts'].includes(path))
        await page.screenshot({
          path: `/tmp/plannedwallet-mobile-${path === '/' ? 'overview' : path.slice(1)}.png`,
          fullPage: true,
        });
    }
    await page.goto('/accounts');
    await page.getByRole('button', { name: 'Adicionar conta', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
    await expect(dialog.getByRole('button', { name: 'Fechar', exact: true })).toBeInViewport();
  });
}

for (const saved of [false, true]) {
  test(`planning offers previous-month copy only for a saved source: ${saved}`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.route('**/v1/planning/2026-10', (route) =>
      route.fulfill({ json: monthlyPlan('2026-10', saved ? 1 : 0) }),
    );
    const previous = page.waitForResponse((response) =>
      response.url().endsWith('/v1/planning/2026-10'),
    );
    await page.goto('/planning?month=2026-11');
    await previous;
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    const copy = page.getByRole('button', { name: 'Copiar mês anterior', exact: true });
    if (saved) {
      await expect(copy).toBeVisible();
      await copy.click();
      await expect(
        page.getByRole('dialog', { name: 'Revisar cópia do mês anterior' }),
      ).toBeVisible();
    } else await expect(copy).toHaveCount(0);
  });
}

test('floating mobile navigation preserves its viewport inset when page containers move', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/transactions');
  const bar = page.getByRole('navigation', { name: 'Navegação móvel', exact: true });
  await expect(bar).toBeVisible();
  await page.locator('.app-shell').evaluate((element) => {
    element.style.transform = 'translateY(-24px)';
  });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const bounds = await bar.boundingBox();
  expect(Math.abs(bounds!.y + bounds!.height - 828)).toBeLessThanOrEqual(1);
  expect(bounds!.x).toBeGreaterThanOrEqual(16);
});

for (const width of [390, 1440]) {
  test(`movement header keeps date filters in one panel at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/transactions');
    await expect(page.getByLabel('Buscar movimentos', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Período dos movimentos', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Novo lançamento', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Filtros avançados', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Filtros avançados', exact: true });
    await chooseSelect(dialog.getByLabel('Período dos movimentos', { exact: true }), 'previous');
    await expect(dialog.getByLabel('De', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Ver movimentos', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByLabel('Filtros aplicados', { exact: true })).toContainText('Desde');
    await page.getByRole('button', { name: 'Novo lançamento', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Novo lançamento', exact: true })).toBeVisible();
  });
}

for (const width of [390, 1440]) {
  test(`quiet directory actions retain their tasks at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 844 });
    const destinations = [
      ['/accounts', 'Adicionar conta', 'Adicionar conta'],
      ['/categories', 'Novo grupo', 'Novo grupo'],
      ['/counterparties', 'Novo cadastro', 'Nova pessoa ou estabelecimento'],
      ['/cards', 'Novo cartão', 'Novo cartão'],
      ['/wealth', 'Novo investimento', 'Novo investimento'],
      ['/planning?view=commitments', 'Novo compromisso', 'Novo compromisso'],
    ];
    for (const [path, label, title] of destinations) {
      await page.goto(path);
      const action = page.getByRole('button', { name: label, exact: true });
      await expect(action).toBeVisible();
      await expect(action).toBeEnabled();
      await action.click();
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
      await expect(dialog).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  });
}

for (const width of [390, 1440]) {
  test(`carryover shows leftovers separately from benefit income and reserves at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 1000 });
    const budget = {
      from: '2026-12-01',
      to: '2027-01-01',
      coverage: 'complete',
      carried: 10000,
      available: 80000,
      income: 70000,
      expense: 0,
      transfers: 0,
      reserved: 0,
      unclassified: 0,
      adjustments: 0,
      accounts: [
        {
          accountId: account.id,
          name: 'Benefício',
          type: 'benefit_food',
          openingBankBalance: 80000,
          closingBankBalance: 80000,
          deferredOpening: 70000,
          deferredClosing: 0,
          carried: 10000,
          available: 80000,
          income: 70000,
          expense: 0,
          transfers: 0,
          reserved: 0,
          unclassified: 0,
          adjustments: 0,
          referenceDate: '2026-10-01',
          reason: null,
        },
      ],
    };
    await page.route('**/v1/planning/*', (route) =>
      route.fulfill({ json: { ...monthlyPlan('2026-12'), budget } }),
    );
    await page.goto('/planning?month=2026-12');
    await expect(page.getByRole('link', { name: 'Ver contas', exact: true })).toHaveAttribute(
      'href',
      '/accounts',
    );
    await expectNoHorizontalOverflow(page);
    await page.goto('/analytics?month=2026-12');
    await page.getByText('Resultado e disponibilidade do mês', { exact: true }).click();
    const panel = page.getByRole('region', { name: 'Disponível no período', exact: true });
    await panel.getByText('Detalhes', { exact: true }).click();
    await expect(
      panel
        .locator('.period-budget-flows > div')
        .filter({ has: page.getByText('Saldo trazido', { exact: true }) }),
    ).toContainText('R$ 100,00');
    await panel.getByText('Benefício', { exact: true }).click();
    await expect(panel.locator('.period-budget-account')).toContainText('R$ 700,00');
    await expect(panel.locator('.period-budget-account')).toContainText('R$ 800,00');
    await expect(panel.locator('.period-budget-account')).toContainText('R$ 100,00');
    await expectNoHorizontalOverflow(page);
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(panel).not.toContainText('R$');
  });
}

test('filtered CSV exports every page with original and reporting dates', async ({ page }) => {
  await signedIn(page);
  const cursors: (string | null)[] = [];
  await page.route('**/v1/transactions?*', (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('limit') !== '100')
      return route.fulfill({ json: { items: [transaction], nextCursor: null } });
    cursors.push(query.get('cursor'));
    expect(query.get('from')).toBe('2026-11-01');
    expect(query.get('to')).toBe('2026-12-01');
    return route.fulfill({
      json: query.has('cursor')
        ? {
            items: [{ ...transaction, id: 'second-export-row', description: 'Second export page' }],
            nextCursor: null,
          }
        : {
            items: [
              {
                ...transaction,
                reportingDate: '2026-11-01',
                transactionDate: '2026-10-31',
                description: 'Benefit advance',
              },
            ],
            nextCursor: 'next-export-page',
          },
    });
  });
  await page.goto('/transactions?from=2026-11-01&to=2026-11-30');
  await page.getByRole('button', { name: 'Filtros avançados', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar consulta CSV', exact: true }).click();
  await expect.poll(() => cursors).toEqual([null, 'next-export-page']);
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  const file = await download;
  expect(file.suggestedFilename()).toBe('plannedwallet-movimentacoes.csv');
  const path = await file.path();
  const { readFile } = await import('node:fs/promises');
  const csv = await readFile(path!, 'utf8');
  expect(csv).toContain('"2026-10-31";"2026-11-01"');
  expect(csv).toContain('Second export page');
});

for (const width of [320, 390, 768, 1440]) {
  test(`auth redesign keeps entry, signup and recovery usable at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/painel');
    const email = page.getByRole('textbox', { name: 'E-mail', exact: true });
    await expect(email).toHaveAttribute('autocomplete', 'email');
    await email.fill('preview@example.test');
    const password = page.locator('.entry-password input');
    await password.fill('example-password');
    await page.getByRole('button', { name: 'Mostrar senha', exact: true }).click();
    await expect(password).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Ocultar senha', exact: true }).click();
    await expect(password).toHaveAttribute('type', 'password');
    for (const theme of ['claro', 'escuro']) {
      await page.getByRole('button', { name: `Tema ${theme}`, exact: true }).click();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({
        path: info.outputPath(`auth-${width}-${theme}.png`),
        fullPage: true,
      });
    }
    await page.getByRole('button', { name: 'Começar agora', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Seu próximo passo começa aqui.', exact: true }),
    ).toBeVisible();
    await expect(password).toHaveAttribute('autocomplete', 'new-password');
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.getByRole('button', { name: 'Esqueci minha senha', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Vamos recuperar seu acesso.', exact: true }),
    ).toBeVisible();
    await expect(password).toHaveCount(0);
    await expect(email).toHaveValue('preview@example.test');
    await expectNoHorizontalOverflow(page);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.setViewportSize({ width, height: 480 });
    await password.focus();
    const submit = page.getByRole('button', { name: 'Entrar na minha conta', exact: true });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport();
    await expectNoHorizontalOverflow(page);
  });
}

for (const width of [390, 1440])
  test(`monthly invoices are included by default and open payment from planning at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    const { cards } = await financeFixtures(page);
    const card = cards.cards[0];
    const bill = card.bills[0];
    await page.route('**/v1/planning/**', (route) =>
      route.fulfill({
        json: {
          ...monthlyPlan('2026-11'),
          cardPlans: [],
          cardBills: [
            {
              cardId: card.id,
              accountId: card.accountId,
              name: card.name,
              billMonth: bill.month,
              dueDate: bill.dueDate,
              amount: bill.total,
              paid: bill.paid,
              remaining: bill.remaining,
              version: card.version,
              archived: false,
              included: true,
              planned: bill.total,
              automatic: true,
            },
          ],
        },
      }),
    );
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/planning?month=2026-11');
    const section = page.locator('.planning-future-commitments');
    await expect(section).toContainText('Cartão pessoal');
    await expect(section).toContainText('R$ 120,00');
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    await page.getByRole('button', { name: 'Editar planejamento', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('checkbox', { name: /Cartão pessoal/ })).toBeChecked();
    await page.getByRole('button', { name: 'Fechar', exact: true }).click();
    await section.getByRole('link', { name: 'Ver', exact: true }).click();
    await expect(
      page.getByRole('dialog').getByRole('group', { name: 'Modo de pagamento da fatura' }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

for (const width of [320, 390, 768, 1440])
  test(`public home leads to a centered login card at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Tudo conectado.');
    await expect(page.locator('.app-loading')).toHaveCount(0);
    await page.locator('.wallet-scene img').evaluate((image: HTMLImageElement) => image.decode());
    await expect(page.getByRole('textbox', { name: 'E-mail' })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: info.outputPath(`landing-${width}.png`), fullPage: true });
    await page.getByRole('slider', { name: /No cofrinho/ }).press('End');
    await expect(page.locator('#simular output')).toContainText('R$ 0,00');
    await page.getByRole('link', { name: 'Acessar painel', exact: true }).click();
    await expect(page).toHaveURL('/painel');
    await expect(page.getByRole('textbox', { name: 'E-mail', exact: true })).toBeVisible();
    const box = await page.locator('.entry-access').boundingBox();
    expect(box).not.toBeNull();
    expect(Math.abs(box!.x + box!.width / 2 - width / 2)).toBeLessThan(2);
    await expectNoHorizontalOverflow(page);
    await page.getByRole('link', { name: '← Voltar ao início', exact: true }).click();
    await expect(page).toHaveURL('/');
  });

for (const width of [390, 1440])
  test(`SaaS landing connects plans and FAQ to account creation at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page
      .getByRole('navigation', { name: 'Navegação da apresentação' })
      .getByRole('link', { name: 'Planos', exact: true })
      .click();
    await expect(page).toHaveURL('/#planos');
    const plans = page.locator('#planos');
    await expect(plans.getByRole('heading', { name: 'Acesso inicial', exact: true })).toBeVisible();
    await expect(plans).toContainText('Em breve');
    await plans.getByRole('link', { name: 'Tirar minhas dúvidas' }).click();
    const question = page
      .locator('#duvidas details')
      .filter({ hasText: 'Já posso contratar um plano pago?' });
    await question.locator('summary').click();
    await expect(question.locator('p')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await plans.getByRole('link', { name: 'Começar agora', exact: true }).click();
    await expect(page).toHaveURL('/painel?cadastro=1');
    await expect(
      page.getByRole('button', { name: 'Criar minha conta', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.entry-password input')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Entrar na minha conta', exact: true }),
    ).toBeVisible();
  });

for (const suffix of [
  '?error=access_denied&error_code=otp_expired&error_description=Email+link+expired',
  '#error=access_denied&error_code=otp_expired',
])
  test(`expired email callback offers a new recovery request from ${suffix[0]}`, async ({
    page,
  }) => {
    let redirect = '';
    await page.route('https://*.supabase.co/auth/v1/recover?*', (route) => {
      redirect = new URL(route.request().url()).searchParams.get('redirect_to') ?? '';
      return route.fulfill({ json: {} });
    });
    await page.goto('/' + suffix);
    await expect(page.getByRole('alert')).toContainText('Este link expirou');
    await expect(
      page.getByRole('heading', { name: 'Vamos recuperar seu acesso.', exact: true }),
    ).toBeVisible();
    await page.getByRole('textbox', { name: 'E-mail', exact: true }).fill('preview@example.test');
    await page.getByRole('button', { name: 'Enviar instruções', exact: true }).click();
    await expect.poll(() => redirect).toBe(new URL('/reset-password', page.url()).href);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

test('reset page without a verified session requests a fresh link instead of accepting a password', async ({
  page,
}) => {
  await page.goto('/reset-password');
  await expect(page.getByRole('alert')).toContainText(
    'Este endereço não contém uma sessão de recuperação válida',
  );
  await expect(page.getByRole('button', { name: 'Enviar instruções', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar nova senha', exact: true })).toHaveCount(0);
});

test('planning hides unused archived categories and preserves older planned amounts until explicitly cleared', async ({
  page,
}) => {
  await signedIn(page);
  await page.setViewportSize({ width: 390, height: 900 });
  const archivedZeroId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const archivedPlanId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  let plan = monthlyPlan('2026-11');
  plan.lines.push(
    {
      ...plan.lines[1],
      categoryId: archivedZeroId,
      name: 'Celular antigo',
      archived: true,
      planned: 0,
      actual: 0,
      transactionCount: 0,
    },
    {
      ...plan.lines[1],
      categoryId: archivedPlanId,
      name: 'Plano anterior',
      archived: true,
      planned: 12345,
      actual: 5000,
      transactionCount: 1,
    },
  );
  const saved: { lines: { categoryId: string; amount: number }[] }[] = [];
  await page.route('**/v1/planning/**', (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      saved.push(body);
      plan = {
        ...plan,
        version: plan.version + 1,
        lines: plan.lines.map((line) => ({
          ...line,
          planned:
            body.lines.find((item: { categoryId: string }) => item.categoryId === line.categoryId)
              ?.amount ?? null,
        })),
      };
    }
    return route.fulfill({ json: plan });
  });
  await page.goto('/planning?month=2026-11');
  for (const clear of [false, true]) {
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    await page.getByRole('button', { name: 'Editar planejamento', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Previsto · Celular antigo', { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel('Previsto · Plano anterior', { exact: true })).not.toBeVisible();
    if (clear) {
      await dialog
        .locator('summary')
        .filter({ hasText: 'Valores anteriores em categorias arquivadas' })
        .click();
      await dialog.getByLabel('Previsto · Plano anterior', { exact: true }).fill('');
    }
    await dialog.getByRole('button', { name: 'Salvar planejamento', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
  expect(saved[0].lines).toContainEqual({ categoryId: archivedPlanId, amount: 12345 });
  expect(saved[1].lines.some((line) => line.categoryId === archivedPlanId)).toBe(false);
  expect(saved[1].lines).toContainEqual({ categoryId: archivedZeroId, amount: 0 });
});

for (const width of [390, 1440])
  test(`planning group keeps expected actual and remaining totals visible when collapsed and expanded at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 900 });
    const plan = monthlyPlan('2026-11');
    const amounts = [999, 9990, 0, 7480, 5400];
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0';
    const lines = amounts.map((planned, index) => ({
      ...plan.lines[1],
      categoryId: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index + 1}`,
      groupId,
      groupName: 'Assinaturas',
      name: ['Google', 'GPT', 'Ifood', 'Prime Video', 'Youtube'][index],
      planned,
      actual: 0,
      transactionCount: 0,
    }));
    await page.route('**/v1/planning/**', (route) =>
      route.fulfill({
        json: {
          ...plan,
          lines: [plan.lines[0], ...lines],
          totals: {
            ...plan.totals,
            plannedExpense: 23869,
            actualExpense: 0,
            plannedResult: 276131,
            actualResult: 280000,
            expenseDifference: 23869,
            resultDifference: 3869,
            afterContribution: 266131,
          },
        },
      }),
    );
    await page.goto('/planning?month=2026-11');
    const group = page
      .locator('.budget-group')
      .filter({ has: page.getByText('Assinaturas', { exact: true }) });
    const header = group.locator(':scope > summary');
    const planned = header.locator('.budget-progress-footer > span');
    const actual = header.locator('.budget-group-actual');
    const remaining = header.locator('.budget-progress-footer > strong');
    for (const open of [false, true, false]) {
      await expect(group).toHaveJSProperty('open', open);
      await expect(planned).toBeVisible();
      await expect(actual).toBeVisible();
      await expect(remaining).toBeVisible();
      await expect(planned).toContainText('Previsto: R$ 238,69');
      await expect(actual).toContainText('Realizado');
      await expect(actual).toContainText('0,00');
      await expect(remaining).toContainText('Livre: R$ 238,69');
      await expectNoHorizontalOverflow(page);
      await header.click();
    }
  });

for (const width of [390, 1440])
  test(`transaction category can settle a card invoice without a preset funding account at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await financeFixtures(page);
    const writes: Record<string, unknown>[] = [];
    await page.route('**/v1/cards/*/bills/*/transaction-payments', (route) => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: 'payment' } });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/transactions?new=1');
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Valor (R$)', { exact: true }).fill('20,00');
    await dialog.getByLabel('Descrição', { exact: true }).fill('Pagamento parcial');
    await chooseSelect(dialog.getByLabel('Categoria', { exact: true }), 'card:' + financeCardId);
    await expect(dialog.getByLabel('Fatura de vencimento', { exact: true })).toBeVisible();
    await fillControl(dialog.getByLabel('Fatura de vencimento', { exact: true }), '2026-11');
    await expectNoHorizontalOverflow(page);
    await dialog.getByRole('button', { name: 'Registrar movimento', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      accountId: account.id,
      amount: 2000,
      description: 'Pagamento parcial',
    });
  });

for (const width of [390, 1440]) {
  test(`bank account groups pockets and linked cards at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signedIn(page);
    const pocket = {
      ...account,
      id: '77777777-7777-4777-8777-777777777777',
      parentAccountId: account.id,
      name: 'Emergências',
      type: 'reserve',
      balance: 0,
    };
    let created = false;
    await page.route('**/v1/accounts', (route) =>
      route.fulfill({ json: created ? [account, pocket] : [account] }),
    );
    await page.route('**/v1/accounts/*/pockets', (route) => {
      expect(route.request().postDataJSON()).toEqual({ name: pocket.name });
      created = true;
      return route.fulfill({ json: pocket });
    });
    await page.route('**/v1/accounts/*/pocket-balance', (route) => {
      const { amount, date } = route.request().postDataJSON();
      expect(amount).toBe(25000);
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      pocket.balance = amount;
      return route.fulfill({ json: pocket });
    });
    const cards = cardsFixture();
    await page.route('**/v1/cards', (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: cards });
      const input = route.request().postDataJSON();
      expect(input).toMatchObject({ name: 'Cartão do hub', paymentAccountId: account.id });
      const card = {
        ...cards.cards[0],
        ...input,
        id: '55555555-5555-4555-8555-555555555559',
        bills: [],
      };
      cards.cards.push(card);
      return route.fulfill({ json: card });
    });
    await page.goto('/accounts');
    await page.getByRole('link', { name: account.name, exact: true }).click();
    await expect(page.getByRole('heading', { name: account.name })).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Buscar movimentos' })).toBeVisible();
    await page.getByRole('button', { name: 'Cofrinhos', exact: true }).click();
    await page.getByRole('button', { name: 'Novo cofrinho', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Nome do cofrinho').fill(pocket.name);
    await dialog.getByRole('button', { name: 'Criar cofrinho' }).click();
    await page.getByRole('button', { name: 'Ajustar saldo' }).click();
    await dialog.getByLabel('Saldo no banco (R$)').fill('250,00');
    await dialog.getByRole('button', { name: 'Salvar saldo' }).click();
    await expect(page.locator('.account-pocket-row').getByText('R$ 250,00')).toBeVisible();
    await page.getByRole('button', { name: 'Cartões vinculados' }).click();
    const summary = page.getByRole('article').filter({ hasText: 'Cartão pessoal' });
    await expect(summary.getByText('Fatura do mês')).toBeVisible();
    await expect(summary.getByText('Limite disponível')).toBeVisible();
    await expect(summary.getByText('A pagar', { exact: true })).toBeVisible();
    await expect(
      summary.getByRole('link', { name: 'Abrir Cartão pessoal em Cartões' }),
    ).toHaveAttribute('href', `/cards?card=${financeCardId}&month=2026-11`);
    await page.getByRole('button', { name: 'Novo cartão' }).click();
    await expect(dialog.getByText(`Conta pagadora · ${account.name}`)).toBeVisible();
    await dialog.getByLabel('Nome do cartão').fill('Cartão do hub');
    await dialog.getByRole('button', { name: 'Adicionar cartão' }).click();
    await expect(page.getByRole('heading', { name: 'Cartão do hub' })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/accounts/${account.id}\\?view=cards$`));
    await expectNoHorizontalOverflow(page);
  });
  test(`existing transfer can be linked to a pocket at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signedIn(page);
    const movement = { ...transaction, transactionType: 'transfer', transactionDate: '2026-10-01' };
    const pocket = {
      ...account,
      id: '77777777-7777-4777-8777-777777777777',
      parentAccountId: account.id,
      name: 'Emergências',
      type: 'reserve',
      balanceBasis: {
        kind: 'manual',
        referenceDate: movement.transactionDate,
        referenceBalance: 20000,
      },
    };
    await page.route('**/v1/accounts', (route) => route.fulfill({ json: [account, pocket] }));
    await page.route(`**/v1/transactions/${movement.id}`, (route) =>
      route.fulfill({ json: movement }),
    );
    let linked = false;
    await page.route(`**/v1/transactions/${movement.id}/pocket-link`, (route) => {
      expect(route.request().headers()['if-match']).toBe(String(movement.version));
      expect(route.request().postDataJSON()).toEqual({
        pocketId: pocket.id,
        pocketVersion: pocket.version,
        coveredOnReferenceDate: true,
      });
      linked = true;
      return route.fulfill({ json: { ...movement, transferGroupId: 'pocket-transfer' } });
    });
    await page.goto(`/transactions?transaction=${movement.id}`);
    const dialog = page.getByRole('dialog', { name: 'Detalhes do movimento' });
    await dialog.getByRole('button', { name: 'Vincular a cofrinho' }).click();
    await chooseSelect(dialog.getByRole('combobox', { name: 'Cofrinho', exact: true }), pocket.id);
    const confirm = dialog.getByRole('button', { name: 'Confirmar vínculo' });
    await expect(confirm).toBeDisabled();
    await chooseSelect(
      dialog.getByRole('combobox', { name: 'O saldo de referência já inclui este movimento?' }),
      'included',
    );
    await expect(dialog.getByText(/o saldo atual permanece igual/)).toBeVisible();
    await confirm.click();
    await expect(dialog).toBeHidden();
    expect(linked).toBe(true);
  });
  test(`assisted review previews choices before applying a batch at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await signedIn(page);
    const choice = {
      signature: 'a'.repeat(64),
      transactionId: transaction.id,
      description: 'Supermercado',
      amount: -2500,
      date: '2026-11-01',
      accountName: account.name,
      explanation: 'Categoria padrão configurada nesta conta; aplicação opcional ao histórico.',
      counterpartyName: 'Pessoa sugerida',
      categoryName: 'Alimentação',
      categoryId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      cardName: null,
      billMonth: null,
    };
    const replacement = {
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      type: 'expense',
      name: 'Mercado',
      groupId: null,
      groupName: null,
    };
    const income = {
      ...choice,
      signature: 'b'.repeat(64),
      transactionId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      description: 'Rendimentos',
      amount: 50,
      categoryName: 'Renda extra',
    };
    await page.route('**/v1/categories', (route) => route.fulfill({ json: [replacement] }));
    const agent = {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      name: 'Mercado do Bairro',
      enabled: true,
    };
    await page.route('**/v1/counterparties', (route) => route.fulfill({ json: [agent] }));
    let confirmed = false;
    await page.route('**/v1/recognition', (r) =>
      r.fulfill({ json: { items: confirmed ? [] : [choice, income], scanned: 2 } }),
    );
    await page.route('**/v1/recognition/changes', (r) => r.fulfill({ json: [] }));
    await page.route('**/v1/recognition/preview', (r) => {
      expect(r.request().postDataJSON()).toEqual({
        signatures: [choice.signature],
        counterpartyOverrides: [{ signature: choice.signature, counterpartyId: agent.id }],
        categoryOverrides: [{ signature: choice.signature, categoryId: replacement.id }],
      });
      return r.fulfill({
        json: {
          id: 'preview-cycle',
          items: [{ ...choice, categoryName: replacement.name, counterpartyName: agent.name }],
        },
      });
    });
    await page.route('**/v1/recognition/preview-cycle/confirm', (r) => {
      confirmed = true;
      return r.fulfill({ json: { status: 'confirmed', updated: 1 } });
    });
    await page.goto('/recognition');
    await expect(page.getByText('-R$ 25,00', { exact: true })).toHaveClass(/negative-text/);
    await expect(page.getByText('+R$ 0,50', { exact: true })).toHaveClass(/positive-text/);
    await chooseSelect(page.getByLabel('Alterar pessoa ou empresa de Supermercado'), agent.id);
    await chooseSelect(page.getByLabel('Alterar categoria de Supermercado'), replacement.id);
    await page.getByRole('button', { name: 'Revisar (1)', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Conferir alterações' });
    await expect(dialog.getByText('Mercado do Bairro · Mercado', { exact: true })).toBeVisible();
    await expect(dialog.getByText('-R$ 25,00', { exact: true })).toHaveClass(/negative-text/);
    await dialog.getByRole('button', { name: 'Confirmar lote' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Nenhuma sugestão pendente')).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
}

test('protected invoice upload keeps the password transient through detection and preview', async ({
  page,
}) => {
  await signedIn(page);
  const cardId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const password = 'synthetic-pdf-password';
  let detected = false;
  let uploaded = false;
  await page.route('**/v1/imports/detect', async (route) => {
    if (!route.request().postData()?.includes(password))
      return route.fulfill({ status: 422, json: { title: 'PDF protegido. Informe a senha.' } });
    detected = true;
    await route.fulfill({
      json: {
        kind: 'card_invoice',
        institution: 'inter',
        summaryOnly: false,
        itemCount: 1,
        billMonth: '2026-11',
        sourceFormat: 'pdf',
      },
    });
  });
  await page.route('**/v1/cards/invoice-destinations?*', (route) => route.fulfill({ json: [] }));
  await page.route('**/v1/cards', async (route) => {
    await route.fulfill({
      json:
        route.request().method() === 'POST' ? { id: cardId } : { today: '2026-11-01', cards: [] },
    });
  });
  await page.route(`**/v1/cards/${cardId}/invoices/import`, async (route) => {
    expect(route.request().postData()).toContain(password);
    uploaded = true;
    await route.fulfill({
      json: {
        id: cardId,
        cardId,
        billMonth: '2026-11',
        version: 1,
        status: 'review',
        reconciliation: [],
        parsed: {
          total: 5000,
          warnings: [],
          lines: [
            {
              date: '2026-10-01',
              description: 'Loja Exemplo',
              amount: 5000,
              installmentNumber: null,
              installmentCount: null,
            },
          ],
        },
      },
    });
  });
  await page.goto('/imports');
  const passwordField = page.getByLabel('Senha do PDF (se houver)');
  await expect(passwordField).toHaveCount(0);
  await page.locator('input[type=file]').setInputFiles({
    name: 'fatura.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-synthetic'),
  });
  await passwordField.fill(password);
  await page.getByRole('button', { name: 'Tentar ler novamente' }).click();
  await expect(page.getByText('Fatura de cartão Inter · 1 compras reconhecidas')).toBeVisible();
  await page.getByRole('button', { name: 'Ler e conciliar fatura' }).click();
  await expect(page.getByRole('region', { name: 'Prévia da fatura importada' })).toBeVisible();
  await expect(passwordField).toHaveCount(0);
  expect(detected && uploaded).toBe(true);
  expect(
    await page.evaluate(
      (value) => Object.values(localStorage).some((entry) => entry.includes(value)),
      password,
    ),
  ).toBe(false);
  await expectNoHorizontalOverflow(page);
});

test('Banco do Brasil detection proposes its own account rather than a Mercado Pago destination', async ({
  page,
}) => {
  await signedIn(page);
  await page.route('**/v1/imports/detect', (route) =>
    route.fulfill({
      json: {
        kind: 'account_statement',
        institution: 'banco_do_brasil',
        reportType: 'account_statement',
        itemCount: 3,
        sourceFormat: 'csv',
      },
    }),
  );
  await page.goto('/imports');
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from('synthetic') });
  await expect(page.getByText('Banco do Brasil · 3 movimentos identificados')).toBeVisible();
  await expect(page.getByLabel('Nome da nova conta')).toHaveValue('Banco do Brasil');
  await expectNoHorizontalOverflow(page);
});

for (const width of [360, 654, 1440])
  test(`primary navigation opens unified imports without duplicate upload panels at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await signedIn(page);
    await financeFixtures(page);
    await page.goto(`/cards?card=${financeCardId}&month=2026-11`);
    await expect(
      page.locator('.card-bill-toolbar').getByRole('link', { name: /Importar/ }),
    ).toHaveCount(0);
    await page
      .getByRole('link', { name: width < 851 ? 'Importar' : 'Importações', exact: true })
      .click();
    await expect(page).toHaveURL(/\/imports$/);
    await expect(
      page.getByRole('heading', { name: 'Importar extratos e faturas', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Revisão individual de importação' }),
    ).toBeHidden();
    await expect(page.getByRole('button', { name: 'Selecionar arquivos' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const panel = page.getByRole('region', { name: 'Importação automática em lote' });
    const layout = await panel.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return Array.from(element.querySelectorAll('h2, p, button')).every((child) => {
        const box = child.getBoundingClientRect();
        return box.left >= bounds.left + 16 && box.right <= bounds.right - 16;
      });
    });
    expect(layout).toBe(true);
    await page.getByRole('button', { name: 'Histórico', exact: true }).click();
    await expect(panel).toBeHidden();
    await page.getByRole('button', { name: 'Enviar arquivos', exact: true }).click();
    await expect(panel).toBeVisible();
    await page.screenshot({ path: `.verification/imports-${width}.png`, fullPage: true });
  });

for (const width of [390, 1440])
  test(`automatic batch separates mixed banks and months while isolating duplicates and invalid files at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await signedIn(page);
    const c6 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      inter = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      bb = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    await page.route('**/v1/imports/jobs', (route) => {
      const body = route.request().postData() ?? '';
      if (body.includes('invalid.pdf'))
        return route.fulfill({ status: 422, json: { title: 'PDF inválido' } });
      const id = body.includes('account.csv') ? bb : body.includes('inter-oct.pdf') ? inter : c6;
      return route.fulfill({ status: 201, json: { id } });
    });
    for (const [id, reviewUrl] of [
      [bb, `/imports/${bb}`],
      [c6, `/cards?card=${c6}&month=2026-11`],
      [inter, `/cards?card=${inter}&month=2026-10`],
    ]) {
      await page.route(`**/v1/imports/jobs/${id}`, (route) =>
        route.fulfill({ json: { status: 'completed', reviewUrl } }),
      );
    }
    await page.goto('/imports');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Selecionar arquivos' }).click();
    await (
      await chooser
    ).setFiles([
      { name: 'Fatura_2026-11-05.csv', mimeType: 'text/csv', buffer: Buffer.from('c6 synthetic') },
      {
        name: 'inter-oct.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-inter synthetic'),
      },
      { name: 'account.csv', mimeType: 'text/csv', buffer: Buffer.from('bb synthetic') },
      { name: 'copy.csv', mimeType: 'text/csv', buffer: Buffer.from('c6 synthetic') },
      {
        name: 'invalid.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-invalid synthetic'),
      },
    ]);
    const region = page.getByRole('region', { name: 'Importação automática em lote' });
    await expect(region.getByText('Arquivo repetido no lote.')).toBeVisible();
    await expect(region.getByText('PDF inválido')).toBeVisible();
    await expect(region.getByText('Concluído', { exact: true })).toHaveCount(3);
    await expectNoHorizontalOverflow(page);
  });

test('individual review opens visibly and resumes a protected PDF after requesting the CPF', async ({
  page,
}) => {
  await signedIn(page);
  const cpf = '12345678900',
    card = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let detections = 0,
    uploaded = false;
  await page.route('**/v1/imports/jobs', (route) => {
    detections++;
    return route.fulfill({
      status: 422,
      json: {
        title:
          'PDF protegido. Informe o CPF do titular ou a senha específica para abrir o arquivo.',
      },
    });
  });
  await page.route('**/v1/imports/detect', (route) => {
    detections++;
    if (!route.request().postData()?.includes(cpf))
      return route.fulfill({
        status: 422,
        json: {
          title:
            'PDF protegido. Informe o CPF do titular ou a senha específica para abrir o arquivo.',
        },
      });
    return route.fulfill({
      json: {
        kind: 'card_invoice',
        institution: 'inter',
        billMonth: '2026-11',
        automaticMonth: '2026-11',
        dueDate: '2026-11-10',
        summaryOnly: false,
        itemCount: 1,
        sourceFormat: 'pdf',
      },
    });
  });
  await page.route('**/v1/cards', (route) =>
    route.fulfill({
      json: route.request().method() === 'POST' ? { id: card } : { today: '2026-11-01', cards: [] },
    }),
  );
  await page.route(`**/v1/cards/${card}/invoices/import`, (route) => {
    expect(route.request().postData()).toContain(cpf);
    uploaded = true;
    return route.fulfill({
      json: {
        id: card,
        cardId: card,
        billMonth: '2026-11',
        version: 1,
        status: 'review',
        parsed: {
          total: 5000,
          warnings: [],
          lines: [
            {
              date: '2026-10-01',
              description: 'Compra exemplo',
              amount: 5000,
              installmentNumber: null,
              installmentCount: null,
            },
          ],
        },
        reconciliation: [],
      },
    });
  });
  await page.goto('/imports');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Selecionar arquivos' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'protected.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-synthetic'),
  });
  const batch = page.getByRole('region', { name: 'Importação automática em lote' });
  await batch.getByRole('button', { name: 'Revisar individualmente' }).click();
  const review = page.getByRole('region', { name: 'Revisão individual de importação' });
  await expect(review).toBeFocused();
  await expect(review).toBeInViewport();
  await expect(review.getByText('Arquivo em revisão: protected.pdf')).toBeVisible();
  expect(detections).toBe(1);
  const cpfInput = review.getByLabel('CPF do titular do PDF (opcional)');
  await cpfInput.fill(cpf);
  await review.getByRole('button', { name: 'Tentar ler novamente' }).click();
  await expect(review.getByRole('button', { name: 'Ler e conciliar fatura' })).toBeVisible();
  await expect(review.getByLabel('Vence dia', { exact: true })).toHaveValue('10');
  await review.getByRole('button', { name: 'Ler e conciliar fatura' }).click();
  await expect(review.getByRole('region', { name: 'Prévia da fatura importada' })).toBeVisible();
  expect(uploaded).toBe(true);
  await expect(cpfInput).toHaveCount(0);
  expect(
    await page.evaluate(
      (value) => Object.values(localStorage).some((entry) => entry.includes(value)),
      cpf,
    ),
  ).toBe(false);
});

test('a recognized batch file opens individual routing without repeating its successful detection', async ({
  page,
}) => {
  await signedIn(page);
  let detections = 0;
  const job = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await page.route('**/v1/imports/jobs', (route) => {
    detections++;
    return route.fulfill({ json: { id: job } });
  });
  await page.route(`**/v1/imports/jobs/${job}`, (route) => {
    return route.fulfill({
      json: {
        status: 'review',
        detected: {
          kind: 'card_invoice',
          institution: null,
          billMonth: '2026-10',
          automaticMonth: null,
          itemCount: 1,
          sourceFormat: 'csv',
          summaryOnly: false,
        },
      },
    });
  });
  await page.goto('/imports');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Selecionar arquivos' }).click();
  await (
    await chooser
  ).setFiles({ name: 'unknown-month.csv', mimeType: 'text/csv', buffer: Buffer.from('synthetic') });
  await page
    .getByRole('region', { name: 'Importação automática em lote' })
    .getByRole('button', { name: 'Revisar individualmente' })
    .click();
  const review = page.getByRole('region', { name: 'Revisão individual de importação' });
  await expect(review).toBeFocused();
  await expect(review).toBeInViewport();
  await expectControlValue(review.getByLabel('Mês da fatura', { exact: true }), '2026-10');
  expect(detections).toBe(1);
});

test('batch CPF unlock credentials survive analysis until upload and never enter persistent browser storage', async ({
  page,
}) => {
  await signedIn(page);
  const cpf = '12345678900',
    id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let uploaded = false;
  await page.route('**/v1/imports/jobs', (route) => {
    if (!route.request().postData()?.includes(cpf))
      return route.fulfill({
        status: 422,
        json: { title: 'PDF protegido. Informe o CPF do titular.' },
      });
    uploaded = true;
    return route.fulfill({ json: { id } });
  });
  await page.route(`**/v1/imports/jobs/${id}`, (route) =>
    route.fulfill({ json: { status: 'completed', reviewUrl: `/cards?card=${id}&month=2026-11` } }),
  );
  await page.goto('/imports');
  const batch = page.getByRole('region', { name: 'Importação automática em lote' });
  const cpfField = batch.getByLabel('CPF do titular para PDFs protegidos (opcional)');
  await expect(cpfField).toHaveCount(0);
  async function selectBatch() {
    const chooser = page.waitForEvent('filechooser');
    await batch.getByRole('button', { name: 'Selecionar arquivos' }).click();
    await (
      await chooser
    ).setFiles({
      name: 'protected.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-synthetic'),
    });
  }
  await selectBatch();
  await cpfField.fill(cpf);
  await selectBatch();
  await expect(batch.getByText('Concluído', { exact: true })).toBeVisible();
  expect(uploaded).toBe(true);
  await expect(cpfField).toHaveCount(0);
  expect(
    await page.evaluate(
      (value) => Object.values(localStorage).some((entry) => entry.includes(value)),
      cpf,
    ),
  ).toBe(false);
});

test('a protected queued import asks for its password and retries the same job', async ({
  page,
}) => {
  await signedIn(page);
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const fileName = 'fatura-protegida.pdf';
  const password = 'synthetic-pdf-password';
  const reason = 'PDF protegido. Informe a senha específica para abrir o arquivo.';
  let uploads = 0;
  let retried = false;
  await page.route('**/v1/imports/jobs', (route) => {
    if (route.request().method() === 'POST') {
      uploads++;
      return route.fulfill({ json: { id } });
    }
    return route.fulfill({
      json: [
        {
          id,
          fileName,
          status: retried ? 'completed' : 'failed',
          reason: retried ? null : reason,
          canRetry: true,
          createdAt: '2026-12-10T12:00:00Z',
        },
      ],
    });
  });
  await page.route(`**/v1/imports/jobs/${id}`, (route) =>
    route.fulfill({ json: { status: 'failed', reason } }),
  );
  await page.route(`**/v1/imports/jobs/${id}/retry`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ password });
    retried = true;
    return route.fulfill({ json: { id } });
  });
  await page.goto('/imports');
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Selecionar arquivos' }).click();
  await (
    await picker
  ).setFiles({
    name: fileName,
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-synthetic'),
  });
  const dialog = page.getByRole('dialog', { name: 'Desbloquear arquivo' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await page.getByRole('button', { name: 'Histórico', exact: true }).click();
  const job = page.getByRole('article').filter({ hasText: fileName });
  await expect(job.getByText('Aguardando senha', { exact: true })).toBeVisible();
  await job.getByRole('button', { name: 'Informar senha', exact: true }).click();
  await dialog.getByLabel('Senha do arquivo').fill(password);
  await dialog.getByRole('button', { name: 'Continuar importação' }).click();
  await expect(job.getByText('Concluído', { exact: true })).toBeVisible();
  expect(uploads).toBe(1);
});

test('a new batch does not silently reuse credentials from the individual form', async ({
  page,
}) => {
  await signedIn(page);
  const cpf = '12345678900';
  await page.route(/\/v1\/imports\/(detect|jobs)$/, (route) => {
    expect(route.request().postData()).not.toContain(cpf);
    return route.fulfill({
      status: 422,
      json: { title: 'PDF protegido. Informe o CPF do titular.' },
    });
  });
  await page.goto('/imports');
  await page.locator('input[type=file]').setInputFiles({
    name: 'individual.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-synthetic'),
  });
  await page.getByLabel('CPF do titular do PDF (opcional)', { exact: true }).fill(cpf);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Selecionar arquivos' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'new-owner.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-synthetic'),
  });
  await expect(
    page
      .getByRole('region', { name: 'Importação automática em lote' })
      .getByText('PDF protegido. Informe o CPF do titular.', { exact: true }),
  ).toBeVisible();
});

test('batch invoice replacement stays in unified imports and requires explicit consent', async ({
  page,
}) => {
  await signedIn(page);
  await financeFixtures(page);
  await page.setViewportSize({ width: 390, height: 1000 });
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const previous = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let confirmations = 0;
  const preview = {
    id,
    billMonth: '2026-10',
    replacesInvoiceId: previous,
    version: 1,
    status: 'review',
    parsed: {
      billMonth: '2026-10',
      total: 5000,
      warnings: [],
      lines: [
        {
          date: '2026-09-01',
          description: 'Compra exemplo',
          amount: 5000,
          installmentNumber: null,
          installmentCount: null,
        },
      ],
    },
    reconciliation: [{ lineIndex: 0, purchaseId: null, confidence: 'unmatched' }],
  };
  await page.route('**/v1/imports/detect', (route) =>
    route.fulfill({
      json: {
        kind: 'card_invoice',
        institution: 'inter',
        itemCount: 1,
        sourceFormat: 'csv',
        billMonth: '2026-10',
        automaticMonth: '2026-10',
        dueDate: '2026-10-20',
      },
    }),
  );
  await page.route('**/v1/cards/invoice-destinations?*', (route) =>
    route.fulfill({ json: [{ id: financeCardId, name: 'Inter' }] }),
  );
  await page.route(`**/v1/cards/${financeCardId}/invoices/import`, (route) => {
    expect(route.request().postData()).toContain('2026-10');
    return route.fulfill({ json: preview });
  });
  await page.route(`**/v1/cards/invoices/${id}/confirm`, (route) => {
    expect(route.request().headers()['x-replaces-invoice']).toBe(previous);
    confirmations++;
    return route.fulfill({
      json: { ...preview, status: 'confirmed', replacesInvoiceId: null, version: 2 },
    });
  });
  await page.route('**/v1/imports/jobs', (route) => route.fulfill({ json: { id } }));
  await page.route(`**/v1/imports/jobs/${id}`, (route) =>
    route.fulfill({
      json: {
        status: 'review',
        detected: {
          kind: 'card_invoice',
          institution: 'inter',
          itemCount: 1,
          sourceFormat: 'csv',
          billMonth: '2026-10',
          automaticMonth: '2026-10',
          dueDate: '2026-10-20',
        },
      },
    }),
  );
  await page.goto('/imports');
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Selecionar arquivos' }).click();
  await (
    await picker
  ).setFiles({
    name: 'inter-2026-10.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('synthetic replacement'),
  });
  const batch = page.getByRole('region', { name: 'Importação automática em lote' });
  await batch.getByRole('button', { name: 'Revisar individualmente' }).click();
  expect(confirmations).toBe(0);
  await expect(page).toHaveURL(/\/imports$/);
  const review = page.getByRole('region', { name: 'Revisão individual de importação' });
  await expect(review).toBeFocused();
  await review.getByRole('button', { name: 'Ler e conciliar fatura' }).click();
  const confirm = review.getByRole('button', {
    name: 'Confirmar e substituir compras deste mês em diante',
  });
  await expect(confirm).toBeDisabled();
  await review.getByRole('checkbox', { name: /Substituir a importação já confirmada/ }).check();
  await confirm.click();
  await expect(review.getByText('Fatura confirmada.', { exact: true })).toBeVisible();
  expect(confirmations).toBe(1);
  await expectNoHorizontalOverflow(page);
});

test('desktop wallet scrolls inside its column without covering the controls', async ({ page }) => {
  await signedIn(page);
  const { cards } = await financeFixtures(page);
  cards.cards.push(
    { ...cards.cards[0]!, id: '00000000-0000-4000-8000-000000000840', name: 'Mercado Pago' },
    { ...cards.cards[0]!, id: '00000000-0000-4000-8000-000000000841', name: 'C6' },
  );
  await page.setViewportSize({ width: 1440, height: 850 });
  await page.goto('/cards?month=2026-11');
  const wallet = page.getByRole('group', { name: 'Escolher cartão' });
  const toolbar = page.locator('.card-wallet-column .card-bill-toolbar');
  await expect(wallet.getByRole('button', { name: 'C6', exact: true })).toBeAttached();
  await expect(wallet).toHaveCSS('position', 'static');
  await expect(wallet).toHaveCSS('scroll-snap-type', /^y(?: proximity)?$/);
  expect(await wallet.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await wallet.getByRole('button', { name: 'C6', exact: true }).click();
  await expect(wallet.getByRole('button', { name: 'C6', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await toolbar.scrollIntoViewIfNeeded();
  expect((await wallet.boundingBox())!.y + (await wallet.boundingBox())!.height).toBeLessThan(
    (await toolbar.boundingBox())!.y,
  );
});

for (const width of [390, 1440])
  test(`import history distinguishes a failure from a review at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 900 });
    const createdAt = '2026-12-10T13:00:00Z';
    await page.route('**/v1/imports', (route) => route.fulfill({ json: [] }));
    await page.route('**/v1/imports/failures', (route) => route.fulfill({ json: [] }));
    await page.route('**/v1/imports/jobs', (route) =>
      route.fulfill({
        json: [
          {
            id: 'job-a',
            fileName: 'Extrato Alelo.pdf',
            status: 'failed',
            reason: 'Não foi possível identificar o documento.',
            createdAt,
            canRetry: true,
          },
          {
            id: 'job-b',
            fileName: 'Fatura Inter.pdf',
            status: 'review',
            reason: 'Confira os ajustes no total.',
            createdAt,
            reviewUrl: '/imports?fatura=123',
          },
        ],
      }),
    );
    await page.goto('/imports');
    await page.getByText('Histórico', { exact: true }).click();
    const failure = page.locator('article').filter({ hasText: 'Extrato Alelo.pdf' });
    await expect(failure.getByText('Falha', { exact: true })).toBeVisible();
    await expect(failure.getByText('Não foi possível identificar o documento.')).toBeVisible();
    await expect(failure.getByRole('button', { name: 'Reprocessar', exact: true })).toBeEnabled();
    await failure.getByText('Referência para suporte').click();
    await expect(failure.getByText('job-a', { exact: true })).toBeVisible();
    const review = page.locator('article').filter({ hasText: 'Fatura Inter.pdf' });
    await expect(review.getByText('Confira os ajustes no total.')).toBeVisible();
    await expect(review.getByRole('link', { name: 'Revisar', exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

for (const width of [390, 1440])
  test(`planning dialog keeps its header and save action in view while scrolling at ${width}px`, async ({
    page,
  }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 600 });
    await page.goto('/planning?month=2026-11');
    await page.getByRole('button', { name: 'Mais ações do planejamento', exact: true }).click();
    await page.getByRole('button', { name: 'Preparar meu mês', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Preparar planejamento', exact: true });
    const header = dialog.getByRole('heading', { name: 'Preparar planejamento' });
    const save = dialog.getByRole('button', { name: 'Salvar planejamento' });
    const body = dialog.locator('.dialog-form-body');
    await expect(body).toHaveCSS('scrollbar-width', 'thin');
    if (width >= 1024) {
      const sidebar = page.locator('.desktop-sidebar');
      await expect(sidebar).toHaveCSS('scrollbar-width', 'none');
      await expect(sidebar).toHaveCSS('overflow-y', 'auto');
    }
    await expect(header).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    const notes = dialog.getByLabel('Notas do mês');
    await notes.scrollIntoViewIfNeeded();
    await expect(notes).toBeInViewport({ ratio: 1 });
    await expect(header).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    const sections = dialog.locator('.plan-editor-sections > fieldset');
    const [income, expense] = await Promise.all([
      sections.nth(0).boundingBox(),
      sections.nth(1).boundingBox(),
    ]);
    expect(income).not.toBeNull();
    expect(expense).not.toBeNull();
    if (width >= 820) expect(expense!.x).toBeGreaterThan(income!.x + income!.width);
    else expect(expense!.y).toBeGreaterThan(income!.y + income!.height);
    await expect(body).toHaveCSS('overflow-y', 'auto');
    await expectNoHorizontalOverflow(page);
  });

for (const width of [360, 1440])
  test(`statement month closure preview at ${width}px`, async ({ page }) => {
    await signedIn(page);
    await page.setViewportSize({ width, height: 860 });
    const id = '88888888-8888-4888-8888-888888888888';
    let closed = false;
    const annul = [{ date: '2025-01-22', description: 'Manual', amount: -1000 }];
    await page.route(`**/v1/imports/${id}**`, async (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        expect(body.month).toBe('2025-01');
        if (body.token) {
          expect(body).toMatchObject({
            fullMonthConfirmed: true,
            coverageStart: '2025-01-01',
            coverageEnd: '2025-01-31',
          });
          closed = true;
        }
        return route.fulfill({
          json: {
            token: 'x'.repeat(64),
            kept: 1,
            annul,
            missing: [],
            blocked: [],
            neutral: 0,
            refunds: 0,
          },
        });
      }
      return route.fulfill({
        json: {
          id,
          accountId: account.id,
          fileName: 'monthly.csv',
          status: closed || width >= 1024 ? 'confirmed' : 'draft',
          version: 1,
          closedMonth: closed ? '2025-01' : null,
          annulled: closed ? annul : [],
          accountOpeningDate: '2025-01-01',
          statementStartDate: '2025-01-01',
          openingBalance: 10000,
          closingBalance: 9000,
          reportType: 'account_statement',
          items: [
            {
              ...transaction,
              sourceRow: 1,
              transactionDate: '2025-01-01',
              amount: -1000,
              balanceAfter: 9000,
              selected: true,
            },
          ],
        },
      });
    });
    await page.goto('/imports/' + id);
    await page.getByRole('button', { name: /Fechar mês|Conferir extrato mensal/ }).click();
    const submit = page.getByRole('button', { name: /Anular indicados/ });
    await expect(submit).toBeDisabled();
    await page.getByLabel('Início do extrato').fill('2025-01-01');
    await page.getByLabel('Fim do extrato').fill('2025-01-30');
    await page.getByText(/Conferi que o arquivo/).click();
    await expect(submit).toBeDisabled();
    await expect(page.getByText(/Esse período não cobre/)).toBeVisible();
    await page.getByLabel('Fim do extrato').fill('2025-01-31');
    await page.getByText(/Conferi que o arquivo/).click();
    await expectNoHorizontalOverflow(page);
    await submit.click();
    await expect(page.getByRole('button', { name: /Mês fechado/ })).toBeVisible();
  });
