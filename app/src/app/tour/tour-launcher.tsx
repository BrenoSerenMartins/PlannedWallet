import * as Dialog from '@radix-ui/react-dialog';
import { createContext, useContext, useEffect, useRef } from 'react';
import './tour.css';

export type TourMode = 'welcome' | 'planning';
export const TourLauncher = createContext<(mode: TourMode) => void>(() => {});
export const useTourLauncher = () => useContext(TourLauncher);
export type TourOutcome = 'completed' | 'skipped';

export function GuidedTour({
  mode,
  onClose,
}: {
  mode: TourMode;
  onClose: (outcome: TourOutcome) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow)
        return;
      const outcome = event.data?.plannedWalletTourOutcome;
      if (outcome === 'completed' || outcome === 'skipped') close.current(outcome);
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  const title = mode === 'planning' ? 'Tour do planejamento' : 'Conheça o PlannedWallet';
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose('skipped')}>
      <Dialog.Portal>
        <Dialog.Content className="guided-tour-frame" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          <iframe
            sandbox="allow-scripts allow-same-origin allow-forms"
            title={title}
            ref={frame}
            src={`/?tour-preview=${mode}`}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
