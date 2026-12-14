# ADR-023 — Retenção seletiva: revisar poucas perguntas escolhidas, não o livro inteiro

## Status

Accepted (2026-12-14, Gabriel: "que a IA defina o que se deve ou não revisar; não quero um Anki para revisar itens massivos, e sim ajudar na retenção de um livro ou conteúdo de forma específica").

## Context

**Compasso, MAIS TARDE:**
- "só o que é fluente";
- "o que você marcou como consultável não entra aqui";
- "guarde uma pergunta, não um resumo";
- "guarde o ponteiro: arquivo, página, uma linha";
- "três acertos e arquiva";
- "revisar todo dia é massificação disfarçada de disciplina";
- "tratar tudo como fluente foi o erro estrutural do método antigo, e é o que infla a revisão até você abandoná-la".

O que o código faz hoje (verificado em 2026-12-14):
- `chapterTargets` (`src/ingestion/reading-items.ts`) cria **todo** alvo de capítulo com `retention: "fluente"`.
- `scheduleIfFluent` agenda cada alvo fluente com os slots cheios. A "pergunta" guardada é o enunciado genérico do alvo ("Reconhecer os conceitos do capítulo 10: …").
- **Consequência:** um livro de 17 capítulos gera até 51 entradas de revisão, cada uma revista 3 vezes. É o Anki que o Gabriel não quer, e com perguntas vagas.

## Decision

1. **Alvos de leitura nascem consultáveis.**
   - `chapterTargets` passa a usar `retention: "consultar"`.
   - Estudar o capítulo continua dando evidência e slots. Apenas não cria revisão.
   - O invariante 5 não muda: só alvo fluente com slots cheios vira revisão.
2. **O tutor escolhe o que guardar,** no fechamento de cada capítulo, com a ferramenta `retention_pick`:
   - **Quantidade:** no máximo 3 perguntas por capítulo. O normal é 1 ou 2.
   - **O que guardar:** o que o aluno vai usar para pensar depois (Compasso: definições, invariantes, critérios de escolha, padrões de falha).
   - **Critérios, em ordem:**
     1. pré-requisito de capítulos seguintes ou do concurso em foco;
     2. erro recorrente do aluno;
     3. estrutura central do capítulo.
   - **Cada escolha traz:**
     - um item gerado daquele capítulo, que tem chave e verificação determinística (invariante 1);
     - o ponteiro (página e a linha que abre o ponto, tirada do bloco citado);
     - o motivo, em uma frase.
   - **O harness recusa** item de outro capítulo, item aposentado, ou acima do limite.
3. **O aluno confirma.** A tela de fim de capítulo mostra "Guardar para lembrar", com as escolhas e o motivo. O aluno pode desmarcar qualquer uma, e a decisão dele vale. Ele também pode marcar outra pergunta do capítulo, dentro do mesmo limite.
4. **Uma escolha confirmada promove o alvo daquela categoria a fluente,** com a pergunta escolhida como a pergunta da revisão, no lugar do enunciado genérico.
   - A promoção só agenda quando os slots não-recuperação estão cheios (invariante 5). Se ainda não estão, a escolha fica guardada e agenda quando ficarem.
5. **Na revisão:**
   - a pergunta é a escolhida, ou uma variante dela com chave diferente (`varyItem` no mesmo bloco), para não decorar a resposta;
   - errar mostra o ponteiro ("abra o ponto, não o capítulo"): a página e a linha, com o livro aberto só naquela página;
   - três acertos em sessões diferentes arquivam, como hoje.
6. **Teto de carga:** a soma de revisões que vencem por dia não passa de um terço do tempo da rotina daquele dia. Quando passaria, o tutor é avisado na próxima escolha e propõe menos.
7. **Erro recorrente** (S-69/S-70) pode justificar uma pergunta guardada a mais num capítulo (limite 4), marcada como "reparo". Ela sai da revisão quando o padrão mostra recuperação, mesmo antes dos três acertos.

## Consequences

- **Volume:** um livro de 17 capítulos passa a ter entre 17 e 34 perguntas guardadas, cada uma específica e com ponteiro, em vez de 51 enunciados genéricos.
- **Revisões que já existem:** um alvo de leitura já agendado continua até ser arquivado; não há migração destrutiva. O comando de reorganização (S-248) oferece manter só as escolhidas.
- **Specs:** S-248 (núcleo, ferramenta e tela de fim de capítulo).
