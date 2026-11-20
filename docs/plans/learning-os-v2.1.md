# Learning_OS — Plano da V2.1: base de uso diário no TUI, com fila em paralelo

**Data:** 2026-11-18. **Base:** `learning-os-v2.0.0` (`main` @ `19d47a7`, igual a `develop` @ `e60fa34`).
**Fonte do escopo:** `docs/plans/learning-os-pos-v2.md`, que define a faixa V2.1 com os itens §3.1, §3.2, §4.1, §4.2, §5.4, §16 e a matriz §19.
**Fora da V2.1:** a trilha W (UI web), porque a decisão continua "só TUI por enquanto", e tudo que o plano pós-V2 marca como V2.2 ou posterior.

## 1. Objetivo

Ao fim da V2.1, o Gabriel estuda um dia inteiro no TUI com um PDF próprio. Isso inclui:

- escolher o perfil;
- importar o livro;
- ver as figuras originais só com a fonte aberta;
- seguir um percurso por disciplina com `/next`;
- anotar no caderno;
- fazer backup e restaurar sem medo de perder estado.

Critério de aceite: a UAT "um dia de estudo com PDF próprio" (§19 do plano pós-V2), mais os cenários automáticos novos no `uat:auto`.

## 2. Paralelismo: por que a V2.0 rodou quase em série e o que muda

Hoje o scheduler já roda até `--workers N` (padrão 3) specs em paralelo. Na V2.0 isso quase não aconteceu, por dois motivos:

1. **Cadeia de deps.** S-39…S-52 eram correções do mesmo controlador, cada uma dependendo da anterior.
2. **Arquivos-gargalo.** Quase toda spec tocava `extensions/learning-os/index.ts` (663 linhas, todos os comandos, o widget e os hooks), `src/core/controller.ts` ou o array `MIGRATIONS` de `src/state/db.ts`. Duas specs em paralelo nesses arquivos se cruzam no rebase. Cada conflito custa uma rodada do `integrator` e, às vezes, uma volta ao gate.

A V2.1 ataca os dois:

| Medida | Como | Spec |
|---|---|---|
| Quebrar o gargalo da extensão | `index.ts` só compõe. Cada comando vira `extensions/learning-os/commands/<nome>.ts`, e o widget, os hooks e a abertura dos bancos ganham módulo próprio. Comando novo = arquivo novo, sem editar arquivo comum. | S-54 |
| Quebrar o gargalo das migrações | Cada migração vira um arquivo `src/state/migrations/<banco>/NNNN-<nome>.ts`, e um único runner serve os dois bancos. O evidence store passa a ter migrações numeradas: hoje ele só tem `CREATE TABLE IF NOT EXISTS`. O planejador reserva os números na spec (§4), então duas specs nunca disputam o mesmo número. | S-55 |
| Despacho ciente de conflito | O scheduler não inicia uma spec pronta cujo **Files touched** com `(edit)` cruze o de uma spec que já está rodando; ela espera e o `status` mostra `waiting: overlaps S-xx on <arquivo>`. `npm run queue -- plan` imprime as ondas calculadas por deps + sobreposição, sem rodar nada. | S-53 |
| Trilhas com arquivos disjuntos | As specs da V2.1 foram cortadas para que trilhas diferentes não editem o mesmo arquivo; onde há cruzamento inevitável, há dep explícita ou o S-53 serializa. | §4 |

**Workers.** 3 é o padrão e a recomendação. Pesam três fatores:

- a máquina (Ryzen 5 3500, 6 núcleos, 16 GB): cada worker roda `npm ci` + testes num contêiner;
- os limites de requisição do OpenCode Go: o scheduler já trata rate limit com backoff (`isRateLimited`);
- os minutos de CI: cada PR roda os 4 checks obrigatórios, e um rebase após o merge de outra spec roda de novo.

4 é aceitável quando a onda tiver 4 specs prontas e independentes (onda 1). Acima disso, o ganho é engolido por rebases e rate limit.

## 3. Ondas

```
onda 0  S-53 scheduler ┃ S-54 extensão em módulos ┃ S-55 migrações em arquivos        (3 em paralelo; S-53 para em review)
onda 1  S-56 backup    ┃ S-59 PDF → corpus        ┃ S-62 disciplinas/percurso ┃ S-64 critério de parada
onda 2  S-57 perfis    ┃ S-60 figuras ADR-009
onda 3  S-58 caderno   ┃ S-61 /figure + /library  ┃ S-63 /next + /study
onda 4  S-65 cenários UAT da V2.1 (para em review)  →  UAT humana  →  release v2.1.0
```

