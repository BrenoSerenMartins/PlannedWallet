import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../shared/ui/primitives';
import { demoMode } from '../../shared/api/demo-mode';
import type { TourOutcome } from './tour-launcher';

type Step = {
  route: string;
  title: string;
  text: string;
  target: string;
};
const navigationStep = (route: string, title: string, text: string): Step => ({
  route,
  title,
  text,
  target: `[data-tour-route="${route}"]`,
});
const planning: Step[] = [
  {
    route: '/planning',
    title: 'Seu mês em números',
    text: 'Compare o realizado com o planejado. Abra Conferir saldos para ver quanto veio do mês anterior.',
    target: '.planning-opening-details, .planning-balance-link',
  },
  {
    route: '/planning',
    title: 'Copiar o mês anterior',
    text: 'No menu de três pontos, escolha Copiar mês anterior e confirme para trazer os valores previstos.',
    target:
      '[data-tour="confirm-copy"], [data-tour="copy-plan"], summary[aria-label="Mais ações do planejamento"]',
  },
  {
    route: '/planning',
    title: 'Prepare seu mês',
    text: 'Abra Editar planejamento no menu. Use + Categoria para adicionar uma previsão e teste desativá-la só neste mês.',
    target:
      '[data-tour="plan-category"], [data-tour="edit-plan"], summary[aria-label="Mais ações do planejamento"]',
  },
  {
    route: '/planning',
    title: 'Faturas no planejamento',
    text: 'Em Editar planejamento, marque quais faturas entram neste mês e veja a projeção mudar depois de salvar.',
    target:
      '.plan-editor [data-tour="plan-bills"], [data-tour="edit-plan"], summary[aria-label="Mais ações do planejamento"]',
  },
  {
    route: '/planning',
    title: 'Explore por conta própria',
    text: 'Continue usando os controles da demonstração ou conclua para voltar ao seu espaço.',
    target: '.planning-metrics',
  },
];
const welcome: Step[] = [
  navigationStep(
    '/imports',
    'Abra as importações',
    'Use Importar no menu para abrir a mesma tela que você usará com seus extratos e faturas.',
  ),
  {
    route: '/imports',
    title: 'Envie um extrato',
    text: 'Use o arquivo de exemplo e acompanhe o processamento. Você pode ver o envio também no Histórico.',
    target: '[data-tour="upload"]',
  },
  navigationStep(
    '/transactions',
    'Veja o que entrou no extrato',
    'Abra Extrato no menu. O lançamento do arquivo de exemplo aparece junto dos outros movimentos.',
  ),
  {
    route: '/transactions',
    title: 'Encontre uma movimentação',
    text: 'Busque por “Padaria” ou abra um movimento para ver os detalhes.',
    target: '[aria-label="Buscar movimentos"]',
  },
  navigationStep(
    '/categories',
    'Organize por categoria',
    'Abra Categorias pelo menu lateral ou por Mais no celular.',
  ),
  {
    route: '/categories',
    title: 'Crie uma categoria',
    text: 'Use Adicionar categoria no grupo e salve uma categoria de exemplo.',
    target:
      '.dialog-content input[placeholder="Ex.: Luz ou Mercado"], [aria-label="Adicionar categoria"]',
  },
  navigationStep(
    '/cards',
    'Abra seus cartões',
    'Use Cartões no menu para acompanhar faturas e limites.',
  ),
  {
    route: '/cards',
    title: 'Cadastre um cartão',
    text: 'Abra Novo cartão na carteira e teste o formulário com um nome de exemplo.',
    target: '.dialog-content input[placeholder="Meu cartão"], [data-tour="new-card"]',
  },
  {
    route: '/cards',
    title: 'Acompanhe os avisos',
    text: 'Abra o sino e marque a notificação da fatura como lida.',
    target: '[aria-label="Marcar como lido"], [aria-label="Abrir notificações"]',
  },
  navigationStep(
    '/planning',
    'Abra o planejamento',
    'Use Planejar no menu para preparar receitas, despesas e faturas do mês.',
  ),
  ...planning,
];

function visibleElement(selector: string, root: ParentNode = document) {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).find(
    (element) =>
      element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden',
  );
}

