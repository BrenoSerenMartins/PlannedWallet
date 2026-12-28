import { randomUUID } from 'node:crypto';
import { UnprocessableEntityException } from '@nestjs/common';
import { isSpecificCounterpartyIdentifier } from '../../../core/integration/index.js';
import { Inject, Injectable } from '@nestjs/common';
import {
  ACCOUNT_READS,
  LEDGER_WRITES,
  type AccountReads,
  type LedgerWrites,
} from '../../../core/integration/index.js';
import { CounterpartiesService } from './counterparties.service.js';
import type {
  CounterpartyIdentifierDto,
  CounterpartyRelationDto,
  PreviewRuleDto,
  ToggleRuleDto,
} from '../dto/counterparty.dto.js';
@Injectable()
export class CounterpartyRulesWorkflow {
  constructor(
    @Inject(CounterpartiesService) private readonly agents: CounterpartiesService,
    @Inject(ACCOUNT_READS) private readonly accounts: AccountReads,
    @Inject(LEDGER_WRITES) private readonly ledger: LedgerWrites,
  ) {}
  async link(agentId: string, input: CounterpartyIdentifierDto) {
    await this.accounts.find(input.accountId, true);
    await this.agents.linkIdentifier(agentId, input);
    return this.ledger.applyCounterpartyRelation(input.accountId, agentId);
  }
  async preview(input: PreviewRuleDto) {
    const account = await this.accounts.find(input.accountId);
    if (account.archived || !isSpecificCounterpartyIdentifier(input.value, input.identifierKind))
      throw new UnprocessableEntityException('Escolha uma conta ativa e uma descrição específica.');
    if (input.counterpartyId) await this.agents.find(input.counterpartyId);
    const rule = (await this.agents.snapshot()).rules.find(
      (r) =>
        r.accountId === input.accountId &&
        r.counterpartyId === input.counterpartyId &&
        r.transactionType === input.transactionType,
    );
    return this.ledger.previewClassificationRule({
      ...input,
      id: rule?.id ?? randomUUID(),
      counterpartyId: input.counterpartyId ?? randomUUID(),
      identifierKind: input.identifierKind ?? 'description',
    });
  }
  async relate(agentId: string, input: CounterpartyRelationDto) {
    await this.accounts.find(input.accountId, true);
    const id = await this.agents.relate(agentId, input);
    return { id, ...(await this.ledger.applyClassificationRule(id)) };
  }
  async previewExisting(id: string, categoryId: string) {
    const rule = await this.agents.findRule(id);
    await this.accounts.find(rule.accountId);
    return this.ledger.previewClassificationRule({
      ...rule,
      categoryId,
      sourceKind: 'manual',
      value: '',
      identifierKind: 'description',
    });
  }
  async configure(id: string, input: ToggleRuleDto, version: number) {
    const rule = await this.agents.findRule(id);
    await this.accounts.find(rule.accountId, true);
    await this.agents.configureRule(id, input, version);
    return { id, ...(await this.ledger.applyClassificationRule(id)) };
  }
}
