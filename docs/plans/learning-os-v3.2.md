# Learning_OS — Plano V3.2: estudar um livro de verdade, e pelo site redesenhado

**Data:** 2026-11-30. **Base:** `main` = v3.1.0 (PR #168, `eb9968e`). O H12 está pendente_humano.

## 1. Pedido e decisões (AskUserQuestion, 2026-11-30)

- **Escopo:** os quatro blocos.
  1. **Site redesenhado:** o canvas "caderno calmo" do Claude Design, com 3 colunas, aplicado a todas as áreas.
  2. **Estudo pelo site:** Biblioteca → capítulo → ler a fonte → fechar → o chat abre com a pergunta.
  3. **Capítulos do PDF:** a IA divide pelo sumário, ou o Gabriel divide à mão.
  4. **Pack de leitura:** sair dos packs de demonstração e estudar um livro qualquer (ADR-016).
- **Design:** o planejador desenha no canvas as telas que faltam. O Gabriel aprova, e só então saem as specs de tela, com o desenho copiado para `docs/design/v3.2/` como referência para o coder.
- **Release:** a V3.1 foi promovida para a `main` antes desta versão.

## 1b. Ajustes pedidos na revisão do canvas (2026-11-30)

- **Relógio do simulado.** No terminal, o relógio só atualizava depois de uma resposta. A S-141 faz ele andar de segundo em segundo, com avisos aos 15 e aos 5 minutos. No site, o relógio local já estava previsto na S-134 e agora está desenhado.
- **Concursos como área própria, separada de Estudar.** Ela tem quatro sub-abas: Visão geral, Estudar, Provas e Progresso.
  - O concurso é uma diretriz, e não um material para estudar.
  - O tutor ensina como no estudo comum, mas seguindo o edital.
  - A IA procura fontes para cada objeto de conhecimento, e o Gabriel aprova cada uma antes de ela entrar (ADR-017, a escrever junto com as specs da onda B).
  - O progresso do concurso fica separado do progresso geral.

## 2. Ondas

```
Onda A — backend (já na fila)   S-137 capítulos → S-138 pack reading.generic (ADR-016) → S-139 /library items → S-140 /study --chapter + view study.current
Onda B — telas (após aprovação) S-141… shell novo (3 colunas, tema) → Biblioteca + capítulos → fluxo de estudo → Provas, Progresso, Revisões, Percursos → Configuração no tema novo → UAT V3.2 + H13
```

A onda B não entra na fila antes de o Gabriel aprovar o canvas. As specs de tela dependem das views da onda A (S-140) e das rotas da V3.1.

## 3. Ordem forçada

- **Migrações evidence:**
  - 0012 = S-137 (`source_chapters`);
  - 0013 = S-138 (`reading_items`).
- **`commands/sources/library.ts`:** S-137 → S-139.
- **`commands/study.ts` e `tools/source-read.ts`:** só a S-140.

## 4. Decisões técnicas do planejador

- **O capítulo é um intervalo de páginas,** e nenhum PDF é recortado.
- **Ordem do `--auto`:**
  1. Se o PDF tem índice embutido (outline), ele é usado sem chamar modelo.
  2. Sem outline, o modelo lê as 20 primeiras páginas e devolve os títulos com as páginas impressas. O harness calcula o deslocamento até a página real do PDF e valida.
  3. O Gabriel confirma antes de salvar.
- **Pack de leitura** (ADR-016):
  - os itens são verificáveis sem modelo;
  - as chaves ficam no EvidenceStore, nunca no catálogo;
  - para ser mantido, um item gerado precisa de três coisas: citação literal no capítulo, resolução independente que concorde com a chave e enunciado que não entregue a resposta;
  - contestação aceita retira o item.
- **Categorias de item** (reconhecer, aplicar, relacionar) viram alvos por capítulo, e os slots continuam os do núcleo.
- **Estudo por capítulo** só **restringe** o `source_read` às páginas do capítulo. A visibilidade continua sendo decidida pela fase (invariante 3).

## 5. Itens humanos

- **H13:** importar um livro real, dividir em capítulos pela IA e conferir, gerar os itens de um capítulo e estudar esse capítulo pelo site até o fechamento da fonte e a primeira pergunta.
