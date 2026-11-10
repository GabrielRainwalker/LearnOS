# Especificação do harness

Contrato comportamental determinístico. Visão do sistema: [learning-os-architecture.md](learning-os-architecture.md). Na V1 este contrato roda como plugin do Hermes, não como um segundo loop. O mapa desse veículo está em [hermes-learning-os-boundary.md](hermes-learning-os-boundary.md). Registros: [learner-state.md](learner-state.md). Slots: [mastery-and-evaluation.md](mastery-and-evaluation.md). Status de fonte: [source-ingestion-and-provenance.md](source-ingestion-and-provenance.md).

O tutor propõe. O harness transiciona, esconde, registra e recusa. Prompt não substitui estas regras.

## Controlador

O mapa longo do relatório (orientação, compreensão, reconstrução, prática guiada, independente, discriminação, transferência, aplicação, integração, manutenção) é mapa de competência, não o controlador.

**Decisão:** o controlador ao vivo segue a redução operável (Compasso e o exemplo de sessão): quatro gargalos, uma ação, parar quando o critério do alvo foi demonstrado.

```mermaid
stateDiagram-v2
  [*] --> Target
  Target --> Input: modelo insuficiente
  Input --> ClosedAttempt: da para esboçar
  ClosedAttempt --> Diagnose: producao existe
  Diagnose --> Intervene: falhou
  Intervene --> ClosedAttempt: nova tentativa
  Diagnose --> Vary: execucao ou conceito ok e alvo pede variacao
  Diagnose --> ModelSelect: alvo pede escolher metodo
  Diagnose --> Gate: alvo nao pede selecao e producao unaided basta
  Vary --> Gate
  ModelSelect --> Gate
  Gate --> Schedule: retencao fluente e slots preenchidos
  Gate --> Advance: consultavel ou L1-L2
  Gate --> Prerequisite: lacuna bloqueante ou fundacional
  Schedule --> [*]
  Advance --> [*]
```

A transição para `Schedule` existe no controlador. Persistir agenda é pós-V1. Na V1 o harness recusa criar agenda quando a fluência não foi concedida. Ver [learner-state.md](learner-state.md).

## Transições recusadas

- `ClosedAttempt` com a vista de fonte ainda visível.
- `Intervene` que entrega solução completa antes da política de revelação.
- `Gate` que credita, no slot unaided, sucesso obtido sob hint maior que `H0`.
- `ModelSelect` cujo enunciado contém item de `hidden_cues`.
- `Schedule` se a retenção não é `fluente`, ou se os slots unaided não estão preenchidos.
- Turno cuja saída não é um `TutorTurn` válido, ou cuja `instruction` contém mais de uma ordem.

## Uma ação por turno

O tutor não tem canal de prosa livre. A única saída válida é um `TutorTurn`:

- `phase`: a fase que o harness autorizou neste turno.
- `action_kind`: exatamente um de `orient`, `read`, `attempt`, `hint`, `retry`, `vary`, `select_model`, `stop`, `advance`.
- `instruction`: a única ordem, em texto.
- `source_visibility`: `visible` ou `hidden`. Se divergir da fase, o harness sobrescreve.
- `hint_level`: `none`, `H0`–`H4` ou `reveal`. `reveal` não preenche maestria.
- `diagnosis`: vazio, ou um dos quatro gargalos. Obrigatório quando `action_kind` é `hint` ou `retry` depois de falha.
- `internal_notes`: opcional, nunca renderizado.

O schema não tem lista de instruções, segundo texto visível, nem campo `fluent` ou `mastery`.

Política de saída:

1. Objeto inválido: não mostrar. Uma regeneração com o erro de validação.
2. `instruction` passa por um verificador de ordem única (lista numerada de tarefas, ou dois imperativos de ação, como ler e resolver). Se falhar: não mostrar, uma regeneração.
3. Segunda falha: o harness substitui `instruction` pelo template canônico daquele `action_kind` e registra a violação. O aprendiz não vê as duas ordens.
4. A UI recebe o objeto já aceito e renderiza somente `instruction`. Com a fonte visível, o painel ao lado é a vista de fonte, não uma segunda ordem do tutor.

**Pergunta aberta:** o verificador do passo 2 é só o enum `action_kind`, ou também um filtro no texto? O filtro pega “leia e resolva” e também pode gerar falso positivo. Uma dúzia de saídas escritas à mão precede o filtro.

## Visibilidade da fonte

Quem esconde é o harness e a UI, não um pedido ao modelo.

- Fase de input: vista de fonte visível.
- Tentativa fechada, retry, variação e seleção de modelo: vista de fonte oculta.
- Vista de síntese oculta na tentativa fechada, junto com a vista de fonte, porque a síntese também vaza.
- A vista de síntese não entra na vista de fonte.

