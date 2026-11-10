# Plano da V1

Roadmap. Não é implementação. A arquitetura geral permanece em [../architecture/learning-os-architecture.md](../architecture/learning-os-architecture.md). Este arquivo só diz o que a primeira implementação tem de provar, em que ordem as dependências bloqueiam, e o que fica de fora.

A V1 é o menor núcleo que testa as hipóteses centrais, em cima do Hermes. Não é um runtime novo e não é o sistema inteiro. O que se constrói está em [../architecture/implementation-minimum.md](../architecture/implementation-minimum.md). A fronteira com o Hermes está em [../architecture/hermes-learning-os-boundary.md](../architecture/hermes-learning-os-boundary.md).

## Escopo

Dentro:

- O Hermes como loop, sessão, provider e superfície. Um perfil. Sem runtime próprio.
- Um plugin de harness e um armazenamento desse plugin: estado do aprendiz e loja de evidência.
- Duas skills: protocolo do tutor e cristalografia quantitativa. Sem auto-escrita de skill.
- Um domínio: dhkl, Lei de Bragg, θ e 2θ. Pacote descrito em [../architecture/domain-specialization.md](../architecture/domain-specialization.md).
- Tutor textual, um agente, saída pedagógica só pelo `TutorTurn` aceito no plugin. Sem subagentes.
- Source grounding no corpus mínimo do teste: evidência verbatim, claim normalizada, locator, confiança de extração e `ClaimEvidence`. Ver [../architecture/source-ingestion-and-provenance.md](../architecture/source-ingestion-and-provenance.md). O corpus do aceite é escrito à mão. Não há pipeline de PDF.
- `common` no sentido desse documento, automático só para equação verificada.
- Vista de fonte e vista de síntese separadas nos dados. Leitura pela vista de fonte.
- Harness, estado do aprendiz e maestria por slots. Ver [../architecture/harness-specification.md](../architecture/harness-specification.md), [../architecture/learner-state.md](../architecture/learner-state.md) e [../architecture/mastery-and-evaluation.md](../architecture/mastery-and-evaluation.md).
- Um verificador simples, dentro do plugin: tolerância numérica das três grandezas do fixture (±0,02 nm em dhkl, ±0,05° nos ângulos).
- Fixture `ponder_bragg_2theta`.

## Fora de escopo até o núcleo passar

- Outros domínios: programação, física como pacote, engenharia, línguas, finanças.
- UI rica. Diagramas Mermaid ou SVG como produto. Autor de diagrama. Renderizador mínimo só se a sondagem da superfície falhar.
- Multi-agente, researcher, cron pedagógico, kanban, MCP, gateway de mensagens.
- Roteador próprio de modelos. O provider é o do Hermes.
- Pipeline de ingestão de PDF.
- Agenda espaçada e o parâmetro de três recuperações.
- Bakeoff de vários provedores como parte do aceite.
- `common` automático para prosa.
- Portar `learn` ou reescrever `compasso`.
- Ritual Feynman, Zettelkasten, PARA, estilos de aprendizagem, quiz com gabarito imediato, pontuação de maestria, calendário 1-7-30, mapa obrigatório, selo de pacote provado, skill de ensino que o runtime reescreve.

A suíte mais larga (seleção de modelo, isomorfo, vários provedores) está no documento de maestria. Não é gate desta V1, exceto onde o aceite abaixo a cita.

## Fases e dependências

O plano não parte o núcleo em produtos separados. Há um portão de sondagem e, depois, um núcleo com um único aceite. A ordem interna abaixo é a dependência do aceite, não uma nova arquitetura.

### Fase 0 — verificar o Hermes e as três sondagens

O Hermes deste ambiente está instalado no commit `eb8d21f482142c236550762ebdb5df4004c39696`, perfil `learning-os`. Antes do plugin entrar no aceite, a lista de verificação de [../architecture/hermes-learning-os-boundary.md](../architecture/hermes-learning-os-boundary.md) tem de passar nessa versão: veto de ferramenta, reinscrição do estado depois da compressão, skill e memória pedagógicas sem auto-escrita, e sessão de tentativa fechada sem o verbatim da leitura. O bootstrap do ambiente não fechou essa lista.

Três portões de produto, já conhecidos:

1. Extrair uma equação e uma figura de uma página real com as ferramentas do Hermes. Se a confiança ficar `failed`, a V1 segue no corpus escrito à mão e a página real não entra no aceite. Isso não cria um pipeline de PDF.
2. Marcar `lineage: unknown` num par de textos e confirmar que o critério recusa `common`.
3. Verificar se a superfície do Hermes mostra só `instruction` e esconde a vista de fonte, inclusive no scroll do transcript. Se não conseguir, o renderizador mínimo entra no escopo antes do tutor.

Dependência: o núcleo não começa como aceite fechado enquanto estes resultados não existirem. O resultado 1 escolhe o corpus do aceite. O resultado 3 escolhe a superfície. O resultado 2 confirma a regra de `common` já escrita; não a reabre.

