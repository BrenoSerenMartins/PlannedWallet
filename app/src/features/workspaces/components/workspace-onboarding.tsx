import { ArrowRight, CalendarDays, CreditCard, Landmark, ShieldCheck, Upload } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { jsonBody, request } from '../../../shared/api/client';
import type { Workspace } from '../../../shared/api/resources';
import { ToggleField } from '../../../shared/ui/controls/toggle-field';
import { Button, Modal } from '../../../shared/ui/primitives';
import { WorkspaceTourDemo, tourDemos } from './workspace-tour-demo';
import { PlanningTourDemo, planningTourSteps } from '../../planning/components/planning-tour-demo';
import './workspace-onboarding.css';

const titles = [
  'Seu espaço',
  'Privacidade',
  ...tourDemos.map((demo) => demo.title),
  ...planningTourSteps.map((demo) => demo.title),
  'Seu primeiro passo',
];
const shortcuts = [
  { route: '/imports', label: 'Importar extrato ou fatura', Icon: Upload },
  { route: '/accounts', label: 'Configurar minhas contas', Icon: Landmark },
  { route: '/planning', label: 'Preparar meu planejamento', Icon: CalendarDays },
  { route: '/', label: 'Explorar o app', Icon: ArrowRight },
];

export function WorkspaceOnboarding({
  workspace,
  onComplete,
  onRecord,
}: {
  workspace: Workspace;
  onComplete: (workspace: Workspace, outcome: 'completed' | 'skipped') => void;
  onRecord: (outcome: 'completed' | 'skipped') => Promise<void>;
}) {
  const navigate = useNavigate();
  const setup = workspace.onboardingPending === true;
  const [step, setStep] = useState(setup ? 0 : 2);
  const [name, setName] = useState(workspace.name);
  const [encrypted, setEncrypted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const demo = tourDemos[step - 2];
  const planningDemo = planningTourSteps[step - 2 - tourDemos.length];
  const finalStep = step === titles.length - 1;

  async function finish(route: string, skip = false) {
    if (busy) return;
    setError('');
    setBusy(true);
    const path = `/workspaces/${workspace.id}`;
    try {
      const outcome = skip ? 'skipped' : 'completed';
      if (setup) {
        const completed = await request<Workspace>(`${path}/onboarding`, {
          method: 'POST',
          body: jsonBody({
            ...(skip ? {} : { name: name.trim(), encrypted }),
            tourOutcome: outcome,
          }),
        });
        onComplete(completed, outcome);
      } else {
        await onRecord(outcome);
      }
      if (!skip || setup) navigate(route);
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Não foi possível concluir a configuração.',
      );
    } finally {
      setBusy(false);
    }
  }

  function advance(event: FormEvent) {
    event.preventDefault();
    if (!finalStep && !busy) setStep(step + 1);
  }

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) void finish('/', true);
      }}
      title={setup ? 'Bem-vindo ao PlannedWallet' : 'Conheça o PlannedWallet'}
      description={
        setup
          ? undefined
          : 'Explore as funções com dados de exemplo. Você pode pular e voltar ao app.'
      }
    >
      <form className="form-stack workspace-onboarding" onSubmit={advance}>
        <div
          className="workspace-onboarding-progress"
          aria-label={`Etapa ${step + (setup ? 1 : -1)} de ${titles.length - (setup ? 0 : 2)}`}
        >
          {titles.slice(setup ? 0 : 2).map((title, index) => (
            <span key={title} data-current={index <= step - (setup ? 0 : 2)} />
          ))}
        </div>
        <div aria-live="polite">
          <h3>{titles[step]}</h3>
          {step === 0 && <p>Reúna suas contas, faturas e planos em um só lugar.</p>}
          {step === 1 && (
            <p>
              A criptografia protege os dados financeiros armazenados. O servidor pode lê-los para
              importar arquivos e calcular saldos.
            </p>
          )}
          {demo && <p>{demo.description}</p>}
          {planningDemo && <p>{planningDemo.description}</p>}
          {finalStep && <p>Escolha por onde começar com seus dados.</p>}
        </div>
        {step === 0 && (
          <>
            <label>
              Nome do espaço
              <input
                required
                maxLength={80}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <ul className="workspace-onboarding-guide">
              <li>
                <Landmark size={18} aria-hidden="true" />{' '}
                <span>
                  <strong>Contas</strong> para acompanhar seus saldos
                </span>
              </li>
              <li>
                <CreditCard size={18} aria-hidden="true" />{' '}
                <span>
                  <strong>Cartões</strong> para organizar faturas e parcelas
                </span>
              </li>
              <li>
                <CalendarDays size={18} aria-hidden="true" />{' '}
                <span>
                  <strong>Planejamento</strong> para comparar o previsto com o realizado
                </span>
              </li>
            </ul>
          </>
        )}
        {step === 1 && (
          <ToggleField checked={encrypted} onChange={setEncrypted}>
            <span className="workspace-onboarding-control">
              <ShieldCheck size={18} aria-hidden="true" /> Criptografar dados financeiros
            </span>
          </ToggleField>
        )}
        {step === 1 && (
          <p className="field-help">Você pode mudar essa escolha em Ajustes → Dados.</p>
        )}
        {demo && <WorkspaceTourDemo key={demo.id} demo={demo.id} />}
        {planningDemo && <PlanningTourDemo key={planningDemo.id} demo={planningDemo.id} />}
        {finalStep && (
          <div className="workspace-onboarding-shortcuts">
            {shortcuts.map(({ route, label, Icon }) => (
              <Button
                key={route}
                type="button"
                className="secondary"
                disabled={busy || !navigator.onLine}
                onClick={() => void finish(route)}
              >
                <Icon size={17} aria-hidden="true" /> {label}
              </Button>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="workspace-onboarding-actions">
          <Button
            type="button"
            className="secondary compact"
            disabled={busy || !navigator.onLine}
            onClick={() => void finish('/', true)}
          >
            Pular todo o tour
          </Button>
          {step > (setup ? 0 : 2) && (
            <Button
              type="button"
              className="secondary compact"
              disabled={busy}
              onClick={() => setStep(step - 1)}
            >
              Voltar
            </Button>
          )}
          {!finalStep && (
            <Button className="compact" disabled={busy || !name.trim()}>
              Continuar <ArrowRight size={16} aria-hidden="true" />
            </Button>
          )}
        </div>
        {busy && (
          <p className="field-help" role="status">
            Salvando configuração…
          </p>
        )}
      </form>
    </Modal>
  );
}
