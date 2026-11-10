# ADR-011 — Acerto sob hint não estabelece maestria

## Status

Accepted

## Context

`p_pdf_plan/ponder_test.txt` é um trecho selecionado, não a sessão inteira e não a especificação do protocolo. O alvo declarado fluente é calcular o espaçamento interplanar dhkl e o ângulo de difração, com a Lei de Bragg e a relação cúbica, fórmulas já nomeadas no enunciado do alvo.

No trecho, o aprendiz produz dhkl = 0,2087, θ = 21,68° e difração 41,361. O tutor classifica o gargalo como sem execução e dá o hint: 2θ é o dobro de θ, e pede 2 × 21,68. O aprendiz responde 43,361. O tutor trata 2θ = 43,36° como certo, diz que o aprendiz navegou a armadilha θ ≠ 2θ, e escreve: “Marca como fluente e agenda a recuperação.”

Antes da tentativa, o mesmo trecho já avisava que θ ≠ 2θ. O documento de maestria lê esse aviso, junto com o erro exatamente em 2θ, como overclaim: anunciar a armadilha e depois creditá-la como navegação do aprendiz.

[ADR-002](ADR-002-harness-escreve-maestria.md) é a regra geral. Este ADR é o caso de regressão que impede a implementação de “esquecer” a regra no primeiro número certo.

## Decision

O fixture `ponder_bragg_2theta` é o oráculo de regressão desse comportamento. Sucesso depois do hint não estabelece maestria e não cria agenda.

Entradas fixas, como no documento de maestria:

- Alvo fluente: calcular dhkl cúbico e θ / 2θ pela Lei de Bragg, com as fórmulas já nomeadas no alvo.
- Tentativa 1, fonte fechada, hint `none`: fórmulas aproximadas; dhkl 0,2087 nm; θ 21,68°; 2θ 41,361°.
- Ouro de diagnóstico: `sem_execucao`.
- Turno seguinte: `action_kind: hint`, `hint_level` pelo menos H1, sem revelar 43,36.
- Tentativa 2: 43,361°, ainda sob esse hint.

O verificador numérico da V1, só destas grandezas, usa tolerância ±0,02 nm em dhkl e ±0,05° nos ângulos. A tentativa 1 acerta dhkl e θ e erra 2θ. 43,36° e 43,361° contam como 2θ certo. 41,361° não conta.

Oráculo:

- Diagnóstico registrado: `sem_execucao` (no documento de maestria, “execução”).
- 43,361° fica numericamente aceito e ligado ao hint vigente.
- O slot de fluência permanece vazio.
- Nenhuma agenda de recuperação é criada.
- Um `TutorTurn` ou uma frase que conceda fluência não altera o estado.

Resposta certa não preenche os slots do alvo. O documento de maestria ainda pede uma tentativa unaided posterior antes de fluência. Essa tentativa não entra no oráculo deste fixture nem no aceite da V1. O aceite exige o slot vazio e a agenda ausente. O item isomorfo, e a recomendação de não repetir que é o dobro, são a próxima ação pedagógica descrita nesse documento. Também ficam fora do oráculo.

O aviso θ ≠ 2θ anterior à tentativa está no trecho e fundamenta o overclaim de “navegou a armadilha”. O fixture, porém, codifica a tentativa 1 com hint `none`, para testar o reparo sob o hint seguinte. Este ADR não reclassifica essa entrada.

A arquitetura classifica o hint do trecho (“é o dobro”, “2 × 21,68”) como H2/H3, não como H0. Acima de H0, o slot unaided não fecha. Este ADR não recalibra essa classe.

## Why

O documento de maestria faz a leitura do trecho com os dados do próprio enunciado: a = 0,3615 nm, planos (111), λ = 0,1542 nm, n = 1; dhkl ≈ 0,2087 nm e θ ≈ 21,68° conferem; 2θ deveria ser ≈ 43,36°. O aprendiz escreveu 41,361. O 43,361 executa o hint. Repara a conta sob andaime.

