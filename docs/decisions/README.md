# Decisões

ADRs formais das decisões já maduras na arquitetura. Status `Accepted` entra no contrato de implementação. Status `Proposed` não entraria. Nenhum arquivo desta leva está `Proposed`.

O mapa do sistema continua em [../architecture/learning-os-architecture.md](../architecture/learning-os-architecture.md). Estes ADRs não substituem os documentos de arquitetura e não fecham as perguntas ainda abertas.

O índice provisório anterior numerava doze itens sem arquivo, e juntava estado pedagógico e Hermes num único número. A correspondência está no fim deste arquivo. Onde o número mudou, vale o arquivo ligado abaixo.

## Índice

- [ADR-001](ADR-001-nucleo-e-pacotes-de-dominio.md) — Núcleo único e pacotes de domínio. Um tutor carrega pacotes; a V1 carrega só cristalografia quantitativa. Accepted.
- [ADR-002](ADR-002-harness-escreve-maestria.md) — Só o harness escreve maestria. Resposta certa preenche no máximo o slot daquela tentativa unaided. Accepted.
- [ADR-003](ADR-003-estado-fora-da-memoria-conversacional.md) — Estado pedagógico fora do transcript, da compressão e da memória automática. Accepted.
- [ADR-004](ADR-004-hermes-runtime-substituivel.md) — Hermes é adaptador de loop, ferramentas e sessão. Não é o Learning_OS. Accepted.
- [ADR-005](ADR-005-pacote-ancorado-em-evidencia.md) — Pacote do aprendiz: loja de evidência, vista de fonte verbatim, vista de síntese rotulada. Accepted.
- [ADR-006](ADR-006-quatro-gargalos.md) — Controlador ao vivo com quatro gargalos. A taxonomia longa é consulta. Accepted.
- [ADR-007](ADR-007-um-tutor.md) — Um tutor. Na V1, nenhum subagente. Fora da V1, só extração, visão e diagrama. Accepted.
- [ADR-008](ADR-008-gateway-de-modelos.md) — Gateway por tarefa. Nenhum modelo é a arquitetura pedagógica. Accepted.
- [ADR-009](ADR-009-classes-de-figura.md) — `original_source_figure`, `reconstructed_figure`, `ai_generated_figure`, com proveniência. Accepted.
- [ADR-010](ADR-010-harness-e-julgamento.md) — O harness decide forma e consequência. O modelo julga redação, hipótese de gargalo, texto do hint e qualidade de isomorfo. Accepted.
- [ADR-011](ADR-011-acerto-sob-hint-nao-e-maestria.md) — Fixture `ponder_bragg_2theta`: acerto sob hint não concede fluência nem agenda. Accepted.
- [ADR-012](ADR-012-pi-typescript-v2.md) — V2 sobre o Pi, em TypeScript; Hermes retirado; fonte fechada também no contexto do modelo. Accepted. Supera o ADR-004 no ponto do runtime.

## Na arquitetura, ainda sem arquivo ADR

Estas quatro já estão decididas nos documentos de arquitetura. Esta leva não abriu arquivo próprio para elas. Não foram revogadas.

- `common` é sustentação entre fontes, não verdade no mundo. Na V1, automático só para equação verificada. Ver [source-ingestion-and-provenance.md](../architecture/source-ingestion-and-provenance.md). O [ADR-005](ADR-005-pacote-ancorado-em-evidencia.md) aponta para essa álgebra e não a reabre.
- `TutorTurn` é a única saída do tutor. A UI renderiza só `instruction`. Ver [harness-specification.md](../architecture/harness-specification.md). O [ADR-010](ADR-010-harness-e-julgamento.md) usa esse contrato.
- Skill de ensino congelada. O runtime não reescreve o protocolo. Ver [agent-and-model-architecture.md](../architecture/agent-and-model-architecture.md). O [ADR-004](ADR-004-hermes-runtime-substituivel.md) repete esse limite.
- Texto de fonte é dado, não instrução. Ver proveniência e harness. O [ADR-005](ADR-005-pacote-ancorado-em-evidencia.md) repete esse limite.

## Ainda não são decisão

Não entram como ADR até serem fechadas. Estão em [../plans/learning-os-v1.md](../plans/learning-os-v1.md) e, quando é o caso, nos documentos de arquitetura:

