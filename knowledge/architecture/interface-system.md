# Shared interface system — November 2026

The visual revision covers the entire product: overview, accounts, movements and detail forms, file upload and review, budget, commitments, category groups, counterparties, cards/bills, investments/net worth, settings/data controls, workspaces and authentication.

## Design ownership

The authenticated workspace uses flat surfaces in `finance-ui.css`. The desktop rail switches between 248px and 76px and stores only the display preference locally. Compact links retain accessible names and tooltips. On mobile, secondary destinations are in Mais. The desktop rail and Mais open the same transaction form in context, except on the ledger which already provides its own action. The form closes on navigation or workspace change. The monthly overview flags overspending and planning separates the realized result from the end-of-month projection.
- `tokens.css` defines the light/dark neutral palette, financial semantic colours, brand mark, spacing and radii. Green/red describe financial direction; navigation and primary actions do not reuse income green.
- `experience.css` defines shared surfaces, headers, controls, disclosure patterns, feedback, navigation, portal dialogs and the visual treatment of each feature. Feature styles retain their domain layout, chart and responsive table rules. Rules are scoped to product classes; financial category colours and saved workspace choices are retained.
- `PageHeader` supplies the same title, optional description and actions hierarchy to all twelve signed-in page variants. This removes competing page-specific heading markup. The auth entry uses the same tokens and controls, with a simple editorial feature list instead of decorative orbit illustrations.
- The main navigation stays horizontal on desktop and within thumb reach on mobile. The additional menu groups finance and organisation links, including cards and wealth, and restores focus after closing.

## Content hierarchy
The overview places the account snapshot beside a secondary portfolio summary, followed by cash-flow and monthly analysis. Account cards use restrained bank marks and compact management actions. Movement search, financial-type tabs and expandable filters belong to one workbench. Import upload takes precedence over its process guide; review tables keep their responsive row treatment and confirmation controls. Category and counterparty lists, settings, bills and investment records share the same surfaces and typography rather than individual decorative card themes.

Budget reporting retains the unified planned/actual comparison and group totals visible before expansion. Explanations and benefit month preferences remain disclosed on demand. No source date, reporting rule or financial total changes in this visual revision.

## Interaction and verification
Controls target at least 44px on desktop and 48px on mobile; focus rings, native form labels, Radix dialog focus handling, reduced motion and safe-area spacing remain in place. Narrow layouts wrap actions and values instead of clipping information. Both themes are supported throughout, including dialog portals and workspace selection.

Browser regressions cover every signed-in route at mobile/desktop widths in both themes, capture page screenshots, check document overflow and primary target sizes, verify navigation to cards/wealth and exercise a narrow large-text account form. They require a browser-capable environment; the current sandbox blocks Chromium launch and local-network access, so a final visual/browser pass cannot be claimed here. Run `npm run test:e2e` on the development machine for the complete interaction suite.

Final checks: 206 domain/database tests in 30 suites passed, along with lint, type checking, module boundaries, production builds and credential scanning. Playwright discovers all 93 scenarios, including the new route/theme/navigation regressions, but execution is blocked by the sandbox before the browser/server starts. The account card keeps movement access, correction and editing visible while reference recalculation and history sit behind an accessible native disclosure.

## Number-led workspaces

Overview keeps its view switcher inside the balance card. Budget and wealth now attach their section navigation to the bottom of their numerical summary. Accounts, cards and commitments use compact page headers: the page title remains an accessible h1, while visible controls concentrate on period, creation and local navigation. Descriptive headings remain in task-heavy organisation/import flows. Values, reporting rules and audit actions are unchanged. `PageHeader.compact` centralises this visual choice. Browser scenarios that expect visible h1 text on these routes must instead check semantic presence and the visible summary/task controls; compilation is not a browser pass.


## Contextual actions and compact selectors

Budget actions (month, edit and scope/copy menu) are inside its numerical summary; wealth actions remain inside its position summary. Account creation and type selection share a directory toolbar. Category, counterparty and movement creation share their search/filter toolbar. Cards use an owned workspace toolbar rather than controls aligned to an invisible title. Preferences, import sections and commitment status use the shared accessible Select; overview/wealth analysis and financial category direction retain visible tabs for frequent alternate readings. Desktop account/card navigation remains in the header dropdown and mobile access is preserved. No financial calculation or persistence changes are introduced. Lint and frontend compilation validate this revision; visual browser verification and maintenance of older browser selectors remain outstanding.

