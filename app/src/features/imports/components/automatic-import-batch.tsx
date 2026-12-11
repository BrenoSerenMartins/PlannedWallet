import { demoMode } from '../../../shared/api/demo-mode';
import { ToggleField } from '../../../shared/ui/controls/toggle-field';
import { Upload } from 'lucide-react';
import { needsPdfPassword } from '../../../shared/api/pdf-password';
import { cardArtwork, issuerLogos } from '../../cards/art/catalog';
import { money } from '../../../shared/formatting/money';
import '../automatic-import.css';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../../shared/ui/primitives';
import { importBanks, type AutomaticImportRow } from '../services/automatic-import-batch';
import type { useAutomaticImportBatch } from '../hooks/use-automatic-import-batch';

const states = {
  queued: 'Na fila',
  analyzing: 'Identificando…',
  ready: 'Pronto',
  duplicate: 'Repetido',
  importing: 'Importando…',
  imported: 'Concluído',
  review: 'Aguardando revisão',
  error: 'Não importado',
};
export function AutomaticImportBatch({
  batch,
  onSelect,
  onReview,
  onUnlock,
}: {
  batch: ReturnType<typeof useAutomaticImportBatch>;
  onSelect: (password: string, cpf: string) => void;
  onReview: (row: AutomaticImportRow) => void;
  onUnlock: (row: AutomaticImportRow) => void;
}) {
  const [password, setPassword] = useState('');
  const [cpf, setCpf] = useState('');
  const protectedBatch = batch.rows.some((row) => !row.jobId && needsPdfPassword(row.message));
  const processed = batch.rows.filter(
    (row) => !['queued', 'analyzing', 'ready', 'importing'].includes(row.status),
  ).length;
  return (
    <section className="panel automatic-import-batch" aria-label="Importação automática em lote">
      <div className="import-upload-heading">
        <span className="import-upload-icon">
          <Upload size={24} aria-hidden="true" />
        </span>
        <h2>Selecione seus arquivos</h2>
        <p>Envie extratos de conta e faturas de cartão, um por vez ou juntos no mesmo lote.</p>
      </div>
      {protectedBatch && (
        <>
          <p>
            Para usar a mesma senha nos arquivos protegidos, informe os dados e selecione os
            arquivos de novo. Você também pode revisar cada arquivo protegido separadamente.
          </p>
          <label>
            CPF do titular para PDFs protegidos (opcional)
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={14}
              value={cpf}
              disabled={batch.busy}
              onChange={(event) => setCpf(event.target.value)}
            />
          </label>
          <label>
            Senha dos arquivos do lote (C6: 6 primeiros dígitos do CPF)
            <input
              type="password"
              autoComplete="off"
              maxLength={128}
              value={password}
              disabled={batch.busy}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
        </>
      )}
      <div className="inline-actions">
        <Button
          data-tour="upload"
          disabled={batch.busy}
          onClick={() => {
            onSelect(password, cpf);
            setCpf('');
            setPassword('');
          }}
        >
          {demoMode ? 'Enviar extrato de exemplo' : 'Selecionar arquivos'}
        </Button>
        {protectedBatch && (
          <Button
            type="button"
            disabled={batch.busy || (!password && !cpf)}
            onClick={() => {
              void batch.analyze(
                batch.rows
                  .filter((row) => !row.jobId && needsPdfPassword(row.message))
                  .map((row) => row.file),
                password,
                cpf,
              );
              setPassword('');
              setCpf('');
            }}
          >
            Tentar novamente com a senha
          </Button>
        )}
        {batch.busy && (
          <Button className="secondary" onClick={batch.stop}>
            Parar acompanhamento
          </Button>
        )}
      </div>
      <div className="import-upload-preference">
        <ToggleField
          checked={batch.automatic}
          disabled={batch.busy}
          onChange={batch.changeAutomatic}
        >
          Importação automática
        </ToggleField>
      </div>
      <p className="field-help">
        PDF com texto, CSV, XLSX, OFX ou ZIP · até 20 arquivos
        <br />
        10 MB por arquivo · 100 MB por lote
      </p>
      {batch.sending && (
        <div className="import-upload-progress" role="status">
          <p>
            {batch.sending.percent === 100
              ? `Envio concluído. Aguardando processamento de ${batch.sending.name}.`
              : `Enviando ${batch.sending.name} · ${batch.sending.percent}%`}
          </p>
          <progress aria-label="Envio do arquivo" value={batch.sending.percent} max={100} />
        </div>
      )}
      {batch.rows.length > 0 && (
        <progress
          className="import-processing-progress"
          aria-label="Processamento dos arquivos"
          value={processed}
          max={batch.rows.length}
        />
      )}
      {batch.error && <p role="alert">{batch.error}</p>}
      <ul className="automatic-import-rows" aria-live="polite">
        {batch.rows.map((row) => (
          <li key={row.id}>
            <strong>{row.file.name}</strong>
            <span>
              {row.status === 'error' && needsPdfPassword(row.message)
                ? 'Aguardando senha'
                : states[row.status]}
            </span>
            {row.detected && (
              <p className="automatic-import-bank">
                {row.detected.kind === 'card_invoice' &&
                  issuerLogos[row.detected.institution ?? ''] && (
                    <img
                      src={issuerLogos[row.detected.institution ?? '']}
                      alt=""
                      width={24}
                      height={24}
                    />
                  )}
                {(row.detected.artwork && cardArtwork[row.detected.artwork]?.label) ||
                  importBanks[row.detected.institution ?? ''] ||
                  'Banco não identificado'}{' '}
                · {row.detected.kind === 'card_invoice' ? 'Fatura' : 'Extrato'} ·{' '}
                {row.detected.automaticMonth ??
                  row.detected.months?.join(', ') ??
                  'Mês não identificado'}{' '}
                · {row.detected.itemCount} movimentos
              </p>
            )}
            {row.detected?.total !== undefined && (
              <p>Total da fatura: {money(row.detected.total)}</p>
            )}
            {row.detected?.closingBalance != null && (
              <p>Saldo final do arquivo: {money(row.detected.closingBalance)}</p>
            )}
            {row.detected?.warnings?.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
            {row.destination && <p>Destino: {row.destination.name}</p>}
            {row.detected?.kind === 'card_invoice' &&
              !row.destination &&
              row.status === 'ready' && (
                <p>
                  Será criado um cartão para este banco. O fechamento não informado usará o dia 1
                  até você ajustar o cadastro.
                </p>
              )}
            {row.detected?.monthSource === 'filename' && (
              <p>
                Mês identificado pelo nome do arquivo exportado; confira se ele não foi renomeado.
              </p>
            )}
            {row.message && <p>{row.message}</p>}
            {row.reviewUrl && (
              <Link to={row.reviewUrl}>
                {row.status === 'imported' ? 'Ver importação' : 'Revisar este arquivo'}
              </Link>
            )}
            {row.status === 'error' && row.jobId && needsPdfPassword(row.message) ? (
              <Button
                className="secondary compact"
                disabled={batch.busy}
                onClick={() => onUnlock(row)}
              >
                Informar senha
              </Button>
            ) : (
              (row.status === 'review' || row.status === 'error') &&
              !row.reviewUrl && (
                <Button
                  className="secondary compact"
                  disabled={batch.busy}
                  onClick={() => onReview(row)}
                >
                  Revisar individualmente
                </Button>
              )
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