São 13 specs. Em série, a 15–40 min cada, seriam umas 6 a 8 h de fila. Em ondas (3 workers, 4 na onda 1), o caminho crítico tem 5 specs, algo como 2,5 a 4 h, mais a revisão humana de S-53 e S-65. O caminho crítico é qualquer uma destas duas cadeias:

- S-55 → S-56 → S-57 → S-61 → S-65;
- S-55 → S-59 → S-60 → S-61 → S-65.

Rodar a onda 0 com o scheduler atual é seguro, porque as três specs não compartilham arquivo. O despacho ciente de conflito só vale depois do merge humano da S-53, que deve acontecer antes da onda 1. Nas specs como escritas, toda sobreposição restante fica entre specs já encadeadas por deps. A S-53 é a rede de segurança para specs futuras e para correções.

## 4. Specs

Todas com `deps` explícitas e testes de aceite nomeados no formato de `docs/specs/README.md`; esta tabela é o corte. "Mig." = número de migração reservado.

### Onda 0 — fundações de paralelismo

| id | título | arquivos principais | mig. | deps | auto-merge |
|---|---|---|---|---|---|
| S-53 | Conflict-aware dispatch and `queue plan` | `scripts/scheduler.ts`, `scripts/pipeline/policy.ts` (`overlaps(a, b)` pura), `tests/pipeline/policy.test.ts`, cenários novos no `pipeline:sim` | — | — | **false** |
| S-54 | Split the extension bridge into modules (behaviour-preserving) | `extensions/learning-os/index.ts` (edit), `commands/*.ts`, `widget.ts`, `hooks.ts`, `stores.ts`, `format.ts` (new) | — | — | true |
| S-55 | Migrations as files; one runner for learner and evidence databases | `src/state/db.ts`, `src/state/migrations/{learner,evidence}/*.ts`, `src/state/evidence-store.ts` | evidence 1 = esquema atual | — | true |

S-54 não muda comportamento: todos os testes de `tests/runtime` passam **sem edição**, e um teste novo exige que `index.ts` não registre comando diretamente. S-55 aplica a migração evidence 1 de forma idempotente sobre um banco existente: um `evidence.sqlite` criado pela V2.0 abre sem perda.

### Trilha A — dados do aprendiz

| id | título | arquivos principais | mig. | deps |
|---|---|---|---|---|
| S-56 | Backup, verified restore, and an automatic backup before any migration | `src/state/backup.ts` (new), `src/state/db.ts` (pré-checagem antes de migrar), `extensions/.../commands/backup.ts` | — | S-54, S-55 |
| S-57 | Profiles: one data directory per learner, `/profile` switches without restart | `src/state/data-dir.ts`, `src/state/profiles.ts` (new), `extensions/.../stores.ts`, `commands/profile.ts` | — | S-56 |
| S-58 | Notebook: `/note` writes Markdown under the profile | `commands/note.ts` | — | S-57 |

- O backup vem **antes** dos perfis, porque a S-57 move os dados da V2.0 (`learner.sqlite` e `evidence.sqlite` na raiz do diretório de dados) para `profiles/default/`. O movimento só acontece depois de um backup automático verificado por checksum.
- Cada perfil tem `sources/`, `figures/`, `notes/` e `backups/` (§16.2).

### Trilha B — fontes

| id | título | arquivos principais | mig. | deps |
|---|---|---|---|---|
| S-59 | PDF → SourceCorpus with page locators, hash and edition | `src/ingestion/pdf-text.ts` (puro: texto por página → blocos), `scripts/ingest/pdf.ts` (chama o extrator), `npm run ingest` | evidence 2 | S-55 |
| S-60 | Figure assets with exactly one ADR-009 class | `src/state/evidence-store.ts` (tabela `assets`), `scripts/ingest/figures.ts` | evidence 3 | S-59 |
| S-61 | `/figure` opens the original only while the source is visible; `/library` lists sources and figures | `commands/figure.ts`, `commands/library.ts` | — | S-60, S-57 |

- O parser fica em `src/` e é puro: recebe o texto já separado por página e devolve blocos verbatim com locator `p.N`. Assim ele é testável sem o extrator.
- Quem chama o extrator é `scripts/ingest/`, conforme a decisão D1 (§6).
- `/figure` com a fonte fechada é recusado, e exportações temporárias são apagadas no fechamento (teste de runtime).

