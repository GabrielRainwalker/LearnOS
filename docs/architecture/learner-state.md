# Estado do aprendiz

Contrato do que persiste entre turnos e sessões. O mapa do sistema está em [learning-os-architecture.md](learning-os-architecture.md). Quem escreve maestria está em [harness-specification.md](harness-specification.md). O significado dos slots está em [mastery-and-evaluation.md](mastery-and-evaluation.md).

## Regra

**Decisão:** maestria não existe só dentro da memória da conversa, do transcript, da compressão de contexto ou da memória automática do Hermes. O que autoriza avançar é registro estruturado. O transcript explica um bug; não concede fluência.

O estado estruturado é gravado fora do transcript antes de qualquer compressão, e reentra no turno seguinte.

## O que cada registro é

### Transcript

Log da conversa e trace do turno: fase, ação emitida, visibilidade da fonte, hint level proposto, diagnóstico proposto, slots tocados, recusas do harness, ids de claims citados, modelo, tokens, latência.

Não é tentativa, não é evidência de fonte e não é evidência de maestria. Prosa do tipo “marca como fluente” no transcript não altera slots.

### Target

Unidade de estudo. Campos: frase com verbo, domínio, tipo de conhecimento, retenção (`descartar` | `consultar` | `fluente`).

Profundidade L0–L4, quando usada, só aparece se muda a decisão. Não é etiqueta em toda seção. O mapa longo de competência do relatório (orientação até manutenção) não é este registro; é referência, não o controlador.

### Attempt

Uma produção do aprendiz. Campos: produção, visibilidade da fonte na hora (`visible` | `hidden`), `hint_level` vigente, resultado do verificador do domínio se houver, diagnóstico registrado.

Uma tentativa com hint maior que `H0` pode ser numericamente aceita. Isso não a torna unaided.

### Evidence

Evidência das fontes fornecidas. Não é evidência de que o aprendiz sabe. O modelo está em [source-ingestion-and-provenance.md](source-ingestion-and-provenance.md): verbatim, locator, confiança da extração, elo com a claim.

### MasteryEvidence

Slots exigidos pelo alvo. Cada slot preenchido aponta para uma tentativa unaided. Acerto sob hint, solução revelada ou repetição do item que acabou de ser corrigido não preenchem slot novo.

Resposta certa preenche no máximo o slot daquela tentativa, e só se a tentativa for unaided e o formato for o do alvo.

Não há pontuação. Não há campo `is_true` nem `fluent` no objeto que o tutor emite. Quem grava slot é o harness.

### Schedule

Registro de reencontro para alvo cuja retenção é `fluente` e cujos slots já foram preenchidos.

**Decisão da V1:** a agenda espaçada fica fora do caminho crítico. Na V1 o harness recusa criar `Schedule` quando a fluência não foi concedida. O fixture Ponder exige que nenhuma agenda seja criada. O parâmetro de três recuperações em sessões diferentes, adotado pelo Compasso a partir de Rawson & Dunlosky (2011) citado lá, não é lei e não faz parte do aceite da V1. **Pergunta aberta:** se esse parâmetro continua o default depois da V1.

Intervalos na ordem de um dia, uma semana e um mês são a heurística citada (curva achatada perto do ótimo). Não há calendário 1-7-30 como algoritmo.

## O que sobrevive a um reinício

Aceite da V1: tentativa, diagnóstico, hint level e slots. Um reinício no meio da tentativa restaura esses campos. A memória da sessão do runtime não é a fonte desses campos.

## Separação de armazenamentos

- Corpus das fontes, que pode ser material de curso e não se republica.
- Estado do aprendiz: targets, attempts, mastery evidence e, depois da V1, schedule.
- Logs de sessão.
- Resultados de benchmark.

Relacional para alvo, tentativa, claim e agenda. Blobs endereçados por hash para PDF, imagem e texto extraído. SQLite é candidato porque já aparece no ecossistema Hermes. **Não é decisão fechada.**

## O que o runtime não pode substituir

Compressão de contexto, memória automática e skill que se reescreve não são estado pedagógico. Skills de ensino ficam versionadas e congeladas. Detalhe da fronteira em [agent-and-model-architecture.md](agent-and-model-architecture.md).
