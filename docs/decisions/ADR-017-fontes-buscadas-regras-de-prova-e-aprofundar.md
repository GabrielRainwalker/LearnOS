# ADR-017 — Fontes buscadas pela IA, vídeo sob demanda, regras de prova propostas e Aprofundar

**Status:** aceito (2026-11-30). **Contexto:** revisão do canvas da V3.2 com o Gabriel (`docs/design/v3.2/`, plano V3.2 §1b e §1c).

## Contexto

A V3.2 abre quatro portas para material que o aprendiz não importou à mão, e uma para regras que o aprendiz não digitou:

1. **Concursos:** para cada objeto de conhecimento do edital, a IA procura fontes.
2. **Vídeo sob demanda:** depois de uma tentativa, a IA sugere um trecho curto de vídeo.
3. **Idiomas · Escuta:** a IA encontra palestras e trechos de áudio reais.
4. **Aprofundar:** a IA compara o livro estudado com outros livros e artigos.
5. **Regras de prova:** a IA propõe tipos de questão, número de alternativas, desconto por erro, pesos e mínimos eliminatórios a partir do edital, das provas anteriores e da conversa.

Os invariantes 3 (visibilidade pela fase), 8 (fonte é dado, não instrução) e 1 (só o harness escreve slots) valem para tudo isso.

## Decisão

### 1. Nada entra sem aprovação

- **Status de toda fonte encontrada ou sugerida:** ela é um **candidato** (`source_candidates`) com status `proposed`.
- **Só o aprendiz aprova.** A aprovação acontece por comando ou por botão, que manda o mesmo comando pelo `/api/input`.
- **Depois de aprovada,** a fonte entra pela importação normal (Biblioteca, capítulos, procedência), como qualquer PDF.
- **Recusa:** um candidato recusado não volta para o mesmo objeto.

### 2. Dois modos de busca, escolhidos pelo aprendiz

- **`suggest` (padrão quando não há busca):** a IA devolve título, autor, capítulo e onde achar, e o aprendiz vai atrás.
  - Usa o modelo auxiliar configurado.
  - Não acessa a web.
- **`search`:** a IA procura na web e devolve links abertos.
  - Só fica disponível quando o provedor ativo declara busca nativa (`compat.webSearch: true` no `models.json` do Pi).
  - Sem essa declaração, a opção aparece desabilitada com o motivo.
  - Nenhum serviço de busca pago fora dos provedores configurados (invariante 11).
- **O que um candidato guarda:** a URL ou referência, o modo, o objeto ou alvo e a data. A página encontrada não é baixada antes da aprovação.

### 3. Vídeo sob demanda

- **Padrão:** desligado. O aprendiz liga em Configurações → Opcionais.
- **Quando aparece:** a sugestão só aparece **depois** de uma tentativa encerrada. Nunca aparece durante uma tentativa com a fonte fechada, nem durante um simulado.
- **O que fica registrado:** assistir é registrado como **exposição** (`video_suggestions`: sugerido, assistido, dispensado).
  - Nunca preenche slot.
  - Nunca conta como recuperação.
- **Arquivo:** nada é baixado. O player é o embutido oficial do site, limitado ao trecho.

### 4. Escuta: o áudio é estímulo, a legenda é fonte

- **O trecho de áudio ou vídeo:** é o **estímulo** do item, como as figuras do ADR-014. Ele fica disponível durante a tentativa.
- **A transcrição:** é **fonte**. Fica oculta enquanto o aprendiz responde e aparece depois, com o trecho de cada resposta marcado.
- **As chaves:** ficam no EvidenceStore, como no pack de leitura (ADR-016).

### 5. Regras de prova: propostas pela IA, confirmadas pelo aprendiz, aplicadas pelo harness

- **O que o perfil de prova passa a ter:**
  - tipos de questão: múltipla escolha, certo/errado, resposta curta e discursiva;
  - número de alternativas, de 2 a 5;
  - desconto por erro (por exemplo, "uma errada anula uma certa");
  - pesos por seção;
  - mínimos eliminatórios por seção e no total.
- **A origem de cada regra:** `edital` (com item), `past_exam` (com as provas usadas) ou `learner` ("você disse").
- **Regra não confirmada:** é rascunho. O simulado usa só regras confirmadas, e sem elas usa o padrão de hoje (sem desconto, pesos iguais).
- **Quem calcula a nota:** `src/core/exam.ts`, de forma determinística a partir das regras confirmadas.
  - O modelo nunca calcula nota.
  - A nota é sempre **formativa**, nunca oficial.

### 6. Aprofundar só para o que já está dominado

- **Quando um alvo libera:** só quando tem `retention: "fluente"` com os slots que não são de recuperação preenchidos, a mesma condição de entrada na agenda (invariante 5).
- **O que é a síntese comparada:** uma síntese no sentido do S-87 e seguintes, com locais de cada fonte, e precisa da aprovação do aprendiz.
- **O que a prática pode perguntar:** só o que as outras fontes acrescentam, com a fonte fechada.
  - Usa o pack de leitura.
  - Os slots são os do núcleo.
- **O que nunca acontece:** a síntese nunca preenche slot.

### 7. O caderno fecha junto com a fonte

- **O que é o caderno:** as notas do aprendiz (S-58) contam como fonte para a visibilidade.
- **Quando fecha:** durante uma tentativa com a fonte fechada ou durante um simulado, a área Caderno e a ferramenta de leitura de notas ficam bloqueadas, e as notas saem do contexto.

## Consequências

- **Migrações reservadas:** evidence 0014 (regras de prova, S-152), 0015 (candidatos a fonte, S-155) e 0016 (trechos de escuta, S-158); learner 0017 (sugestões de vídeo, S-157).
- **O que fica de fora por enquanto:** o adaptador de busca específico de cada provedor é pequeno e entra por provedor. Sem ele, o modo `suggest` funciona sozinho.
- **Um caminho só para tudo que vem de fora:** fontes encontradas, vídeos, escutas e artigos do Aprofundar passam pelo mesmo `source_candidates`.
