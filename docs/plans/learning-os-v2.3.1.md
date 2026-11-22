# Learning_OS — Plano da V2.3.1: síntese multifonte e manuscrito por imagem

**Data:** 2026-11-22. **Base:** `main` @ `d7550ee` (v2.3.0); `develop` com a config do GPT-6.1 Sol (#110), `setup-node` v7 (#68) e Dependabot sem majors de TS/@types/node (#111).
**Fonte do escopo:**
- decisão E3 da V2.3, que deixou para cá a síntese multifonte e o `/scan`;
- plano pós-V2 §5.2, §8 e §11.1;
- matriz V2.3: "Síntese nunca vira `common` sem proveniência; aprovação por `/approve-synthesis`", "Nova versão de síntese não sobrescreve a usada em tentativa passada", "`/scan` só chega ao verificador depois da confirmação da transcrição" e "Modelo real em um caso de síntese e um de manuscrito".

**Modelo.** O tutor e os helpers de síntese e de visão usam o GPT-6.1 Sol (OpenAI API), por decisão do Gabriel. Os helpers leem o modelo dos settings `helper.synthesize` e `helper.vision`. Nenhum modelo é chamado sem setting, e o orçamento (S-80) e o livro de custos (S-78) valem para todos.

**Pré-condição do H8:** uma run `uat:live --model openai/gpt-6.1-sol` com resultado aceito, que mostra que o Sol segue o protocolo do `tutor_turn`. Não bloqueia a fila.

## 1. O que a V2.3.1 entrega

1. **Síntese multifonte com aprovação.**
   - O aprendiz pede uma síntese de um alvo ou tema, e um helper redige, a partir dos blocos das fontes importadas, um texto curto com afirmações.
   - Cada afirmação aponta para blocos reais e vira `Claim` + `ClaimEvidence` na evidence store.
   - O status de sustentação é calculado pela store, nunca escrito pelo helper. `common` só com os critérios de `source-ingestion-and-provenance.md`; acordo de prosa fica `corroboration_unchecked` (decisão da V1).
   - Rascunho → aprovação humana → versão imutável. Uma versão nova nunca apaga a que já foi lida numa tentativa.
2. **Leitura da síntese pelo tutor e pelo aprendiz.** Só a versão aprovada, e só com a fonte visível. A síntese é derivada da fonte e é escondida como fonte (kind `source`, S-68). Cada leitura registra qual versão foi exposta naquela sessão.
3. **Manuscrito por imagem.**
   - `/scan <arquivo>` anexa uma foto ou um scan da resposta à tentativa fechada.
   - O helper de visão transcreve só a imagem, sem fonte, sem enunciado e sem valor esperado.
   - O aprendiz confirma ou corrige a transcrição. Só o texto confirmado chega ao verificador, como tentativa.
   - A imagem fica no perfil (`scans/`) com hash.

## 2. Ondas

```
onda 0  S-87 versões de síntese na evidence store ┃ S-91 anexos de scan no perfil (arquivo + hash)
onda 1  S-88 helper de síntese (/synthesize)      ┃ S-92 helper de visão + confirmação (/scan)
onda 2  S-89 revisão e aprovação (/approve-synthesis) ┃ S-90 leitura com fonte visível + exposição por versão
onda 3  S-93 cenários UAT 16.x–17.x + H8 (review)  →  H8  →  release v2.3.1
```

São 7 specs em duas trilhas independentes, síntese (S-87…S-90) e scan (S-91, S-92), que só se juntam na S-93. Caminho crítico: S-87 → S-88 → S-89 → S-90 → S-93.

## 3. Specs (corte)

| id | título | camada | arquivos principais | mig. | deps | merge |
|---|---|---|---|---|---|---|
| S-87 | Synthesis versions in the evidence store: immutable versions; each claim linked to blocks through `ClaimEvidence`; status computed by the store | I + estado | `evidence-store.ts`, `src/ingestion/synthesis.ts` (pure) | evidence 0005 (`syntheses`, `synthesis_claims`) | — | auto |
| S-88 | `/synthesize <targetId>`: helper drafts from the target's sources; every claim must cite existing blocks or is dropped; budget-gated; stored as `draft` | I + E | `src/ingestion/synthesis-prompt.ts`, `extensions/.../synthesis-helper.ts`, `commands/sources/synthesize.ts` | — | S-87 | auto |
| S-89 | `/approve-synthesis <id>` / `reject`: shows each claim with its status and sources; approval freezes the version; F1 criteria | E | `commands/sources/approve-synthesis.ts` | — | S-88 | auto |
| S-90 | `synthesis_read` tool and `/synthesis <targetId>`: approved version only, hidden with the source (S-68), exposure recorded per session and version | E + estado | `tools/synthesis-read.ts`, `learner-store.ts` | learner 0010 (`synthesis_exposures`) | S-89 | auto |
| S-91 | Scan attachments: copy into `<perfil>/scans/`, sha256, size and type checks (png/jpg/pdf one page) | estado + I | `src/state/scans.ts` | learner 0011 (`scans`) | — | auto |
| S-92 | `/scan <arquivo>` in ClosedAttempt: vision helper transcribes the image only; `/scan confirm` or `/scan edit <texto>`; only confirmed text becomes the attempt | E + N | `extensions/.../vision-helper.ts`, `commands/data/scan.ts`, `hooks.ts` | — | S-91 | auto |
| S-93 | V2.3.1 scenarios 16.x–17.x in `uat:auto` and human item H8 | UAT | `scripts/uat/scenarios.ts`, `tests/uat/*` | — | S-90, S-92 | **review** |

**Reserva de migrações:** evidence 0005 = S-87; learner 0010 = S-90, 0011 = S-91.

**Sobreposição prevista.**
- S-92 mexe em `hooks.ts`; nenhuma outra spec desta versão mexe nele.
- S-88 e S-89 registram em `commands/sources/index.ts`, mas estão encadeadas.

## 4. Decisões (pendentes)

- **F1 — Critério de aprovação de síntese** (pergunta 7 do plano pós-V2). Recomendado:
  - o aprendiz aprova uma versão inteira, nunca afirmação por afirmação;
  - a tela mostra cada afirmação com status e fontes;
  - afirmações `conflict`, `ambiguous` ou `source_suspect` aparecem destacadas e exigem `--accept-flagged` para aprovar;
  - ninguém marca `common` à mão.
- **F2 — Vista da síntese durante a tentativa fechada.** Recomendado: escondida, como a fonte. Alternativa: visível como "resumo de consulta". Contraria o invariante 3 se a síntese contiver o modelo do exercício.
- **F3 — Formato do `/scan`.** Recomendado: só arquivo (foto do celular ou scan salvo); scanner direto fica para a trilha W.

## 5. Depois da V2.3.1

**V2.4 — rotina e conteúdo externo** (plano pós-V2 §4):
- rotina do perfil;
- Google Agenda como espelho;
- lacunas de cobertura e descoberta de fontes;
- pack de idiomas;
- vídeo sob demanda.

É a próxima faixa e entra depois do release v2.3.1.
