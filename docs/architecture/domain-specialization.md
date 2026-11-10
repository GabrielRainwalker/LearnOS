# Núcleo e pacotes de domínio

O que é compartilhado e o que muda por matéria. Mapa: [learning-os-architecture.md](learning-os-architecture.md). Contrato de sessão: [harness-specification.md](harness-specification.md). Recorte da V1: [../plans/learning-os-v1.md](../plans/learning-os-v1.md).

## Decisão

Um Learning_OS Core e Domain Packs carregados pelo mesmo tutor. Não um agente por matéria. Não um tutor genérico sem política de domínio.

Pacote de política é mais simples e testável que agente especializado, e o tutor de um domínio não reimplementa o núcleo. O custo é vazamento genérico se o pacote estiver ausente ou frouxo: por exemplo tratar código como redação. Mitigação, quando o pacote existir: tentativa inválida se o formato do domínio não foi cumprido.

O Compasso trata excesso de categoria como inexecutável na sessão. Por isso o pacote acrescenta verificador e slots, não uma conversa paralela.

## Core

Compartilhado por todos os pacotes:

- Alvo com verbo, formato e retenção (`descartar` | `consultar` | `fluente`).
- Bloco mínimo até dar para tentar.
- Tentativa com a fonte fechada.
- Diagnóstico em quatro gargalos: sem modelo, sem acesso, sem execução, sem seleção.
- Uma ação por turno.
- Gates de maestria: resposta certa não é fluência; acerto sob hint não preenche slot unaided.
- Agenda só para o que é fluente. Persistir a agenda é pós-V1.

A taxonomia longa do relatório (muitos tipos de erro, muitos papéis de IA, muitos estados) fica como vocabulário de consulta. O controlador não a executa item a item.

## O que um Domain Pack contém

Política e ferramentas, não outro agente:

- Formato válido de tentativa.
- Verificador, quando o domínio tem checagem determinística.
- Slots de maestria exigidos por aquele tipo de alvo.
- O que o hint e o enunciado de seleção não podem revelar (`hidden_cues`).
- Representações que o alvo pede, sem desenhar quando uma equação basta.

## V1: matemática quantitativa, cristalografia

**Decisão de escopo:** o primeiro pacote é este. Não é um pacote genérico de “toda a matemática”, e não inclui os outros domínios abaixo.

Caso inicial: dhkl cúbico, Lei de Bragg, θ e 2θ. O fixture é `ponder_bragg_2theta`, em [mastery-and-evaluation.md](mastery-and-evaluation.md).

O que este pacote usa do material de matemática (relatório e manual das primeiras semanas), só no que a V1 precisa para o caso:

- Tentativa no formato do alvo: fórmulas e conta.
- Verificador numérico simples, com a tolerância do fixture. Não é um sistema de álgebra geral.
- Erro de conta com plano certo é sem execução: não volta à teoria só por isso.
- O alvo do fixture já nomeia as fórmulas. Seleção sem pista não é o oráculo desse fixture. A regra de seleção continua no núcleo para quando o alvo a exigir.

Avanço descrito no manual para matemática em geral — explicar, fazer, variar, e selecionar sem pista quando a técnica importa — permanece especificação operacional mais larga que o aceite da V1. A V1 prova o núcleo nesse caso, não o capítulo inteiro de matemática.

## Extensões futuras

Fora do caminho crítico até o núcleo da V1 passar. Não são fase seguinte decidida. Não receberam protocolo inventado além do que as fontes já dizem.

### Programação

**Síntese das fontes** (relatório, manual, Compasso): traçar, implementar, testar, depurar, modificar. Verificador = testes e execução em sandbox. “A IA implementou e os testes passaram” não preenche slot. A primeira versão da função-alvo é do aprendiz. Hint mínimo antes de patch. Sintaxe rara é `consultar`.

### Física

**Síntese das fontes:** prever, modelar, calcular, interpretar; descrição verbal, diagrama, equação e previsão ligados. Verificador de unidades, sinal e limite quando der para checar. Erro de conta não dispara reestudo do modelo se a previsão e o diagrama estavam certos. O exemplo de mecânica do Compasso pede variação e um problema sem indicar o método.

O caso de cristalografia da V1 é quantitativo e usa equação. Não implementa este pacote de física.

### Engenharia

O relatório acrescenta restrição, tradeoff, tolerância, modo de falha. Não há protocolo separado no manual das primeiras semanas. **Hipótese de desenho:** extensão do pacote de física ou matemática, até haver fonte de curso. Não é V1.

### Línguas

Quase ausentes nos documentos. **Hipótese, não protocolo:** compreensão e produção separadas, correção que não reescreve a frase inteira na primeira falha, fluência como recuperação de forma. **Pergunta aberta** se entram depois do núcleo. Não inventar o pacote agora.

### Finanças

O docx declara que o trecho não é seção prescrita pelo relatório. Não vira pacote.

## O que não entra num pacote

Agente especializado. Researcher web como autoridade do curso. Quiz que mostra o gabarito na primeira falha. Mapa obrigatório. Ritual com nome de técnica (Feynman e semelhantes) como etapa fixa.