## Empty-state consistency

`EmptyState` accepts a contextual decorative icon and a compact mode for nested collections. The shared scale matches the card directory: 64px icon, restrained 20px heading, readable 13px explanation, bounded width and responsive padding. Icons use the area's vocabulary (accounts, categories, people, imports, planning, investments and activity) rather than repeating a wallet everywhere. Nested category groups, expense analysis, history and empty bills use the compact version.

An empty filtered result explains how to adjust filters; an empty first-use area points to the existing creation action without duplicating it. Movement results offer filter reset when a query is active rather than suggesting a new import. Existing card onboarding retains its specific credit-card artwork. Errors and loading are not styled as successful empty results. Financial values and data persistence are unchanged.

## Unified overview

Overview no longer gates complementary information behind Summary/Analysis. Current balances lead the page; the monthly totals, expense distribution and evolution are visible together, followed by upcoming cash flow and recent movements. Cards/investments/net-worth links are grouped in a secondary disclosure. The monthly chart uses a Select for interval and retains Bars/Lines for representation. Existing `view=analysis` links still render the unified page; changing the selected month removes the obsolete parameter. Balance privacy applies to all sections. Browser regressions follow the unified flow and interval selector, but discovery/compilation are not a visual execution pass.


Overview reading order was refined after user review: current balances, monthly numbers, recent movements, monthly evolution, secondary portfolio disclosure, and upcoming commitments last. Expense distribution is no longer rendered on Overview. The standalone component remains available for a future dedicated report; monthly totals and API calculations are unchanged.

## Editorial overview trial

The overview alone loads `overview-editorial.css` after its feature styles. A scoped `overview-editorial` class removes enclosing cards from balances/month/history, increases balance typography, removes repeated metric icons and secondary copy, and uses thin section rules. Monthly figures retain all amounts/comparisons; result carries financial color while income/expense amounts remain neutral. On mobile, income/expense share a row and result occupies its own row. Interactions, privacy, calculations and the order of content are unchanged. This is a reviewable visual trial, not a global redesign. Lint and production compilation pass; actual appearance requires browser review in an environment where the local server/browser can run.

## Shared metallic-rule treatment

`editorial-system.css` extends the approved overview direction across financial summaries, list workspaces, settings, category/counterparty content and import history: transparent surfaces, no outer card frame, static 1px internal gradients fading to transparent at both ends. Semantic theme tokens control the metallic midpoint in light and dark mode. Numeric summary cells are centered with bounded typography and padding; descriptions, account identities and form labels retain their reading alignment. Responsive rules change separators where grids reflow.

Selectable cards, input controls, upload dropzones, dialogs, menus, notifications and error/review states keep their boundaries/state affordances. This is presentation-only and changes no amount, financial classification or data flow. Lint, types, database/domain tests and build verify code behavior; visual browser validation remains unavailable in this environment.

### Polimento dos resumos financeiros

Na Home, o cartão de compromissos empilha o saldo previsto e a lista, mantendo recebimentos e pagamentos lado a lado. Cada compromisso separa nome e valor dos metadados de conta, data e status. Em Cartões, a largura disponível no painel da fatura define duas ou quatro colunas no desktop, com valores em uma linha. No Planejamento, a barra das subcategorias e os valores de acompanhamento usam a largura inteira. Compromissos mantém um único caminho de volta pelo breadcrumb. O estilo do fieldset financeiro é global para manter os formulários de compartilhamento e categoria padrão consistentes ao abrir suas rotas diretamente.

### Densidade dos formulários e navegação no PWA

Lançamentos, cartões, compras e filtros avançados usam colunas proporcionais para campos curtos. Em telas mais estreitas, o seletor de período ocupa uma linha acima do intervalo de datas. O controle monetário compartilhado mantém a edição em reais, normaliza duas casas ao sair do campo e preserva a validação em centavos. Ajuda contextual usa o controle acionável por teclado e toque. Ícones de ação mantêm nomes acessíveis, e a conciliação distingue pendência de conferência por ícone e cor.