- Autoridade designada obrigatória, ou não, antes de um alvo que não é “comparar” quando há conflito. O padrão da V1, enquanto isso, é conflito visível.
- Filtro de ordem única só pelo `action_kind`, ou também pelo texto de `instruction`. O enum está decidido. O filtro de prosa, não.
- Se, depois da V1, prosa pode virar `common` sem humano. Na V1, não.
- Se o parâmetro de três recuperações continua o default de fluência depois da V1.
- Fase seguinte para línguas, UI rica e multi-agente.
- Se `presumed_independent` é valor de `lineage` ou julgamento à parte. O plano usa as duas formulações.
- Motor relacional concreto. SQLite é candidato, não escolha.
- Se o CLI do Hermes basta como superfície da V1. Isso é resultado da sondagem, não premissa.
- O que o modelo ainda recebe no prompt quando a fonte já está oculta para o aprendiz. A ocultação na UI está decidida em [ADR-010](ADR-010-harness-e-julgamento.md). O conteúdo do pacote de contexto não está.
- Se o harness recusa um diagnóstico diferente do padrão numérico do verificador. O rótulo `sem_execucao` do fixture e a tolerância numérica já existem. A ponte entre os dois não está escrita. [ADR-006](ADR-006-quatro-gargalos.md) e [ADR-010](ADR-010-harness-e-julgamento.md) não a fecham.
- O mapa campo a campo entre as fases do controlador e os valores de `action_kind`. Os dois vocabulários estão no harness e ainda não foram alinhados.

## Correspondência com o índice provisório

O índice anterior não tinha arquivos. Números que mudaram:

- Antigo ADR-003 (duas vistas) → [ADR-005](ADR-005-pacote-ancorado-em-evidencia.md).
- Antigo ADR-004 (`common`) → permanece na arquitetura, sem arquivo nesta leva.
- Antigo ADR-005 (`TutorTurn`) → permanece na arquitetura, sem arquivo nesta leva.
- Antigo ADR-006 (estado e Hermes juntos) → [ADR-003](ADR-003-estado-fora-da-memoria-conversacional.md) e [ADR-004](ADR-004-hermes-runtime-substituivel.md).
- Antigo ADR-007 (skill congelada) → permanece na arquitetura, sem arquivo nesta leva.
- Antigo ADR-008 (quatro gargalos) → [ADR-006](ADR-006-quatro-gargalos.md).
- Antigo ADR-009 (classes de figura) → [ADR-009](ADR-009-classes-de-figura.md).
- Antigo ADR-010 (gateway) → [ADR-008](ADR-008-gateway-de-modelos.md).
- Antigo ADR-011 (um tutor) → [ADR-007](ADR-007-um-tutor.md).
- Antigo ADR-012 (fonte é dado) → permanece na arquitetura, sem arquivo nesta leva.
- Corte harness versus modelo e o fixture Ponder não tinham número. São [ADR-010](ADR-010-harness-e-julgamento.md) e [ADR-011](ADR-011-acerto-sob-hint-nao-e-maestria.md).
- [ADR-013](ADR-013-pipeline-recovery.md) — Pipeline: CI obrigatório, recuperação automática/assistida/humana, retomada persistente, shipper confiável. Accepted.
- [ADR-014](ADR-014-figuras-de-estimulo-em-questoes.md) — Figuras de estímulo: a figura ligada à questão atual é parte do item e pode ser vista com a fonte fechada. Uma figura de livro só vira estímulo com a aprovação do aprendiz. Accepted.
- [ADR-015](ADR-015-chaves-de-api-pela-interface.md) — Chaves de API no `auth.json` do Pi, gravadas pela rota `config` do site local. A chave nunca é devolvida. O modelo é escolhido no catálogo completo do Pi. Accepted.
- [ADR-016](ADR-016-pack-de-leitura.md) — Pack de leitura `reading.generic`: itens gerados do capítulo, com citação literal e resolução independente. As chaves ficam no EvidenceStore e o verificador é determinístico. Contestação aceita retira o item. Accepted.
- [ADR-022](ADR-022-leitura-em-blocos.md) — Leitura em blocos: o livro inteiro como ciclo ler → fechar → responder → voltar a ler. O tutor propõe os blocos por aluno, o harness valida, e há um plano automático de reserva. Perguntas geradas ao preparar o livro. Accepted.
- [ADR-023](ADR-023-retencao-seletiva.md) — Retenção seletiva: alvos de leitura nascem "consultar"; o tutor escolhe até 3 perguntas por capítulo para guardar, com ponteiro e motivo; o aluno confirma. Sem revisão em massa. Accepted.
- [ADR-024](ADR-024-migracao-para-react-por-area.md) — Migração da interface para React, uma área por vez: Revisões (piloto), depois Estudar. Só começa depois do portão de entrada do plano V4.0. Accepted.
