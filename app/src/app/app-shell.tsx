import { useInstallPrompt } from './install-prompt';
import {
  FinancialVisibilityProvider,
  useFinancialVisibility,
} from '../shared/privacy/financial-visibility';
import { createPortal } from 'react-dom';
import { productName } from '../shared/brand';
import { NotificationCenter } from '../shared/feedback/notification-center';
import { useNotifications } from '../shared/feedback/notification-provider';
import { Select } from '../shared/ui/controls/select';
import { CreateWorkspaceForm } from '../features/workspaces/components/create-workspace-form';
import { WorkspaceOnboarding } from '../features/workspaces/components/workspace-onboarding';
import { GuidedTour, TourLauncher, type TourMode } from './tour/tour-launcher';
import { demoMode } from '../shared/api/demo-mode';
import { useWorkspace } from '../features/workspaces/workspace-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { jsonBody, request } from '../shared/api/client';
import type { components } from '../shared/api/generated';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Tooltip } from '../shared/ui/tooltip';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  CreditCard,
  ChartNoAxesCombined,
  UsersRound,
  CalendarDays,
  FolderTree,
  ArrowDownUp,
  ArrowUpRight,
  ChevronRight,
  House,
  Landmark,
  Settings,
  Ellipsis,
  Upload,
  WifiOff,
  Eye,
  EyeOff,
  ScanSearch,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Layers,
  TrendingUp,
} from 'lucide-react';
import { useAuth } from '../features/auth/auth-provider';
import { Loading, Logo, Modal } from '../shared/ui/primitives';
import { BrandSymbol } from '../shared/ui/brand-symbol';
const QuickEntry = lazy(() => import('../features/transactions/components/quick-entry'));
const navigation = [
  { to: '/', label: 'Visão geral', mobile: 'Início', Icon: House },
  { to: '/planning', label: 'Planejamento', mobile: 'Planejar', Icon: CalendarDays },
  { to: '/cards', label: 'Cartões e faturas', mobile: 'Cartões', Icon: CreditCard },
  { to: '/transactions', label: 'Movimentações', mobile: 'Extrato', Icon: ArrowDownUp },
  { to: '/accounts', label: 'Contas', mobile: 'Contas', Icon: Landmark },
  { to: '/analytics', label: 'Métricas', mobile: 'Métricas', Icon: ChartNoAxesCombined },
  {
    to: '/wealth',
    label: 'Investimentos e patrimônio',
    mobile: 'Patrimônio',
    Icon: TrendingUp,
  },
  { to: '/recognition', label: 'Revisão assistida', mobile: 'Revisão', Icon: ScanSearch },
  { to: '/imports', label: 'Importações', mobile: 'Importações', Icon: Upload },
  { to: '/categories', label: 'Grupos e categorias', mobile: 'Categorias', Icon: FolderTree },
  {
    to: '/counterparties',
    label: 'Pessoas e empresas',
    mobile: 'Pessoas e empresas',
    Icon: UsersRound,
  },
  { to: '/settings', label: 'Ajustes', mobile: 'Ajustes', Icon: Settings },
  { to: '/workspaces', label: 'Gerenciar espaços', mobile: 'Espaços', Icon: Layers },
];
const primaryPaths = ['/', '/planning', '/cards', '/transactions', '/imports'];
function isTourRoute(path: string) {
  return [...primaryPaths, '/categories', '/accounts'].includes(path);
}
const automaticTours = ['welcome-v1', 'planning-v1'] as const;
export function AppShell() {
  return (
    <FinancialVisibilityProvider>
      <ShellContent />
    </FinancialVisibilityProvider>
  );
}
function ShellContent() {
  const { visible, toggle } = useFinancialVisibility();
  const { session } = useAuth();
  const notices = useNotifications();
  const { showInstall, installPrompt } = useInstallPrompt();
  const wasOnline = useRef(navigator.onLine);
  const { active, workspaces, select, updateWorkspace } = useWorkspace();
  const client = useQueryClient();
  const tourKey = ['user-tours', session?.user.id];
  type TourProgress = components['schemas']['TourProgressDto'];
  const tours = useQuery({
    queryKey: tourKey,
    queryFn: () => request<TourProgress[]>('/tours'),
    enabled: !demoMode && !!session && !!active,
    staleTime: 60_000,
  });
  const pendingTour =
    tours.isSuccess && Array.isArray(tours.data)
      ? automaticTours.find((id) => !tours.data.some(({ tourId }) => tourId === id))
      : undefined;
  const showWelcome = active?.onboardingPending || pendingTour === 'welcome-v1';
  async function recordTours(tourIds: readonly string[], outcome: TourProgress['outcome']) {
    const progress = await request<TourProgress[]>('/tours', {
      method: 'PUT',
      body: jsonBody({ tourIds, outcome }),
    });
    client.setQueryData(tourKey, progress);
  }
  const [manualTour, setManualTour] = useState<TourMode | null>(null);
  const [tourDismissed, setTourDismissed] = useState(false);
  const mode =
    manualTour ?? (showWelcome ? 'welcome' : pendingTour === 'planning-v1' ? 'planning' : null);
  const navigate = useNavigate();
  const location = useLocation();
  const home = location.pathname === '/';
  const firstName =
    String(
      session?.user.user_metadata?.full_name ??
        session?.user.email?.split('@')[0]?.split(/[._-]/)[0] ??
        'você',
    )
      .trim()
      .split(/\s+/)[0] || 'você';
  const currentNav = [...navigation]
    .filter((item) => location.pathname.startsWith(item.to))
    .sort((a, b) => b.to.length - a.to.length)[0];
  const mobileTitle = home
    ? `Olá, ${firstName}`
    : location.pathname.startsWith('/planning')
      ? 'Planejamento'
      : location.pathname.startsWith('/cards')
        ? 'Cartões'
        : location.pathname.startsWith('/transactions')
          ? 'Extrato'
          : (currentNav?.mobile ?? 'PlannedWallet');
  const [arriving, setArriving] = useState(() => {
    try {
      return sessionStorage.getItem('plannedwallet:entered') !== 'yes';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    if (demoMode) return;
    try {
      sessionStorage.setItem('plannedwallet:entered', 'yes');
    } catch {
      /* Storage is optional. */
    }
  }, []);
  const [more, setMore] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [quickEntry, setQuickEntry] = useState(false);
  useEffect(() => {
    setQuickEntry(false);
  }, [location.key, active?.id]);
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem('plannedwallet-compact-nav') === '1';
    } catch {
      return false;
    }
  });
  const toggleLabel = compact ? 'Expandir menu' : 'Recolher menu';
  const canAdd =
    !demoMode && !!active && !active.onboardingPending && location.pathname !== '/transactions';
  const addEntry = canAdd && (
    <button
      type="button"
      className="quick-entry"
      disabled={!online}
      onClick={() => {
        setMore(false);
        setQuickEntry(true);
      }}
      aria-label="Registrar lançamento"
    >
      <Plus size={18} />
      <span>Novo lançamento</span>
    </button>
  );
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const [update, setUpdate] = useState<ServiceWorker | null>(null);
  useEffect(() => {
    const change = () => setOnline(navigator.onLine);
    window.addEventListener('online', change);
    window.addEventListener('offline', change);
    return () => {
      window.removeEventListener('online', change);
      window.removeEventListener('offline', change);
    };
  }, []);
  useEffect(() => {
    if (demoMode || !import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (disposed) return;
        const showWaiting = () => {
          if (!disposed && reg.waiting && navigator.serviceWorker.controller)
            setUpdate(reg.waiting);
        };
        const watchInstall = () => reg.installing?.addEventListener('statechange', showWaiting);
        const check = () => {
          if (document.visibilityState === 'visible') void reg.update().catch(() => {});
        };
        showWaiting();
        watchInstall();
        reg.addEventListener('updatefound', watchInstall);
        document.addEventListener('visibilitychange', check);
        cleanup = () => {
          reg.removeEventListener('updatefound', watchInstall);
          document.removeEventListener('visibilitychange', check);
        };
      })
      .catch(() => {});
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);
  useEffect(() => {
    if (!online)
      notices.warning(
        'Você está sem conexão. As alterações ficam indisponíveis até a internet voltar.',
        { id: 'connection', title: 'Sem conexão' },
      );
    else {
      notices.dismiss('connection');
      if (!wasOnline.current) notices.success('Conexão restabelecida. Você pode continuar.');
    }
    wasOnline.current = online;
  }, [online, notices.warning, notices.success, notices.dismiss]);
  useEffect(() => {
    if (!update) return;
    notices.info('Salve seus formulários antes de atualizar o aplicativo.', {
      id: 'app-update',
      title: 'Nova versão disponível',
      duration: 0,
      action: {
        label: 'Atualizar agora',
        run: () => {
          navigator.serviceWorker.addEventListener(
            'controllerchange',
            () => window.location.reload(),
            { once: true },
          );
          update.postMessage('ACTIVATE_UPDATE');
        },
      },
    });
  }, [update, notices.info]);
  const name =
    session?.user.user_metadata?.full_name?.split(' ')[0] ??
    session?.user.email?.split('@')[0] ??
    'Você';
  const workspaceSwitcher = (
    <div className="workspace-switcher">
      <span className="space-menu-avatar" aria-hidden="true">
        {active?.name.slice(0, 1).toLocaleUpperCase() ?? '·'}
      </span>
      <Select
        aria-label="Espaço ativo"
        aria-description={active?.name}
        value={active?.id ?? ''}
        onChange={(event) => {
          if (event.target.value === 'new-workspace') {
            setCreatingWorkspace(true);
            return;
          }
          if (event.target.value === active?.id) return;
          select(event.target.value);
          navigate('/');
        }}
      >
        {!active && (
          <option value="" disabled>
            Escolher espaço
          </option>
        )}
        {workspaces.map((workspace) => (
          <option key={workspace.id} value={workspace.id}>
            {workspace.name}
          </option>
        ))}
        {!demoMode && (
          <option value="new-workspace" disabled={!online}>
            + Novo espaço
          </option>
        )}
      </Select>
    </div>
  );
  return (
    <div
      className={`app-shell premium-app${arriving ? ' app-entry' : ''}`}
      data-page={location.pathname}
      data-compact={compact}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && event.animationName === 'app-arrive')
          setArriving(false);
      }}
    >
      <aside className="desktop-sidebar" aria-label="Menu lateral">
        <div className="sidebar-top">
          <NavLink to="/" className="sidebar-brand" aria-label={`${productName} — início`}>
            <Logo />
          </NavLink>
          <Tooltip text={toggleLabel}>
            <button
              type="button"
              className="rail-toggle"
              aria-label={toggleLabel}
              aria-expanded={!compact}
              onClick={() => {
                setCompact(!compact);
                try {
                  localStorage.setItem('plannedwallet-compact-nav', compact ? '0' : '1');
                } catch {
                  /* Optional preference */
                }
              }}
            >
              {compact ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            </button>
          </Tooltip>
        </div>
        {workspaceSwitcher}
        {compact && addEntry ? <Tooltip text="Novo lançamento">{addEntry}</Tooltip> : addEntry}
        <nav aria-label="Navegação principal">
          {[
            { title: 'Dia a dia', paths: [...primaryPaths, '/accounts'] },
            {
              title: 'Organização',
              paths: ['/wealth', '/analytics', '/categories', '/counterparties', '/recognition'],
            },
            { title: 'Sistema', paths: ['/settings', '/workspaces'] },
          ]
            .map(({ title, paths }) => ({
              title,
              paths: demoMode ? paths.filter(isTourRoute) : paths,
            }))
            .filter(({ paths }) => paths.length)
            .map(({ title, paths }) => (
              <section key={title}>
                <h2>{title}</h2>
                {paths.map((path) => {
                  const { to, label, mobile, Icon } = navigation.find((item) => item.to === path)!;
                  const destination = (
                    <NavLink
                      key={to}
                      to={to}
                      end={to === '/'}
                      aria-label={label}
                      data-tour-route={to}
                    >
                      <Icon size={18} aria-hidden="true" />
                      <span>{to === '/transactions' ? 'Extrato' : mobile}</span>
                    </NavLink>
                  );
                  return compact ? (
                    <Tooltip key={to} text={label}>
                      {destination}
                    </Tooltip>
                  ) : (
                    destination
                  );
                })}
              </section>
            ))}
        </nav>
      </aside>
      <div className="app-main">
        <header className="app-header">
          <NavLink to="/" className="header-brand" aria-label={`${productName} — início`}>
            <Logo />
          </NavLink>
          <div className={home ? 'mobile-header-title home-header-title' : 'mobile-header-title'}>
            <NavLink to="/" className="mobile-header-mark" aria-label="PlannedWallet — início">
              <BrandSymbol />
            </NavLink>
            {home ? (
              <h1 aria-label="Visão geral">{mobileTitle}</h1>
            ) : (
              <strong>{mobileTitle}</strong>
            )}
          </div>
          <div className="header-actions">
            {home && !demoMode && (
              <NavLink to="/analytics" className="home-header-overview">
                Ver métricas <ArrowUpRight size={15} aria-hidden="true" />
              </NavLink>
            )}
            <button
              className="icon-button visibility-button"
              aria-label={visible ? 'Ocultar valores' : 'Mostrar valores'}
              aria-pressed={!visible}
              onClick={toggle}
            >
              {visible ? <Eye size={19} /> : <EyeOff size={19} />}
            </button>
            <span className="header-notifications">
              <NotificationCenter />
            </span>
            {!online && (
              <span className="connection-chip" aria-label="Sem conexão">
                <WifiOff size={16} />
              </span>
            )}
            {workspaceSwitcher}
          </div>
        </header>
        <main id="main-content" className="page-content">
          <TourLauncher.Provider value={setManualTour}>
            <Suspense fallback={<Loading />}>{!active?.onboardingPending && <Outlet />}</Suspense>
          </TourLauncher.Provider>
        </main>
      </div>
      {createPortal(
        <nav className="bottom-nav" aria-label="Navegação móvel">
          {[
            { to: '/', label: 'Início', Icon: House },
            { to: '/planning', label: 'Planejar', Icon: CalendarDays },
            { to: '/cards', label: 'Cartões', Icon: CreditCard },
            { to: '/transactions', label: 'Extrato', Icon: ArrowDownUp },
            { to: '/imports', label: 'Importar', Icon: Upload },
          ].map(({ to, label, Icon }) => (
            <NavLink key={to} to={to} end={to === '/'} data-tour-route={to}>
              <Icon size={21} strokeWidth={1.7} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
          <button
            type="button"
            onClick={(event) => {
              menuTrigger.current = event.currentTarget;
              setMore(true);
            }}
            aria-label="Abrir mais funções"
            data-tour="more"
            aria-expanded={more}
            className={
              navigation.some(
                (item) =>
                  !primaryPaths.includes(item.to) &&
                  (location.pathname === item.to || location.pathname.startsWith(item.to + '/')),
              )
                ? 'active'
                : undefined
            }
          >
            <Ellipsis size={21} strokeWidth={1.7} aria-hidden="true" />
            <span>Mais</span>
          </button>
        </nav>,
        document.body,
      )}
      <Modal open={creatingWorkspace} onOpenChange={setCreatingWorkspace} title="Um novo espaço">
        {creatingWorkspace && <CreateWorkspaceForm onCreated={() => setCreatingWorkspace(false)} />}
      </Modal>
      {!demoMode && active && installPrompt}
      {!demoMode && active?.onboardingPending && !showInstall && (
        <WorkspaceOnboarding
          key={active.id}
          workspace={active}
          onComplete={(workspace, outcome) => {
            if (outcome)
              client.setQueryData<TourProgress[]>(tourKey, (current) => [
                ...(current ?? []).filter(
                  ({ tourId }) => !['welcome-v1', 'planning-v1'].includes(tourId),
                ),
                { tourId: 'welcome-v1', outcome },
                { tourId: 'planning-v1', outcome },
              ]);
            void client.invalidateQueries({ queryKey: tourKey });
            updateWorkspace(workspace);
          }}
          onStart={() => setManualTour('welcome')}
        />
      )}
      {!demoMode &&
        active &&
        !showInstall &&
        !active.onboardingPending &&
        mode &&
        (manualTour || !tourDismissed) && (
          <GuidedTour
            mode={mode}
            onClose={(outcome) => {
              setManualTour(null);
              setTourDismissed(true);
              const ids = mode === 'welcome' ? automaticTours : ['planning-v1'];
              if (ids.some((id) => !tours.data?.some((entry) => entry.tourId === id)))
                void recordTours(ids, outcome).catch(() =>
                  notices.error('Não foi possível salvar o progresso do tour.'),
                );
            }}
          />
        )}
      <Modal
        open={more}
        onOpenChange={setMore}
        title="Menu do espaço"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          menuTrigger.current?.focus();
        }}
      >
        {addEntry}
        <nav className="more-menu" aria-label="Mais funções">
          {[
            {
              title: 'Seu dinheiro',
              paths: ['/accounts', '/planning', '/cards', '/wealth'],
            },
            {
              title: 'Organização',
              paths: ['/recognition', '/categories', '/counterparties', '/analytics'],
            },
            { title: 'Sistema', paths: ['/settings'] },
          ].map((group) => (
            <div className="more-menu-group" key={group.title}>
              <h3>{group.title}</h3>
              {navigation
                .filter((n) => group.paths.includes(n.to) && (!demoMode || isTourRoute(n.to)))
                .map(({ to, label, Icon }) => (
                  <NavLink
                    to={to}
                    key={to}
                    data-tour-route={to}
                    className={
                      primaryPaths.includes(to) || to === '/cards'
                        ? 'menu-mobile-destination'
                        : undefined
                    }
                    onClick={() => setMore(false)}
                  >
                    <Icon size={20} />
                    <span>{label}</span>
                    <ChevronRight size={16} />
                  </NavLink>
                ))}
            </div>
          ))}
          {!demoMode && (
            <NavLink to="/workspaces" onClick={() => setMore(false)}>
              <FolderTree size={21} />
              <span>Trocar de espaço</span>
              <ChevronRight size={17} />
            </NavLink>
          )}
        </nav>
        {!demoMode && (
          <div className="menu-profile">
            <strong>{name}</strong>
            <span>{session?.user.email}</span>
          </div>
        )}
      </Modal>
      <Modal open={quickEntry && canAdd} onOpenChange={setQuickEntry} title="Novo lançamento">
        {quickEntry && canAdd && (
          <Suspense fallback={<Loading />}>
            <QuickEntry key={active?.id} close={() => setQuickEntry(false)} />
          </Suspense>
        )}
      </Modal>
    </div>
  );
}