No mobile, Ajustes fica no menu Mais e o conteúdo reserva a altura da dock e a área segura. Os filtros de movimentações rolam em uma linha. A lista de cartões mantém a ação de criação compacta no desktop. Home, Contas, Patrimônio, Categorias e Pessoas usam espaçamentos mais densos com os mesmos destinos e dados.

### Carteira vertical de cartões

Em telas a partir de 851 px, o seletor de cartões rola dentro de uma área de altura limitada, com encaixe vertical por proximidade. A carteira segue o fluxo da página e mantém os controles abaixo visíveis. Selecionar um cartão fora da área visível ajusta apenas a rolagem interna. Em telas menores, o carrossel continua horizontal. O teste de regressão usa três cartões para verificar a seleção e a separação entre a carteira e a barra de ações.

### Resumo mensal na Home

Seu mês mostra Entradas, Saídas e Resultado do mês diretamente. Métricas mantém a composição e o detalhamento do saldo no período. Benefícios e Reservas usam caixas baixas com cantos do token de raio médio. O padding responsivo `--compact-padding` também serve para o botão Ver contas, as abas de classificação e os filtros compactos.

### Cabeçalho da Home e seletor de espaços

No desktop, a saudação da Home fica na mesma linha de Métricas, privacidade e notificações. A área principal segue em uma coluna: saldo, filtro do mês, Entradas e Saídas lado a lado, seguidas por Resultado e Fluxo financeiro na mesma linha. Os indicadores do mês compartilham altura mínima, padding e raio com os cards de dívida, investimentos e patrimônio. Os atalhos rápidos ficam no mobile.

O seletor de espaços usa o mesmo controle na barra lateral e no topo mobile. Ele lista os espaços e oferece Novo espaço, que abre o formulário existente e seleciona o espaço criado. O gerenciamento fica em Sistema no desktop e em Mais no mobile.

A Home agrupa os indicadores patrimoniais sob o título Cartões e patrimônio, com uma única distância entre seções. No Planejamento, os cards de Receitas e Despesas seguem a geometria da Home. As seções de categorias ficam empilhadas, e os grupos e subcategorias alinham realizado, previsto e diferença em colunas no desktop. Barras de progresso aparecem quando há previsão.

## Modais

O componente `Modal` usa um cabeçalho fixo e um corpo com rolagem interna. Formulários longos podem usar `dialog-form` com `dialog-form-body` e `form-actions` para manter as ações fora da área rolável. O tamanho `wide` amplia diálogos com conteúdo em colunas. Em telas estreitas, a altura acompanha o viewport visual e o rodapé respeita a área segura.

O editor de planejamento usa o tamanho amplo com receitas e despesas lado a lado no desktop. Em telas estreitas, as duas seções ficam empilhadas. Os grupos exibem nome e valor em uma linha que pode ser expandida.

As barras de rolagem usam uma cor discreta derivada do texto do tema. Modais e seletores tornam a barra mais visível com ponteiro ou foco. A navegação lateral, a carteira de cartões e os avisos do topo ocultam o indicador visual e mantêm a rolagem.

## Atualizações em segundo plano

Alertas individuais atualizam a central imediatamente e são restaurados se a gravação falhar. O aviso de erro é exibido pela central de notificações do app. Marcar todas como lidas usa uma única operação por pessoa e espaço, com progresso apenas no botão. Abrir a central preserva o estado de leitura. Os detalhes do Extrato abrem com a linha já carregada e consultam dados adicionais em segundo plano. Ações que dependem de uma confirmação financeira ou de permissões aguardam a resposta da operação. A atualização de outras consultas segue depois, sem segurar o formulário.

O resumo da fatura mantém os ícones junto dos rótulos e alinha os valores por linha. O número de colunas depende da largura real do painel do cartão.

Minhas contas usa o token de espaçamento compacto para separar cartões e organizar os filtros. Em telas estreitas, o filtro de tipo ocupa uma segunda linha. Os filtros de Compromissos usam a mesma altura e a busca fica acima dos seletores no mobile. Em Patrimônio e Ajustes, o espaçamento entre blocos é definido pelo layout da página.