### Trilha C — percurso

| id | título | arquivos principais | mig. | deps |
|---|---|---|---|---|
| S-62 | Disciplines, deps and courses in the catalog; per-profile catalog overlay (`<perfil>/catalog/`) | `src/packs/catalog.ts`, `src/packs/*/catalog.json`, `src/state/learner-store.ts` (percurso escolhido) | learner 5 | S-55 |
| S-63 | `/next` picks the next eligible target of the chosen course; `/study` lists by discipline | `commands/course/next.ts`, `commands/study.ts`, `src/core/course.ts` (new, puro) | — | S-62, S-57, S-64 |

Elegível significa uma de duas coisas:

- todas as deps do alvo estão `done`;
- a retenção dele está satisfeita.

A escolha é uma função pura em `src/core/course.ts`, então o teste dela é de núcleo.

### Trilha D — núcleo

| id | título | arquivos principais | mig. | deps |
|---|---|---|---|---|
| S-64 | Explicit stop criterion: `objectiveMet` (pure); widget and `study_status` show "objetivo cumprido"; the skill stops proposing `vary` | `src/core/policy.ts`, `extensions/.../widget.ts`, `tools/study-status.ts`, `skills/learning-protocol/SKILL.md` | — | S-54 |

### Fechamento

| id | título | arquivos principais | deps | auto-merge |
|---|---|---|---|---|
| S-65 | UAT scenarios for V2.1 in `uat:auto` (profiles, backup/restore, PDF import, `/figure` closure, `/next`) | `tests/uat/*`, `scripts/uat/*` | S-58, S-61, S-63, S-64 | **false** |

## 5. Fora da fila, em paralelo com ela

Estes itens não passam pelo coder e podem andar enquanto a fila roda.

| Item | Quem | Quando |
|---|---|---|
| `package.json` → `2.1.0-dev` (commit `chore:` em `develop`) | Claude | antes da onda 0 |
| Run live com Kimi K3 (`--model moonshot/kimi-k3`), cenários L1a–L3 | Gabriel no terminal, com a chave dele | quando quiser; não bloqueia a V2.1 |
| L1a no `develop` atual (a última run é anterior às S-49…S-52) | Gabriel | junto com a run do Kimi |
| Limpar as branches remotas `tmp/bis*` | Gabriel (minha sessão recebe 403) | qualquer momento |

## 6. Decisões (respondidas pelo Gabriel em 2026-11-18)

- **D1 — Extrator de PDF: Poppler.** `pdftotext`, `pdfimages` e `pdftoppm` passam a ser exigidos no host (Windows) e na imagem do sandbox. Não entra dependência npm. A mudança em `docker/` é infra, com merge humano. A alternativa `pdfjs-dist` foi descartada.
- **D2 — Dados da V2.0: migração automática.** `learner.sqlite` e `evidence.sqlite` da raiz vão para `profiles/default/`, só depois de um backup verificado por checksum (S-57).
- **D3 — Workers: 4 na onda 1.** As ondas 0, 2 e 3 rodam com 3 workers; a onda 1 roda com `--workers 4`.

## 7. Sequência de execução

1. ~~O Gabriel responde D1–D3.~~ Feito (§6).
2. Claude escreve S-53…S-65 completas, as coloca no `QUEUE.md` e faz o bump de versão.
   - A instalação do Poppler na imagem do sandbox (`docker/`) vai num PR de infra próprio, antes da S-59.
3. `npm run queue -- run --workers 3` → onda 0. O Gabriel revisa e mergeia a S-53.
4. `npm run queue -- plan` confere as ondas; `npm run queue -- run --workers 4` → onda 1; depois `--workers 3` → ondas 2–3.
5. Revisão e merge da S-65; `npm run uat:auto` no `develop`.
6. UAT humana: um dia de estudo com PDF próprio → release `learning-os-v2.1.0` (mesmo rito da v2.0.0: PR `develop → main`, tag criada pelo Gabriel).

## 8. Estado (2026-11-18)

- As specs S-53…S-65 estão escritas e na fila (`docs/specs/QUEUE.md`), todas `pending`. As únicas sobreposições de arquivo entre elas ficam entre specs já encadeadas por `deps`.
- O Poppler entra pelo PR de infra #70, que precisa de merge humano antes da onda 1 (S-59).
- `package.json` está em `2.1.0-dev`.
