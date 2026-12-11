import { useState } from 'react';
import { Button, Modal } from '../../../shared/ui/primitives';
import { PlanningTourDemo, planningTourSteps } from './planning-tour-demo';
import '../../workspaces/components/workspace-onboarding.css';

export function PlanningTour({
  onClose,
}: {
  onClose: (outcome: 'completed' | 'skipped') => void | Promise<void>;
}) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const demo = planningTourSteps[step];
  const final = step === planningTourSteps.length - 1;
  async function finish(outcome: 'completed' | 'skipped') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onClose(outcome);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar o progresso.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) void finish('skipped');
      }}
      title="Tour do planejamento"
    >
      <div className="form-stack workspace-onboarding">
        <div
          className="workspace-onboarding-progress"
          aria-label={`Etapa ${step + 1} de ${planningTourSteps.length}`}
        >
          {planningTourSteps.map(({ id }, index) => (
            <span key={id} data-current={index <= step} />
          ))}
        </div>
        <div aria-live="polite">
          <h3>{demo.title}</h3>
          <p>{demo.description}</p>
        </div>
        <PlanningTourDemo key={demo.id} demo={demo.id} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="workspace-onboarding-actions">
          <Button
            className="secondary compact"
            disabled={busy}
            onClick={() => void finish('skipped')}
          >
            Pular tour
          </Button>
          {step > 0 && (
            <Button className="secondary compact" disabled={busy} onClick={() => setStep(step - 1)}>
              Voltar
            </Button>
          )}
          <Button
            className="compact"
            disabled={busy}
            onClick={() => (final ? void finish('completed') : setStep(step + 1))}
          >
            {final ? 'Concluir tour' : 'Continuar'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