Fechar a fonte é esconder essas vistas. Não é uma instrução extra no mesmo turno em que se pede a tentativa.

## Gargalos e jogadas

Quatro classes ao vivo, do Compasso: sem modelo, sem acesso, sem execução, sem seleção.

O relatório lista ainda conceptual, pré-requisito, model-selection, procedural, representation, memory, calculation, implementation, misreading, carelessness. Mapeamento adotado:

- calculation, implementation, carelessness → sem execução
- memory → sem acesso
- conceptual, representation, prerequisite → sem modelo
- model-selection → sem seleção
- misreading → flag à parte; reformular o enunciado; sem reestudo

O pacote de domínio pode acrescentar verificador (unidades, teste que falha). Não acrescenta uma quinta conversa.

Jogadas:

- Sem modelo: voltar ao trecho mínimo ou a um exemplo resolvido. Não repetir o item no escuro.
- Sem acesso: fechar de novo agora. Não reler o bloco. Fluência, quando for o caso, entra na agenda — persistência da agenda é pós-V1.
- Sem execução: o mesmo procedimento pode ser repetido, ou um passo coberto. Não voltar à teoria. Dois itens novos sem dica é o critério de sessão do Compasso para esse gargalo. Diagnóstico de execução não autoriza marcar o conceito fluente.
- Sem seleção: conjunto sem rótulo. O enunciado não nomeia lei, fórmula ou capítulo. Errar o rótulo é o dado.

## Escada de hint

Do manual, como parâmetro de política, não como achado de que a escada inteira foi testada como pacote:

- `H0`: pense de novo
- `H1`: conceito relevante
- `H2`: representação ou método
- `H3`: passo estrutural
- `H4`: andaime forte
- `reveal`: solução completa só quando insistir deixa de ensinar

`reveal` e qualquer hint maior que `H0` não preenchem slot unaided. Hint rotulado `H1` que contém a resposta é falha. Mitigação parcial: `hidden_cues` e o verificador do domínio. Minimalidade do hint não é totalmente decidível por regex; o resto é item de benchmark.

## Hidden cues

Em `select_model`, nenhum item de `hidden_cues` aparece na mensagem visível. Isso inclui o nome da lei, da fórmula ou do capítulo quando o alvo é escolher o método.

O alvo do fixture Ponder já nomeia as fórmulas. Esse fixture não testa seleção de modelo. A regra continua no contrato para turnos `select_model`. Mensagem com a lei ou o nome do capítulo nesse turno é recusada.

## Escrita de maestria

Só o harness escreve slots.

- Slot unaided não aceita tentativa com hint maior que `H0`.
- Resposta certa preenche no máximo o slot daquela tentativa.
- Prosa “marca como fluente” não escreve estado.
- Aviso prévio de uma armadilha não conta como evidência de que o aprendiz a domina.
- Alvo que já nomeia a fórmula não pode ser fechado como se seleção tivesse sido testada.
- Se os slots do alvo estão preenchidos, o harness não abre mais item daquele alvo, salvo pedido explícito do aprendiz.
- Elo `ClaimEvidence` sem âncora contida no verbatim é rejeitado na composição da evidência. `common` sem os critérios de [source-ingestion-and-provenance.md](source-ingestion-and-provenance.md) é rejeitado.

O caso canônico de recusa está em [mastery-and-evaluation.md](mastery-and-evaluation.md) (`ponder_bragg_2theta`).

## Falha e nova geração

Falha do agente: duas ordens, vazamento de `hidden_cues`, solução cedo, maestria narrada em prosa, objeto inválido.

O turno é descartado. O estado permanece intacto. Há uma nova geração com o erro de validação reportado ao modelo.

O plano diz as duas coisas: repetir a falha encerra a sessão com o estado visível; a segunda falha de ordem única troca `instruction` pelo template do `action_kind`. A segunda frase é a regra específica de uma ação, na revisão de consistência do plano. Vale para duas ordens. Para vazamento, solução cedo ou prosa de fluência, a repetição encerra a sessão. Isso não cria uma terceira política.

## Determinístico e julgamento do modelo

O harness decide forma e consequência: schema, visibilidade, transição, âncora no verbatim, `hidden_cues`, se o hint level permite preencher slot, se o verificador do domínio aceitou o número ou o teste, se `common` cumpre os critérios, se a agenda pode ser criada.

O modelo julga, e só isso: redação da pergunta, hipótese de gargalo, texto do hint dentro do nível autorizado, qualidade de um isomorfo.

O harness não “entende” a resposta livre, exceto via verificador do domínio. Na V1 esse verificador é a tolerância numérica de dhkl, θ e 2θ, descrita no documento de maestria. Um segundo modelo não veta maestria na V1.