export function TourCoach({ children }: { children: ReactNode }) {
  const steps = demoMode === 'planning' ? planning : welcome;
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const step = steps[index];
  const location = useLocation();
  const navigate = useNavigate();
  const last = index === steps.length - 1;
  const [dialogSlot, setDialogSlot] = useState<HTMLElement>();
  const [position, setPosition] = useState<'top' | 'start' | 'end'>('end');
  const panel = useRef<HTMLElement>(null);
  const navigationStep = step.target.startsWith('[data-tour-route=');

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    if (navigationStep && location.pathname === step.route) setIndex(index + 1);
  }, [index, location.pathname, navigationStep, step.route]);

  useEffect(() => {
    let target: HTMLElement | undefined;
    let frame = 0;
    let previous: HTMLElement | undefined;
    const refresh = () => {
      const slot = Array.from(document.querySelectorAll<HTMLElement>('[data-tour-dialog-slot]'))
        .filter((element) => element.getClientRects().length)
        .at(-1);
      setDialogSlot(slot);
      const root = slot?.closest('.dialog-content') ?? document;
      const selectors = step.target.split(', ');
      const next =
        selectors.map((selector) => visibleElement(selector, root)).find(Boolean) ??
        (navigationStep && !slot ? visibleElement('[data-tour="more"]') : undefined);
      if (next !== target) {
        target?.removeAttribute('data-tour-highlight');
        target = next;
        target?.setAttribute('data-tour-highlight', '');
      }
      if (!target) return;
      if (target !== previous) {
        previous = target;
        const rect = target.getBoundingClientRect();
        const scrollArea = target.closest('.dialog-form-body, .dialog-body');
        const bounds = scrollArea?.getBoundingClientRect();
        const header = document.querySelector('.app-header')?.getBoundingClientRect();
        const top = bounds?.top ?? Math.max(0, header?.bottom ?? 0);
        const bottom = bounds?.bottom ?? window.innerHeight;
        if (rect.top < top || rect.bottom > bottom)
          target.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
      if (slot) return;
      const rect = target.getBoundingClientRect();
      const height = panel.current?.getBoundingClientRect().height ?? 175;
      setPosition(
        window.innerWidth < 1024
          ? rect.bottom > window.innerHeight - height - 90
            ? 'top'
            : 'end'
          : rect.left > window.innerWidth - 400 && rect.bottom > window.innerHeight - height - 40
            ? 'start'
            : 'end',
      );
    };
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          refresh();
        });
    };
    refresh();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'data-state', 'open'],
    });
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, true);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
      target?.removeAttribute('data-tour-highlight');
    };
  }, [step, location.pathname, navigationStep]);

  function finish(outcome: TourOutcome) {
    if (window.parent !== window) {
      window.parent.postMessage({ plannedWalletTourOutcome: outcome }, window.location.origin);
    } else setFinished(true);
  }

  function go(next: number) {
    const destination = steps[next];
    const closeDialog = dialogSlot
      ?.closest('[role="dialog"]')
      ?.querySelector<HTMLButtonElement>('.dialog-heading button[aria-label="Fechar"]');
    closeDialog?.click();
    setIndex(next);
    const isNavigation = destination.target.startsWith('[data-tour-route=');
    if (!isNavigation && location.pathname !== destination.route) navigate(destination.route);
    if (isNavigation && next < index && location.pathname === destination.route)
      navigate(steps[next - 1]?.route ?? '/');
  }

  const coach = (
    <aside
      ref={panel}
      className={`tour-coach${dialogSlot ? ' tour-coach-inline' : ''}`}
      data-position={position}
      aria-label="Tour guiado"
    >
      <div className="tour-coach-heading">
        <span>Espaço de demonstração</span>
        <span>
          {index + 1}/{steps.length}
        </span>
      </div>
      <div aria-live="polite">
        <h2>{finished ? 'Tour encerrado' : step.title}</h2>
        <p>{finished ? 'Você pode continuar explorando os dados de exemplo.' : step.text}</p>
      </div>
      {!finished && (
        <div className="tour-coach-actions">
          <Button type="button" className="secondary compact" onClick={() => finish('skipped')}>
            Pular tour
          </Button>
          <div>
            {index > 0 && (
              <Button type="button" className="secondary compact" onClick={() => go(index - 1)}>
                Voltar
              </Button>
            )}
            <Button
              type="button"
              className="compact"
              onClick={() => {
                if (last) finish('completed');
                else go(index + 1);
              }}
            >
              {last ? 'Concluir' : 'Continuar'}
            </Button>
          </div>
        </div>
      )}
    </aside>
  );
  return (
    <>
      {children}
      {createPortal(coach, dialogSlot ?? document.body)}
    </>
  );
}
