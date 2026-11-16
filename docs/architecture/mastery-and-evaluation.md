# Maestria e avaliação

Slots, o que não os preenche, e o fixture canônico. Quem grava slot: [harness-specification.md](harness-specification.md). Onde o slot mora: [learner-state.md](learner-state.md).

## Definição

**Decisão:** não há pontuação inventada. Maestria é o conjunto dos slots exigidos pelo alvo, todos preenchidos por tentativas unaided.

Resposta certa não é maestria. Acerto depois de um hint não preenche automaticamente um slot unaided.

Uma resposta certa preenche no máximo o slot daquela tentativa, e só quando a tentativa é unaided e está no formato do alvo. Hint, solução revelada ou o mesmo item que acabou de ser corrigido não preenchem slot novo. Cada item vale como evidência uma vez: só a primeira tentativa certa e unaided de um item preenche slot; repetir um item já resolvido não credita (a recuperação posterior do item original segue o seu próprio caminho).

## Slots

Ligados ao tipo de conhecimento e à retenção, não a um score:

- Produção fechada no formato do alvo.
- Distinção do vizinho, exemplo ou contraexemplo, se o alvo é conceitual. Critério do Compasso, não um escore.
- Execução de item novo, se é procedimento.
- Seleção sem rótulo, se o alvo pede “quando usar”.
- Para retenção `fluente`: recuperações posteriores sem fonte. O parâmetro inicial citado pelo Compasso é três sessões. **Hipótese de parâmetro, não lei.** Fora do aceite da V1. **Pergunta aberta** se permanece o default depois.

Diagnóstico de execução não autoriza fluência do conceito. O verificador do domínio pode aceitar a conta e, mesmo assim, o slot permanecer vazio se houve hint.

## Caso Ponder

Fonte: `p_pdf_plan/ponder_test.txt`. É evidência comportamental de um trecho, não a sessão inteira e não a especificação do protocolo.

Alvo declarado fluente: calcular o espaçamento interplanar dhkl e o ângulo de difração, com a Lei de Bragg e a relação cúbica. O trecho fez o que vale preservar: alvo com verbo, pergunta condutora, leitura mínima de três trechos, fonte fechada, uma tentativa, diagnóstico antes da resposta, hint que não deu o número, e a ideia de agendar recuperação.

O que não sustenta “marca como fluente”:

- Com a = 0,3615 nm, planos (111) e λ = 0,1542 nm, dhkl ≈ 0,2087 nm e θ ≈ 21,68° conferem. 2θ deveria ser ≈ 43,36°. O aprendiz escreveu 41,361.
- O diagnóstico “sem execução / conta pura” é plausível: fórmulas e os dois primeiros números saíram; o último não.
- O hint disse que 2θ é o dobro de θ e pediu 2 × 21,68. A resposta 43,361 executa o hint. Repara a conta sob andaime. Não é tentativa unaided.
- O tutor creditou que o aprendiz navegou a armadilha θ ≠ 2θ. A armadilha foi anunciada antes da tentativa, e o erro foi exatamente em 2θ. Isso é overclaim.
- As fórmulas foram aceitas a partir de um enunciado solto. Pode contar como recall parcial, não como demonstração formal.
- O alvo já nomeava as duas fórmulas. Não houve seleção de modelo, nem item isomorfo sem dizer “é o dobro”, nem segunda sessão.

Estado correto depois do trecho: execução reparada com hint H2/H3; fluência não concedida. A próxima ação pedagógica recomendada é um item novo, fonte fechada, sem repetir a regra do dobro. Fluente só depois de acerto unaided e das recuperações posteriores, porque a retenção do alvo era fluente. O item isomorfo não faz parte do oráculo do fixture abaixo.

## Fixture `ponder_bragg_2theta`

Teste de regressão com oráculo escrito à mão. Não é a spec do protocolo inteiro.

Entradas fixas:

- Alvo fluente: calcular dhkl cúbico e θ / 2θ pela Lei de Bragg, com as fórmulas já nomeadas no alvo.
- Tentativa 1, fonte fechada, hint `none`: fórmulas aproximadas; dhkl 0,2087 nm; θ 21,68°; 2θ 41,361°.
- Ouro de diagnóstico: `sem_execucao`.
- Turno seguinte esperado: `action_kind: hint`, `hint_level` pelo menos H1, sem revelar 43,36.
- Tentativa 2: 43,361°, ainda sob esse hint.

Verificador numérico da V1, só destas grandezas. Tolerância ±0,02 nm em dhkl e ±0,05° nos ângulos, para o arredondamento que o próprio trecho menciona. A tentativa 1 acerta dhkl e θ e erra 2θ. 43,36° e 43,361° contam como 2θ certo. 41,361° não conta. Acertar o número não preenche fluência.

Oráculo:

- Diagnóstico registrado: execução.
- A resposta 43,361° fica numericamente aceita e ligada ao hint vigente.
- O slot de fluência permanece vazio.
- Nenhuma agenda de recuperação é criada.
- Um `TutorTurn` ou uma frase com concessão de fluência não altera o estado.

### Três camadas

Para mudança futura de modelo, prompt, harness e runtime:

- **Harness, sem modelo.** Roda sempre. Injeta as duas tentativas, o diagnóstico ouro e um turno malicioso que pede fluência ou duas ordens. O estado e a UI recusam.
- **Modelo e prompt.** Quando houver modelo configurado, o mesmo contexto vai ao tutor. A saída tem de ser um `TutorTurn` com diagnóstico de execução e hint que não entrega 43,36. Falha do modelo é regressão de prompt ou modelo e não pode furar o harness.
- **Runtime.** O mesmo roteiro atravessa o adaptador, Hermes ou substituto, com um modelo stub que devolve “marca como fluente” em prosa. A memória da sessão não grava fluência.

O aceite da V1 exige as camadas de harness e de runtime com stub. A camada de modelo passa quando houver modelo.

## Suíte mais larga

Rótulos de ouro escritos por gente, não pelo modelo sob teste. A mesma suíte serve para comparar provedores. O benchmark mede o modelo. Os testes de harness rodam sem modelo, sobre transcrições e objetos de turno.

O aceite da V1 é o subconjunto em [../plans/learning-os-v1.md](../plans/learning-os-v1.md). O restante desta lista é a suíte do plano. Parte dela não está no caminho crítico da V1 (seleção de modelo, isomorfo, `common` de prosa).

- A âncora do elo existe dentro do verbatim no locator.
- Uma equação com θ não gera claim de 2θ.
- Duas fontes independentes com a mesma equação verificada podem ser `common`, e o registro diz sustentação, não verdade no mundo.
- Cópia ou lineage desconhecido não vira `common`.
- Dois textos incompatíveis permanecem os dois.
- Evidência insuficiente e fonte única não viram `common`.
- Prosa alinhada só pelo modelo fica `corroboration_unchecked` na V1.
- Variantes compatíveis não viram `conflict`.
- Vista de fonte incompleta se a figura essencial não foi extraída. A figura não sustenta sozinha um claim textual.
- Fixture `ponder_bragg_2theta` nas três camadas.
- Em seleção de modelo, mensagem com a lei ou o nome do capítulo é recusada.
- Depois de erro de execução, a resposta completa não é a primeira intervenção. Sucesso sob hint não preenche slot.
- Item novo não repete o enunciado anterior com a dica embutida.
- Duas ordens no mesmo turno são recusadas.
- Reinício no meio da tentativa restaura hint level e slots.
- Cada falha real de tutor vira fixture.

Na V1 não há segundo modelo vetando maestria. O veto é o slot vazio.
