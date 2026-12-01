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

## 1c. Itens combinados na revisão do canvas (30/11)

- **Início:** o plano do dia e o painel "Hoje é diferente". O mesmo pelo chat com `/hoje 30min` ou `/hoje off`, que vale só para aquele dia.
- **Primeiro uso guiado** e **modo escuro** opcional.
- **KaTeX** nas fórmulas: o subscrito de d<sub>hkl</sub> tem que sair igual ao do livro.
- **Simulado em modo foco** e **tela de fim de atividade**.
- **Caderno pessoal:** conta como fonte e fecha junto com ela.
- **Rotina** com exceções, **backups** pela interface, **mapa de conceitos**, **treino diagnóstico**, **lacunas da biblioteca** e **filtro por disciplina**.
- **Investigação** dentro de Estudar.
- **Idiomas** em aba própria, com Escuta e Português.
- **Vídeo sob demanda:** opcional, desligado por padrão, e só depois da tentativa.
- **Regras de prova:** a IA propõe a partir do edital, das provas anteriores e da conversa. Cada regra mostra a origem, o Gabriel confirma, e o harness calcula a nota (S-152).
- **Fontes:** o aprendiz escolhe se a IA procura na web ou só sugere, e nada entra sem aprovação (S-155).
- **Aprofundar:** síntese comparada com livros e artigos, só para o que já está dominado (S-160).
- **Perfis:** a recomendação foi manter um perfil só, com os concursos como área. A interface só lista, troca e cria perfis.

## 2. Ondas

```
Onda A — backend (já na fila)   S-137 capítulos → S-138 pack reading.generic (ADR-016) → S-139 /library items → S-140 /study --chapter + view study.current
Onda B — telas (aprovada 30/11)  S-142 shell (separa app.js/views.ts por área, menu, tema claro/escuro)
  estudo      S-143 KaTeX → S-144 Estudar (3 colunas; Capítulos, Revisar, Investigar) → S-145 fim de atividade; S-150 Caderno
  biblioteca  S-146 Biblioteca (capítulos, filtro, lacunas) → S-151 Progresso (Tudo, Estudo, Concursos, Provas, Mapa), filtro em Percursos e Revisões
  início      S-147 Início + /hoje → S-148 Configurações (rotina, backups, aparência, orçamento restaurável, perfis) → S-149 primeiro uso
  provas      S-152 regras com origem → S-154 treino diagnóstico → S-153 área Concursos (modo foco) → S-156 estudar pelo edital
  de fora     S-155 candidatos a fonte (sugere | procura) → S-157 vídeo sob demanda; S-158 Idiomas + Escuta → S-159 Português; S-160 Aprofundar
  fecho       S-161 UAT V3.2 + H13
```

O Gabriel aprovou o canvas em 30/11 ("gostei, faça os specs, qualquer coisa vamos ajustando"). O desenho está em `docs/design/v3.2/`, e as decisões novas estão no ADR-017.

## 3. Ordem forçada

- **Onda B — migrações:**
  - evidence: 0014 = S-152, 0015 = S-155, 0016 = S-158;
  - learner: 0016 = S-154, 0017 = S-157.
- **Onda B — arquivos:** a S-142 separa `web/public/app.js` e `web/views.ts` por área. Depois disso, cada tela mexe no seu arquivo, e o S-53 serializa o que ainda colide (`web/server.ts`, `src/core/exam.ts`, `evidence-store.ts`).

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
