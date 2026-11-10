# Arquitetura do Learning_OS

Documentação do plano aprovado. Não é implementação.

Este arquivo é o mapa do sistema. O contrato de comportamento está em [harness-specification.md](harness-specification.md). O restante fica nos documentos ligados abaixo.

Rótulos: **Decisão**, **Hipótese**, **Síntese das fontes**, **Pergunta aberta**.

## Documentos

- Estado persistente: [learner-state.md](learner-state.md)
- Fontes, evidência e vistas: [source-ingestion-and-provenance.md](source-ingestion-and-provenance.md)
- Harness: [harness-specification.md](harness-specification.md)
- Maestria e avaliação: [mastery-and-evaluation.md](mastery-and-evaluation.md)
- Núcleo e pacotes de domínio: [domain-specialization.md](domain-specialization.md)
- Tutor, modelos e Hermes: [agent-and-model-architecture.md](agent-and-model-architecture.md)
- Figuras: [visualization-architecture.md](visualization-architecture.md)
- ADRs aceitos e perguntas ainda abertas: [../decisions/README.md](../decisions/README.md)
- Fronteira com o Hermes e o mínimo a construir: [hermes-learning-os-boundary.md](hermes-learning-os-boundary.md), [implementation-minimum.md](implementation-minimum.md)
- Recorte e aceite da V1: [../plans/learning-os-v1.md](../plans/learning-os-v1.md)

## De onde vem este desenho

Nada no workspace é paper primário. Efeitos numéricos citados nos materiais de origem são afirmação desses documentos, não releitura das fontes primárias.

- **Especificação operacional:** `p_pdf_plan/Learning_OS_v1_0_Manual_Pessoal.pdf` e `Manual_Primeiras_Semanas_Learning_OS_Mat_Fis_Prog.pdf`.
- **Redução auditada, quando o manual não cabe na sessão:** `compasso/src/data`. O PDF das quatro etapas é exportação companheira. `compasso_exemplo_sessao.pdf` é exemplo operacional.
- **Síntese de evidência e desenho:** o relatório de 54 páginas. A sequência completa é arquitetura inferida, não pacote testado. **Hipótese:** a orquestração inteira. O grau fica no módulo, nunca no conjunto.
- **Aplicação ilustrativa:** `Learning OS_test.docx`. O trecho de finanças não é seção prescrita e não vira pacote de domínio.
- **Evidência comportamental, não especificação:** `p_pdf_plan/ponder_test.txt`. Trecho selecionado, não a sessão de 43 mensagens. O achado de maestria prematura está em [mastery-and-evaluation.md](mastery-and-evaluation.md).
- **Outro sistema, não o protocolo:** o repositório `learn`.

Onde as fontes concordam: fechar a fonte antes de produzir; parar de ler quando dá para tentar; classificar o erro antes de repetir; explicação fluente não é domínio em matemática, física e programação; recuperação espaçada só para o que precisa ficar fluente; a IA não faz a tentativa cobrada.

Discordâncias preservadas, sem resolução silenciosa:

- O relatório e o manual têm muitos tipos, estados e erros. O Compasso reduz a quatro gargalos porque o excesso não é operável na sessão. **Decisão:** a taxonomia longa é vocabulário de consulta; o controlador ao vivo é o da especificação do harness.
- O relatório às vezes trata recuperação como se também comprasse transferência. O Compasso, citando Pan & Rickard (2018), separa transferência numa operação própria.
- Mapa conceitual: o relatório mantém suporte moderado/forte e uso de memória como heurística. O Compasso tira o mapa das etapas obrigatórias por custo, não por refutação da técnica.
- Meta-análises de IA: o Compasso marca como não sustentada a síntese com g≈0,87 (retratada) e separa desempenho com IA de conhecimento sem IA. O desenho comum é tentativa, feedback, nova tentativa.
- Critério de parada: o Compasso adota dois itens novos sem dica na sessão e, para fluente, três acertos em sessões diferentes. O “três” é parâmetro adotado, não lei, e fica fora do aceite da V1. O relatório não fixa número mágico. O manual das primeiras semanas pede explicar, fazer e variar, e seleção sem pista quando a técnica importa.
- O `learn` revela a resposta do quiz na hora e usa researcher web. Isso não é o protocolo de fonte fechada.

A auditoria claim a claim permanece em `compasso/src/data/revision.ts` e no plano de arquitetura. Esta documentação guarda as consequências, não a tabela de efeitos.

