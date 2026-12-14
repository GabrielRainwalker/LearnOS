# ADR-022 — Leitura em blocos: o livro inteiro como ciclo ler → fechar → responder → voltar a ler

## Status

Accepted (2026-12-14, Gabriel: "mostrar o PDF nas páginas que se deve ler; depois de ler, um botão fecha a leitura e passa para o chat e as perguntas; depois das perguntas, volta para a leitura, até acabar o livro; talvez a IA defina os blocos, porque depende de estudante para estudante"). Revisada no mesmo dia; substitui a primeira versão, que só tinha blocos determinísticos.

## Context

O método do projeto tem duas fontes.

**Ciclo de leitura** ("Sistema Operacional Adaptativo de Aprendizagem"):

> orientar → ler um bloco conceitual → entender com a fonte → fechar → reconstruir → conferir → corrigir → praticar → próximo bloco → integração do capítulo.

O bloco é uma unidade de sentido, de meia página a dez páginas.

**Compasso, DURANTE:** um bloco de 10 a 15 minutos, "ler até conseguir tentar", depois fechar e produzir.

O que o código faz hoje (verificado em 2026-12-14):
1. **A unidade é o capítulo.** `/study <fonte> --chapter n` liga um alvo por categoria (reconhecer → aplicar → relacionar).
2. **Na fase Input** a coluna mostra todas as páginas do capítulo. Quais páginas ler depende de o tutor escrever, em texto livre.
3. **As perguntas** saem do capítulo inteiro (`varyItem`), não do trecho lido.
4. **As perguntas não existem ao importar.** São geradas capítulo a capítulo, quando alguém pede (`/library items <fonte> --chapter n`).
5. **Ao terminar um capítulo**, o aluno recebe um aviso com o comando do próximo. Não há continuidade.

Os dados para fazer melhor já existem: cada pergunta cita blocos da fonte com id `p<página>-<n>`. Então toda pergunta sabe de que páginas veio.

## Decision

### 1. O ciclo
Para cada bloco, em ordem, até o fim do livro:
1. **Ler:** a tela mostra o PDF **só nas páginas do bloco**, com a instrução "Leia as páginas X a Y" e o foco do tutor.
2. **Fechar:** o aluno aperta "Terminei de ler". O livro fecha, pelo mesmo caminho do `/close`.
3. **Responder:** chat e perguntas **daquele bloco**, com o livro fechado. As perguntas são as que foram geradas ao importar o livro (§4).
4. **Corrigir:** um gargalo, uma jogada. Diagnóstico, dica e variação seguem as regras de sempre.
5. **Voltar a ler:** o próximo bloco abre com o livro aberto.

Depois do último bloco de um capítulo vem o **fechamento do capítulo**: perguntas que ligam os blocos, com o livro fechado. Em seguida, o primeiro bloco do próximo capítulo.

A sessão para quando acaba o tempo do dia (rotina) ou quando o aluno pausa. Na volta, continua do ponto onde parou.

### 2. Quem define os blocos: o tutor propõe, o harness valida, e há um plano automático de reserva
- **Plano automático (sempre existe):** calculado das citações, sem modelo, em `src/ingestion/reading-blocks.ts`.
  - Agrupa as perguntas pela página citada, com no máximo 8 páginas e 4 perguntas por bloco.
  - Os blocos cobrem o capítulo sem buracos.
  - O título vem de uma linha de seção do texto, quando houver.
- **Plano do tutor (por aluno):** no início de um capítulo, o tutor pode propor outra divisão com a ferramenta `reading_plan`. Ele usa:
  - o sumário de blocos e páginas (`source_outline`, só localizações, sem texto);
  - o histórico do aluno: erros recorrentes, desempenho nos capítulos anteriores, tempo disponível.

  Quem vai mal ganha blocos menores; quem vai bem, maiores. O tutor manda uma justificativa curta.
- **O harness recusa um plano** (e fica o automático) quando:
  - os blocos não são contíguos;
  - saem do capítulo ou deixam página de fora;
  - algum bloco tem mais de 12 páginas;
  - algum bloco tem menos de uma pergunta e não é marcado como "só leitura";
  - o plano tem mais de 12 blocos por capítulo.
- **Revisão no meio:** o tutor pode propor de novo para os blocos que ainda faltam, por exemplo para dividir um bloco depois de erros. Blocos já feitos não mudam.
- **Registro:** o plano em vigor e cada proposta, aceita ou recusada com o motivo, ficam no LearnerStore (invariante 6), porque dependem do aluno.

### 3. Maestria e visibilidade não mudam
- Os alvos continuam por capítulo e categoria (ADR-016).
- Os slots continuam escritos só pelo harness (invariante 1).
- A visibilidade continua decidida pela fase (invariante 3). O bloco só reduz o intervalo de páginas mostrado enquanto o livro está aberto. "Ver o capítulo inteiro" amplia a visão só durante a leitura.
- As perguntas de um bloco vêm do pool daquele bloco.

### 4. Perguntas prontas ao importar
- **Quando são geradas:** depois que os capítulos do livro são definidos, o sistema oferece "Preparar o livro". Ele gera as perguntas de todos os capítulos em segundo plano.
- **Custo:** a estimativa aparece antes. O limite de gasto (S-80) vale. O andamento aparece na estante (como no "Preparando…" do canvas).
- **Cobertura:** a geração garante que cada trecho de até 6 páginas com texto tenha pelo menos uma pergunta. Um trecho sem nenhuma pede uma chamada extra só para ele.
- **O que não muda:** as três verificações do ADR-016 §4.
- Um capítulo ainda sem perguntas pode ser lido (bloco "só leitura"). O fechamento dele espera a geração.

### 5. Erros
- **Dentro do bloco:** o protocolo de sempre (quatro gargalos, uma jogada).
- **Erro que se repete:** quando o padrão por habilidade transversal (S-69/S-70) se repete entre blocos ou livros, o tutor:
  - usa isso no plano dos próximos blocos;
  - pode propor uma microleitura de reparo (as páginas do ponto onde o erro nasce) antes de seguir;
  - acompanha o padrão, que perde prioridade quando há sinais de recuperação.

  Um erro isolado não trava nada (plano pós-V1 §11).

## Consequences

- A aba Estudar vira a mesa de leitura do livro (canvas V3.7, prancha "Estudar · bloco de leitura"). O fim de um bloco volta para a leitura, não para um aviso.
- O que entra em revisão é decidido pelo ADR-023 (retenção seletiva), não aqui.
- **Specs:**
  - S-244: blocos, plano, validação e o ciclo no harness e na extensão;
  - S-245: a tela;
  - S-246: a ferramenta `reading_plan` e o skill;
  - S-247: preparar o livro ao importar.
- **Migração reservada:** learner 0020 (`reading_plans`) = S-244.
