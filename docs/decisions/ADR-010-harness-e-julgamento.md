# ADR-010 — Harness determinístico e julgamento do modelo

## Status

Accepted

## Context

O tutor é um modelo. Modelo erra de forma que prompt não segura sozinho: duas ordens no mesmo turno, solução cedo, “marca como fluente”, fonte ainda visível na tentativa, elo de evidência sem âncora. O trecho Ponder mostra o caso de fluência narrada. O `learn` mostra o caso de gabarito imediato.

Ao mesmo tempo, há julgamentos que um schema não faz: redigir a pergunta, hipotetizar o gargalo quando o verificador não classifica, escrever o hint dentro do nível autorizado, julgar a qualidade de um item isomorfo.

Se tudo for regra, o tutor não tem o que dizer. Se tudo for modelo, o harness não existe.

## Decision

O harness decide forma e consequência. O modelo julga conteúdo dentro do que a fase já autorizou. Prompt não substitui as regras do harness.

É determinístico, e é o harness quem aplica:

- schema do `TutorTurn` e uma ação por turno no objeto
- visibilidade da fonte e das duas vistas, sobrescrevendo `source_visibility` quando divergir da fase
- transição de fase e recusa de transição proibida
- âncora contida no verbatim
- `hidden_cues` na mensagem visível de `select_model`
- se o `hint_level` permite preencher slot unaided
- se o verificador do domínio aceitou o número ou o teste
- se `common` cumpre os critérios já escritos na proveniência
- se a agenda pode ser criada

O modelo julga, e só isso: redação da pergunta, hipótese de gargalo, texto do hint dentro do nível autorizado, qualidade de um isomorfo.

O harness não interpreta resposta livre, exceto via verificador do domínio. Na V1 esse verificador é a tolerância numérica de dhkl, θ e 2θ descrita no documento de maestria. Quem esconde a fonte do aprendiz é o harness e a UI, não um pedido para o modelo “não olhar”.

Política de saída inválida, já escrita no harness: objeto inválido não é mostrado, e há uma regeneração com o erro de validação. Para duas ordens, a segunda falha substitui `instruction` pelo template canônico daquele `action_kind`. Para vazamento, solução cedo ou prosa de fluência, a repetição encerra a sessão. O estado da tentativa não é reescrito pela falha. O aprendiz não vê o turno descartado.

Na V1 o verificador numérico é ferramenta da ingestão e do harness. Não é um agente e não julga entendimento. Ver [ADR-007](ADR-007-um-tutor.md).

## Why

A seção “Determinístico e julgamento do modelo” de [harness-specification.md](../architecture/harness-specification.md) já faz esse corte. O mapa diz que o tutor propõe e o harness transiciona, esconde, registra e recusa. Uma ação por turno é propriedade do schema e da UI: o aprendiz só vê `instruction` já validado.

A escada `H0`–`H4` e `reveal` é parâmetro de política do harness, não um achado de que a escada inteira foi testada como pacote. O Compasso, em `compasso/src/data/ia.ts`, escreve a escada até H3. A arquitetura do Learning_OS estende o parâmetro a H4 e `reveal`. Este ADR registra o parâmetro já adotado; não afirma que H4 foi medido.

Minimalidade do hint não é totalmente decidível por regex. Mitigação mecânica parcial: `hidden_cues` e o verificador do domínio. O resto é item de benchmark, não portão que o schema finja resolver.

No pacote de cristalografia, o verificador decide se dhkl, θ e 2θ caem na tolerância. O documento de maestria fixa o ouro de diagnóstico do fixture como `sem_execucao`. Esse rótulo é entrada do teste de harness e saída esperada da camada de modelo. Este ADR não cria a regra, ainda ausente, de o harness trocar a hipótese de gargalo pelo padrão numérico.

## Alternatives Considered

- Confiar no prompt para esconder a fonte, impedir duas ordens e impedir fluência em prosa.
- Um segundo modelo no caminho ao vivo, vetando cada frase e a maestria.
- Tratar minimalidade de hint como propriedade decidível por regex.
- Deixar o modelo declarar a transição de fase e a escrita do slot.
- Trazer para a V1 o filtro de prosa que detecta dois imperativos dentro de uma única `instruction`.

## Consequences

Dá para testar o harness sem LLM, injetando objetos de turno. Dá para trocar o modelo sem reescrever o portão. Falha do modelo continua visível como regressão de prompt ou de modelo e para no harness.

O custo é uma classe de erros que o harness não vê. Um hint rotulado `H1` pode conter a resposta em outras palavras, sem casar `hidden_cues`. Isso não preenche slot se o nível declarado for maior que `H0`, mas o aprendiz ainda pode ter recebido andaime demais. Esse resíduo é avaliação de modelo, não falsa precisão do schema.

O diagrama do mapa ainda desenha uma seta do tutor para ferramentas. Os documentos de harness e de agentes colocam o verificador numérico da V1 no harness. Este ADR segue esses dois documentos. A seta do diagrama não autoriza o tutor a ser o escritor da checagem nem o escritor do slot.

## Rejected / Deferred Alternatives

Não se adota obediência do modelo como mecanismo de fonte fechada, de schema ou de maestria. Não se adota segundo modelo como veto da V1. Não se afirma que regex decide hint mínimo.

Fica adiado, e é pergunta aberta do plano da V1: se o verificador de ordem única olha só o `action_kind` ou também o texto de `instruction`. O enum já está decidido. O filtro de prosa não está. Uma dúzia de saídas escritas à mão precede esse filtro. Este ADR não o promove a regra aceita.

Também fica fora desta decisão o conteúdo exato do pacote de contexto que o modelo recebe quando a fonte está fechada para o aprendiz. Está decidido que a UI e o harness escondem as vistas. Não está decidido, nos documentos atuais, o que ainda entra no prompt do tutor nesse turno.

## Related Documents

- [harness-specification.md](../architecture/harness-specification.md)
- [agent-and-model-architecture.md](../architecture/agent-and-model-architecture.md)
- [mastery-and-evaluation.md](../architecture/mastery-and-evaluation.md)
- [learning-os-architecture.md](../architecture/learning-os-architecture.md)
- [ADR-002](ADR-002-harness-escreve-maestria.md)
- [ADR-005](ADR-005-pacote-ancorado-em-evidencia.md)
- [ADR-007](ADR-007-um-tutor.md)
- [ADR-011](ADR-011-acerto-sob-hint-nao-e-maestria.md)

## Validation / Risk

Testes sem modelo cobrem schema, visibilidade, slot sob hint, `hidden_cues`, âncora e `common` inválido. Não cobrem se o texto do hint era mínimo.

O filtro de prosa e o conteúdo do prompt com fonte fechada são os dois pontos em que um implementador ainda teria de escolher. Estão registrados como adiados de propósito. Não fazem parte do contrato aceito deste ADR.