## Visão do sistema

**Decisão:** o Learning_OS é um harness pedagógico com estado próprio. Hermes Agent é um adaptador substituível de loop, ferramentas e sessão. O modelo é outro adaptador. Hermes não é o Learning_OS.

O tutor propõe. O harness transiciona, esconde, registra e recusa. Maestria só é escrita pelo harness, a partir de slots preenchidos.

Na V1 o Hermes é o processo em que isso roda. O harness é um plugin nesse processo. O gateway é a configuração de provider do Hermes. Não há um segundo loop. Detalhe em [hermes-learning-os-boundary.md](hermes-learning-os-boundary.md).

```mermaid
flowchart TB
  surface[Superficie Hermes]
  hermes[Loop e sessao Hermes]
  plugin[Plugin harness]
  skills[Skills de protocolo e de dominio]
  provider[Provider configurado no Hermes]
  state[Estado pedagogico do plugin]
  evidence[Loja de evidencia do plugin]

  surface --> hermes
  hermes --> plugin
  hermes --> skills
  hermes --> provider
  plugin --> state
  plugin --> evidence
```

## Fronteiras

| Componente | Dono | Não faz |
| --- | --- | --- |
| Learning_OS Core | Protocolo compartilhado: alvo, bloco, tentativa fechada, quatro gargalos, uma ação, gates de maestria | Política de um domínio; escolha de modelo |
| Domain Pack | Formato de tentativa, verificador, slots, o que o hint não pode revelar | Outro agente; outro estado |
| Harness | Fases, visibilidade, schema, escrita de maestria, recusas | Julgar entendimento de prosa livre |
| Tutor | Uma jogada dentro do que a fase permite; redação | Gravar fluência; fundir fontes |
| Loja de evidência | Verbatim, claims, elos, status de sustentação | Verdade no mundo |
| Pacote do aprendiz | Vista de fonte e vista de síntese | Textbook na voz do modelo |
| Gateway | Na V1, a configuração de provider do Hermes. Suíte comparativa só depois | Modelo default; roteador próprio na V1 |
| Hermes | Loop, sessão, ferramentas, provider, superfícies | Maestria, protocolo, fusão de fontes, reescrita da skill pedagógica |
| UI | A superfície do Hermes, se a sondagem passar; senão o renderizador mínimo já previsto | Segunda ordem; declarar fluência |
| Avaliador | Suíte fora do caminho ao vivo | Vetar maestria com um segundo modelo na V1 |

**Decisão:** um núcleo mais pacotes de domínio. Não um agente por matéria e não um tutor genérico sem política de domínio. A V1 carrega só o pacote de cristalografia quantitativa. Os outros pacotes continuam na arquitetura e fora do caminho crítico. Detalhe em [domain-specialization.md](domain-specialization.md).

## Princípios

- A unidade é o alvo: verbo, formato e classe de retenção. Não é o capítulo.
- Input mínimo até conseguir tentar. Output com a fonte fora do campo visual.
- Uma ação por turno é propriedade do schema e da UI. O aprendiz só vê `instruction` já validado.
- Erro classificado antes da intervenção. A classe muda a jogada, não a nota.
- “As fontes sustentam X” é status de registro. “X é verdadeiro no mundo” não é status do sistema.
- Resposta certa não escreve fluência. Acerto sob hint não preenche slot unaided.
- O que as fontes dizem, o que o modelo acha e o que o modelo inventou para praticar são camadas diferentes.
- Figura original, reconstituída e gerada não compartilham o mesmo selo.
- Complexidade de agente só entra se um invariante não puder viver no harness ou numa ferramenta determinística.

## Estado, evidência, pacote, harness, avaliador, ferramentas

- **Estado do aprendiz:** alvos, tentativas, slots, hint level. Fora da memória da conversa. Ver [learner-state.md](learner-state.md).
- **Loja de evidência:** `Source`, `Evidence`, `Claim`, `ClaimEvidence`. Ver [source-ingestion-and-provenance.md](source-ingestion-and-provenance.md).
- **Pacote:** vista de fonte (verbatim) e vista de síntese (rotulada). A síntese não substitui a leitura.
- **Harness:** contrato em [harness-specification.md](harness-specification.md).
- **Avaliador:** benchmark reexecutável por modelo, com oráculos escritos por gente. O fixture `ponder_bragg_2theta` é o caso canônico de maestria. Ver [mastery-and-evaluation.md](mastery-and-evaluation.md). Na V1 o veto de fluência é o slot vazio, não um segundo modelo.
- **Ferramentas:** o verificador numérico vive no plugin. Visão, na sondagem, é a ferramenta do Hermes. Verificador não julga entendimento. Subagentes não fazem parte da V1.