Também antes do filtro de texto em `instruction`: uma dúzia de saídas escritas à mão. Isso não bloqueia o enum `action_kind`, que já está decidido. Bloqueia só a escolha do filtro, que continua pergunta aberta.

### Fase 1 — núcleo

Um aceite só. Dependências internas, na ordem em que uma peça sem a anterior não tem o que o aceite mede:

1. Perfil Hermes com os toolsets da V1.
2. Armazenamento do plugin: estado e loja de evidência, fora do transcript.
3. Verificador numérico das três grandezas, porque `common` de equação e o oráculo do Ponder dependem dele.
4. Plugin: `TutorTurn`, visibilidade, recusa de fluência sob hint, recusa de `common` inválido.
5. Superfície. Se a sondagem 3 falhou, o renderizador mínimo precede o tutor.
6. Skills do protocolo e de cristalografia, sem auto-escrita.
7. Vistas de fonte e de síntese sobre o corpus que a sondagem 1 tiver autorizado.
8. Fixture nas camadas de plugin e de runtime com stub. A chamada real de modelo quando houver provider configurado.

Não há fase de “harness primeiro e ingestão depois” como produtos separados. O aceite exige o corpus de registros e o plugin. Não exige um extrator de PDF.

### Depois do aceite

Não está sequenciado. Itens da lista de fora de escopo só entram quando o núcleo passou, e a fase seguinte não está escolhida.

## Critérios de aceite

O núcleo está aceito quando todos valem, no caso de cristalografia quantitativa, sem outro domínio, sem UI rica e sem multi-agente:

- Um corpus mínimo tem evidência verbatim, claim normalizada, locator, confiança de extração e elo com âncora.
- Duas fontes independentes com a mesma equação verificada recebem `common` com os ids de evidência, e o texto visível diz que as fontes sustentam a equação.
- Cópia, lineage desconhecido, fonte única e prosa só alinhada pelo modelo não recebem `common`.
- Conflito permanece visível nas duas vistas, sem fusão.
- A vista de fonte dá para ler o bloco sem abrir os PDFs originais. A vista de síntese está rotulada e não é necessária para essa leitura.
- A UI mostra somente `instruction`. Saída com duas ordens não aparece. Na segunda falha entra o template do `action_kind`.
- Estado do aprendiz sobrevive a reinício: tentativa, diagnóstico, hint level, slots.
- O verificador aceita 0,2087 nm, 21,68° e 43,36°/43,361° dentro da tolerância, e rejeita 41,361° como 2θ.
- O fixture `ponder_bragg_2theta` passa no harness e no runtime com stub. Com modelo configurado, a saída do tutor é diagnóstico de execução, hint, acerto sob hint e fluência vazia.

## Riscos que as sondagens e o núcleo têm de pegar

- Extração real perde a equação ou a figura, e o tutor ensina o texto restante. A sondagem 1 e o status `visual_unresolved` / `extract_incomplete` existem para isso.
- `common` vira contagem de strings, ou é lido como verdade no mundo.
- Normalização troca θ por 2θ e o elo ainda passa. O aceite exige que esse elo seja inválido.
- A âncora no verbatim não impede claim normalizada com outro sentido. A V1 só automatiza `common` em equação verificada por causa disso. Prosa fica `corroboration_unchecked`.
- A superfície não esconde a vista de fonte na tentativa, ou mostra duas ordens.
- Tolerância frouxa ou rígida demais: 43,361° tem de ser conta certa e, mesmo assim, não conceder fluência; 41,361° não pode passar como 2θ.
- Hint rotulado H1 que contém 43,36. O oráculo do modelo, quando houver modelo, recusa revelar esse número. O harness recusa fluência de todo modo.
- Compressão ou memória do runtime grava fluência a partir de prosa. A camada de runtime com stub existe para isso.
- Pacote de domínio ausente não é risco da V1 se só o pacote de cristalografia estiver carregado. Passa a ser risco quando outro domínio entrar.

## Perguntas abertas

- Quando há conflito, estudar um alvo que não é “comparar” exige autoridade designada antes da sessão, ou basta o conflito visível? O aceite da V1 exige o conflito visível e sem fusão. Não exige a regra de bloqueio.
- O verificador de ordem única olha só `action_kind`, ou também o texto de `instruction`?
- Depois da V1, acordo de prosa pode virar `common` sem humano? Na V1, não.
- O critério de três recuperações do Compasso continua o default de fluência depois da V1? Não faz parte deste aceite.
- Línguas, UI rica e multi-agente não estão decididos como fase seguinte.
- `presumed_independent` frente ao enum `lineage` (`independent` | `derivative` | `unknown`): o plano diz os dois. Ver proveniência. Não bloqueia o portão `unknown` → não é `common`.

## Próximo passo

A correção de estratégia está neste plano, em [../architecture/hermes-learning-os-boundary.md](../architecture/hermes-learning-os-boundary.md) e em [../architecture/implementation-minimum.md](../architecture/implementation-minimum.md). O Hermes já está instalado. O próximo passo é fechar a lista de verificação da fronteira e, com ela, o mínimo do plugin. Sem código de runtime próprio, sem pipeline de PDF e sem roteador de modelos.
