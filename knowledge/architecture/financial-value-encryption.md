# Criptografia opcional de valores financeiros

A chave mestra `APP_DATA_KEY_BASE64` fica no backend. A camada de criptografia deriva a chave do espaço e autentica o tipo e a identidade do registro. Os métodos de conversão existentes operam dentro de uma transação do espaço.

| Cobertura | Armazenamento a converter e verificar |
| --- | --- |
| Planejamento | Saldo trazido, aportes e linhas usam o interceptor na gravação e na leitura e são convertidos em lotes pelo job central. As preferências de fatura por cartão são cifradas como um objeto do plano. Ao excluir um cartão, a aplicação abre os planos afetados e remove a preferência correspondente à conta do cartão, preservando as demais. |
| Contas | Saldo-base, valor da referência ativa, valores e referências históricas, motivo e detalhes das correções aceitam conversão. A consulta histórica mantém datas, identificadores e a lista de movimentos já incluídos no saldo de referência. |
| Compromissos | Valores dos agendamentos e snapshots das ocorrências usam o interceptor e são convertidos em lotes pelo job central. |
| Movimentações | Valor e descrição passam pelo interceptor na criação, edição e leitura. O job converte o histórico nos dois sentidos. Com a proteção ativa, os campos em claro ficam vazios. Os eventos abrem os valores anteriores e novos para aplicar o delta aos totais diários na mesma transação. Saldos e planejamento usam esses totais. Conciliação, reembolsos e recortes no dia de uma referência bancária abrem somente os movimentos envolvidos. |
| Importação | Saldos de abertura e fechamento, itens de extratos e cópias em evidências de conciliação passam pelo interceptor e pelo job reversível. A referência, a data, o tipo de relatório e a chave de deduplicação da evidência ficam disponíveis para localização. Originais da fila e payloads de faturas já têm criptografia própria. |
| Cartões | Limites, valores de compras, parcelas, créditos, pagamentos e recorrências, além de descrições de compras e parcelas, usam o interceptor e entram no job. Os valores dos lançamentos vinculados seguem a política da tabela de movimentações. |
| Patrimônio, investimentos e metas | Valores de bens e posições, valores e dados auxiliares de eventos de investimento e histórico patrimonial passam pelo interceptor e aceitam conversão em lotes. Alvos de metas e valores de alocações, liberações e reversões também seguem a política de gravação e entram no job. |
| Cópias auxiliares | Resultados de idempotência, prévias de restauração e reconhecimento e registros usados para desfazer a revisão aceitam conversão. Alertas e demais auditorias que reproduzem valores ainda precisam ser revisados. |

Os totais diários aceitam conversão reversível em lotes. Saldos, resumos e o realizado do Planejamento consultam os totais persistidos pelo interceptor. Durante uma ação, a leitura combina os totais com as diferenças pendentes do evento e da fila de cifragem. As consultas de totais não recompõem grupos a partir da tabela de lançamentos. O worker abre o total anterior e acrescenta as diferenças antes do commit. Novos grupos seguem a política de gravação do espaço. O banco rejeita o commit se restar trabalho pendente.

O banco guarda a representação cifrada dos valores nos estados temporários do evento. A API abre esses estados para calcular as diferenças. Os identificadores de agrupamento continuam disponíveis para consulta. O trigger valida que mudanças em valores protegidos e em seus agrupamentos passem pelo evento.

A camada de banco usa `queryProtected` para recibos de idempotência, prévias de restauração e registros de revisão assistida. Os repositórios passam o objeto inteiro e usam a projeção comum `id`, `payload` e `payload_ciphertext`. O core aceita tipos de registro novos sem cadastro de entidades ou de campos. A camada aplica a política `encrypt_financial_writes` na gravação e abre a representação armazenada na leitura. Triggers das entidades integradas rejeitam gravações em claro quando a política está ativa. A política fica desativada por padrão e as demais entidades ainda precisam ser integradas. A migração integral depende dessa política e de um job persistente. O job deve validar todos os domínios da tabela antes de marcar proteção ativa. A reversão deve passar pelos mesmos domínios e conservar o resultado das conciliações e dos relatórios.

## Eventos de movimentação

As ações de criação, edição, estorno, transferência, reembolso e confirmação ou reversão de importações abrem um escopo de evento com `runTransactionAction`. O escopo externo reúne as movimentações feitas por serviços internos. Cada movimentação aparece uma vez com os estados original e final, com `transactionDate` e `updatedAt` separados. A confirmação idempotente sem mudanças não repete o evento.

Os handlers registrados com `onTransactionAction` rodam antes do commit. Uma falha reverte a ação e seus totais. Os estados temporários são consumidos na própria transação e o banco recusa o commit com registros pendentes. O handler de totais aplica as diferenças do evento antes dos demais handlers. A gravação por linha só atualiza o agregado para operações que não abriram um escopo de evento. Dentro de uma ação, consultas intermediárias incluem as diferenças pendentes da própria transação. Inscrições em eventos servem a operações transacionais. Entregas externas exigem uma fila de saída com processamento após o commit.

## Job de migração por espaço

O `FinancialCryptoModule` executa lotes de conversão reversível. O serviço `FinancialCryptoJobs` permite ao proprietário agendar, consultar ou retomar uma falha. A política de gravação muda ao agendar. A rotina periódica `runMigrationCron` roda na API a cada cinco segundos, retoma estados pendentes após reinício, limita cada entidade a 50 registros por lote e confirma o progresso junto com os dados convertidos. Um lote interrompido é revertido. O contador mede registros convertidos pelo job. Novas gravações já no formato de destino ficam fora do contador.

O job reabre migrações de espaços já protegidos quando ainda falta converter os valores dos lançamentos. Ele cobre recibos, prévias de restauração, registros de revisão assistida, lançamentos, totais diários e os valores patrimoniais, de investimento, de metas, de planejamento, de compromissos de cartões e os saldos e itens de extratos descritos acima. A conclusão verifica essa cobertura.

## Configuração inicial

O primeiro espaço pessoal criado para uma conta nova entra com o tour pendente. O tour pode ser pulado, o que conclui a configuração com os padrões do espaço. Ao concluir com a proteção marcada, o backend atualiza o nome, marca o tour como concluído e agenda a criptografia na mesma transação. A política das novas gravações muda nessa transação e o worker converte o que já existir em segundo plano. Espaços existentes preservam sua configuração e o proprietário pode consultar ou alterar a proteção em Ajustes → Dados. A seção mostra conversão em andamento e permite retomar uma falha.

O tour usa exemplos fictícios locais para importações, extrato, categorias, cartões, notificações e planejamento. Uma demonstração de planejamento pode ser reaberta pelo menu de ações do mês. Pular o tour preserva as configurações padrão.

O histórico de tours é pessoal e sincronizado pelo servidor, com um registro por usuário e identificador de tour. O registro distingue `completed` de `skipped` e preserva o primeiro desfecho ao receber uma repetição. Contas já existentes também recebem o tour de boas-vindas, sem a etapa de configuração do espaço. O guia inicial já inclui o de planejamento e registra os dois identificadores ao concluir ou pular. Para mostrar um guia novo automaticamente, adicione um identificador e seu componente à seleção de tours pendentes. O acesso manual ao guia de planejamento continua disponível.

No navegador do celular, o lembrete de instalação aparece antes dos tours automáticos. Dispensar adia o aviso por sete dias no mesmo navegador. O modo instalado oculta o aviso.