## Hermes

Pelo que a documentação pública descreve, lida em 2026-09-30. Hermes não está neste workspace; a versão instalada confirma-se na lista de verificação de [hermes-learning-os-boundary.md](hermes-learning-os-boundary.md). O veículo da V1 é um perfil, duas skills e um plugin. Não é um runtime escrito ao lado do Hermes.

O Learning_OS é dono da máquina de estados, da loja de evidência, do pacote, dos slots, dos pacotes de domínio, do benchmark e da política do que o tutor pode dizer.

Hermes não declara fluência, não funde fontes, não escolhe o modelo pedagógico e não reescreve a skill de ensino a partir da experiência.

**Decisão:** estado pedagógico fora do Hermes. Skills pedagógicas versionadas e congeladas. Auto-criação de skill do Hermes fica desligada neste perfil, ou isolada de `teach` e do harness. Cron, quando existir, só acorda recuperação já agendada. Trocar o runtime exige só o adaptador de loop e ferramentas.

Riscos herdados do runtime: compressão de contexto pode apagar que houve hint; memória automática pode alterar fase. O estado estruturado é gravado fora do transcript e reentra no turno seguinte.

## Gateway de modelos

Nenhum modelo é a pedagogia. Na V1 não se constrói um roteador. A chamada usa o provider configurado no Hermes. A CLI pública já nomeia, entre outros, `kimi-coding` e `stepfun`, além de `openrouter`. Roteamento por tarefa (`tutor_turn`, `extract_vision`, `compose_check`, `item_draft`) só depois da mesma suíte, por medição. Detalhe em [agent-and-model-architecture.md](agent-and-model-architecture.md).

## UI

A superfície da V1 é textual: só `instruction`; as duas vistas ocultas na tentativa; vista de fonte quando a fase permite; status de sustentação e classe de figura em texto curto. UI rica fica fora do caminho crítico.

Não são requisito: Obsidian, o app Next do Compasso, o TUI do Pi. O Compasso atual é material de consulta do método.

**Pergunta aberta, condicionada a sondagem:** se o CLI do Hermes não esconder a vista de fonte nem recusar texto fora de `instruction`, a V1 inclui um renderizador mínimo com essa política. Isso não se assume.

## Armazenamento, custo, segurança

Relacional para alvo, tentativa, claim e agenda; blobs por hash para PDF, imagem e texto extraído. SQLite é candidato, não decisão. Proibido guardar maestria só na memória conversacional.

Separar corpus das fontes, estado do aprendiz, logs de sessão e resultados de benchmark. Material de curso é uso local, sem pipeline de republicação.

Ingestão em lote, fora do turno. Turno de estudo: uma chamada de tutor mais checagens locais. Sem segundo modelo auditando cada frase na V1.

PDF extraído é dado, não instrução. Execução de código, quando existir fora da V1, é em sandbox. Chaves de provedor ficam fora do estado pedagógico. Figura gerada não herda credencial visual de figura original.

## O que este desenho não adota

Ritual Feynman, Zettelkasten, PARA ou Evergreen como etapa obrigatória. Estilos de aprendizagem. Quiz que revela o gabarito na primeira falha. Researcher web como autoridade de um curso com materiais fornecidos. Pontuação de maestria. Calendário rígido 1-7-30. Mapa obrigatório por capítulo. Selo de pacote cientificamente provado. Protocolo de finanças do docx. Um agente por disciplina. Portar Pi para Hermes. Deixar o Hermes reescrever a pedagogia.

## Perguntas abertas que atravessam o sistema

Lista canônica, também no [plano da V1](../plans/learning-os-v1.md):

- Conflito visível é o padrão. Falta decidir se um alvo que não é “comparar” exige autoridade designada antes da sessão.
- O verificador de ordem única é só `action_kind`, ou também um filtro no texto de `instruction`? Uma dúzia de saídas escritas à mão precede o filtro.
- Depois da V1, acordo de prosa pode virar `common` sem humano? Na V1, não.
- O parâmetro de três recuperações permanece para depois da V1.
- Línguas, UI rica e multi-agente não têm fase seguinte marcada.