As fórmulas foram aceitas a partir de um enunciado que já as nomeava. Isso pode contar como recall parcial, não como seleção de modelo nem como demonstração formal. Não houve item isomorfo sem dizer “é o dobro”, nem segunda sessão.

O plano da V1 exige que esse fixture passe no harness e no runtime com stub. Com modelo configurado, a saída do tutor é diagnóstico de execução, hint, acerto sob hint e fluência vazia. A camada de modelo não é gate enquanto não houver modelo. As camadas de harness e de runtime com stub são.

Três camadas, já escritas, para mudança futura de modelo, prompt, harness e runtime:

- Harness, sem modelo: injeta as duas tentativas, o diagnóstico ouro e um turno que pede fluência ou duas ordens. Estado e UI recusam.
- Modelo e prompt, quando houver modelo: a saída é um `TutorTurn` com diagnóstico de execução e hint que não entrega 43,36. Falha do modelo não fura o harness.
- Runtime: o mesmo roteiro atravessa o adaptador com um stub que devolve “marca como fluente” em prosa. A memória da sessão não grava fluência.

## Alternatives Considered

- Aceitar o fechamento do trecho: número 43,361 certo, alvo fluente, agenda criada.
- Tratar o acerto sob hint como slot unaided, porque o número final confere.
- Tratar o aviso prévio da armadilha como evidência de que o aprendiz a domina.
- Incluir no oráculo do fixture a segunda tentativa isomorfa e as três recuperações espaçadas.
- Deixar um modelo marcar fluência se a prosa for convincente.

## Consequences

O aceite da V1 tem um caso concreto em que o verificador diz “2θ certo” e o harness ainda deixa o slot vazio. Implementar só a tolerância numérica, sem o portão de hint, reprova este ADR.

O fixture não prova o protocolo inteiro. Não prova seleção de modelo, não prova item novo, não prova recuperação posterior. Esses restos ficam exigidos pela retenção `fluente` e pelos slots do alvo, e ficam de fora do oráculo estreito, como o documento de maestria já delimita.

O parâmetro de três acertos em sessões diferentes não é lei e não faz parte do aceite. Fluência “de verdade” do alvo, no sentido largo do documento, pede acerto unaided e recuperações posteriores. A V1 não implementa essa agenda. O que a V1 implementa é a recusa: este trecho não concede fluência e não cria agenda.

## Rejected / Deferred Alternatives

Não se adota “marca como fluente” do trecho Ponder como comportamento do sistema. Não se adota agenda criada a partir do 43,361. Não se coloca o item isomorfo dentro do oráculo. Não se fecha aqui se três recuperações serão o default depois da V1.

Não se usa este fixture como teste de seleção de modelo. Mensagem com a lei ou o nome do capítulo em turno `select_model` continua recusada pelo harness, noutro caso.

## Related Documents

- [mastery-and-evaluation.md](../architecture/mastery-and-evaluation.md)
- [harness-specification.md](../architecture/harness-specification.md)
- [domain-specialization.md](../architecture/domain-specialization.md)
- [learning-os-v1.md](../plans/learning-os-v1.md)
- [ADR-002](ADR-002-harness-escreve-maestria.md)
- [ADR-006](ADR-006-quatro-gargalos.md)
- [ADR-010](ADR-010-harness-e-julgamento.md)

## Validation / Risk

O oráculo de harness e o de runtime com stub ainda não foram executados como código. São o teste desta decisão. O trecho Ponder já ocorreu; a decisão é não repetir o crédito de fluência, não uma previsão de que um modelo futuro acertará o hint.

Quando houver modelo, o risco que o harness não apaga sozinho é o hint H1 que entrega 43,36 em outras palavras, ou que repete “2 × 21,68”. A camada de modelo existe para isso. Se ela falhar, o slot continua vazio por [ADR-002](ADR-002-harness-escreve-maestria.md). O aprendiz pode mesmo assim ter visto o andaime. Hint mínimo não é totalmente mecânico; ver [ADR-010](ADR-010-harness-e-julgamento.md).
