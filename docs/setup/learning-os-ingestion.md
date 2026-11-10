# Milestone 5: one reviewed arithmetic exercise, offline only

This launcher uses the existing Hermes AIAgent, independently gated model requests,
credential-free supervisor, synthetic HTTPS forwarding, harness, SQLite state and
owned Edge lifecycle. It has no real-provider option and issues no smoke grant.

## Launch and resume

From the repository in PowerShell:

```powershell
.\scripts\start-learning-os-arithmetic.ps1 -EnableOfflineSession
```

Omit `-EnableOfflineSession` to run certification only. The script contains the
verified local runtime paths; override its named parameters if installations move.
`-SourcePdf` defaults to the authorized Kiselev PDF on drive D. State defaults to
the existing `.learning-os-offline-state`, already ignored by Git, so the same
M4 learner database and request journal are reused. Other state directories may
be selected outside the repository via `-StateDirectory`. Arbitrary repository
paths and protected paths are refused. The learner database migrates transactionally
to v3; attempts, identities, assistance and slots remain intact. Journal ownership
is scoped by session without rewriting legacy request identities. No financial
journal is migrated or changed. Do not reset state to obtain independence credit.

Every invocation reruns all mandatory stages and checks application, Hermes,
dependencies, browser, extractor configuration, source PDF and renderer fingerprints.
A saved JSON report never authorizes activation. Missing PDF/browser checks,
timeouts, skips, mismatched fingerprints and cleanup failures deny activation.
The Milestone 4 report and stage evidence are preserved; this milestone writes
`learning-os-ingestion-results.json` and `learning-os-ingestion-stage-results/`.

## Source and provenance

Only PDF page 25 (printed page 9), Section II, the unnumbered Problem preceding
article 20, is imported as an exercise. It is adapted from a worked example, not
an unsolved exercise with a separate answer key. The translator's preface says
there is no answer key; a worked solution immediately follows this statement.

The approved document SHA-256 is
`ebaeb55187479a268fe8c5172f639fd5ebbcb6377137f5a4327af4a746b7b5ed`.
Extraction is pypdf 6.10.0, plain mode, no normalization, Unicode offsets with an
exclusive end. The statement is [338,471); selected-page text SHA-256 is
`db7c82c573012079de120c1b7e39b794e358f83bff2e2fb02bbb748e93e7a774`.
Offsets alone never establish provenance. Source/Evidence/Claim/links remain
separate records. A human-authored pt-BR translation is a separate versioned
derivation; its approval is bound to the complete immutable package hash.

No purchased PDF or extracted English text is a Git fixture. Only the selected
page text and PNG preview are stored privately in the existing learner database.
The original is never modified. A changed PDF cannot inherit approval: its new
identity remains pending and needs explicit review/support before activation.
No full-book ingestion, OCR, figure interpretation or general arithmetic is added.

## Manual acceptance

1. Start with the command above; keep the PowerShell supervisor open. Fresh
   certification must pass before it opens the dedicated Edge window.
2. Review the original English statement, proposed pt-BR translation and locator.
   This initial statement-only view records no answer exposure.
3. Explicitly open the original page. It contains the answer: exposure is committed
   before the PNG is delivered. Optionally open the separate private solution;
   this records a distinct exposure kind. Confirm the statement, operands and
   translation, and approve the displayed package version/hash.
4. The review server revokes access and its entire owned browser context is
   destroyed. A new reading window opens. Only the approved statement and labeled
   translation are available; no full-page/solution route exists there.
5. Select **Fechar fonte e tentar**. Server revocation and verified destruction of
   the reading context (including popups) must both complete before the attempt.
6. Enter a draft, explicitly save it, refresh and restart the launcher. Committed
   draft/state must resume. Unsaved keystrokes are not promised to survive.
7. Enter the three operands joined by `+`, then `=`, then your result; enter the
   same result in the total field. Permuted operand order is supported. Incomplete
   work continues the same attempt. Other expressions/operations stop safely.
8. To exercise assistance, submit an incorrect total with the three correct
   operands and matching equality result. The actual Hermes/mock path may select
   only the canonical H1: **Confira a soma, considerando um grupo de cada vez.**
   Select Continuar, correct the work, and close the session.
9. Verify that the summary distinguishes previous answer exposure from H1,
   identifies assisted correction, grants no independent mastery credit, makes
   no conceptual-understanding claim and invents no review date.

## Boundaries and limitations

### UAT de sincronização (correção após Milestone 5)

Use o mesmo launcher offline; a certificação deve terminar antes da abertura:

```powershell
& ".\scripts\start-learning-os-arithmetic.ps1" -EnableOfflineSession
```

Na tentativa fechada, envie uma soma incorreta usando exatamente os três grupos
do enunciado e o mesmo resultado incorreto no campo Total. Aguarde o Hermes
simulado: a verificação integral de fingerprints e a inicialização do worker
podem levar dezenas de segundos. Os controles ficam desabilitados enquanto a
operação estiver pendente. Ao concluir, deve aparecer `Intervene · H1` e
`Instrução aceita.`. Se a entrega HTTP se perder, a tela consulta apenas o journal
e o progresso salvos; nenhum POST ou geração é repetido automaticamente.

Clique **Continuar** uma vez. Sem F5, aguarde `ClosedAttempt · H1`, o formulário
habilitado e a instrução aceita. Corrija a soma e encerre para observar
**Correção assistida**, exposição prévia separada de H1 e nenhum crédito de
maestria independente. Uma segunda resposta incorreta após H1 deve informar
lacuna sem intervenção suportada e permitir apenas o encerramento apropriado;
não há novo nível de dica. Encerrar uma nova tentativa ainda vazia registra
**Trabalho incompleto**. Esses resultados são distintos.

F5 continua permitido para testar recuperação: durante processamento, a nova
tela aguarda a leitura autoritativa e não envia novamente o trabalho. Após a
conclusão, deve restaurar a mesma tentativa e assistência. Fechar o aplicativo e
usar novamente o launcher deve preservar o estado confirmado. Alterações não
salvas no rascunho não são prometidas. Não apague bancos para repetir a UAT de uma
sessão encerrada. Falta de conexão mantém as ações bloqueadas e mostra uma
mensagem fixa de sincronização; reabra o launcher se o servidor tiver encerrado.

Se a sessão real já foi encerrada, ela deve continuar encerrada. Para repetir o
fluxo manual sem alterar essa evidência, use a opção existente de diretório de
estado para uma prática UAT isolada; guarde o valor de `$uatState` para retomá-la:

```powershell
$uatState = Join-Path $env:TEMP ('learning-os-sync-uat-' + [guid]::NewGuid().ToString('N'))
& ".\scripts\start-learning-os-arithmetic.ps1" -StateDirectory $uatState -EnableOfflineSession
```

Essa prática exige novamente revisão humana e fechamento verificado da fonte e
registra sua própria exposição prévia. Não migra, apaga ou reabre a sessão real.

O prazo de cinco segundos é somente para entrega ao navegador, não para cancelar
o worker nem reduzir verificações. Consultas de recuperação são somente leitura,
exigem as duas capacidades do navegador e não expõem recibos, fontes ou dados
privados. O modo com provedor real continua desabilitado.

The arithmetic verifier accepts bounded nonnegative integers and exactly the
approved three-addend representation. It uses exact integer addition, never an
LLM or eval. The crystallography verifier remains unchanged. There is one H1 and
one targeted intervention; other gaps stop with an explicit unsupported status.

Private page/solution responses require the owned review capability and nonce;
exposure is persisted before delivery, including failed or uncertain deliveries.
Statement, answer-page and deliberate solution views are distinguished. Approval
requires original-page review, so this self-reviewed item cannot supply independent
mastery evidence even after a correct unhinted closed attempt. A hinted retry is
separately recorded as assisted. External source access cannot be certified.

The browser uses escaped text, CSP, no-store responses, no external assets,
service workers or downloads, and rotated capabilities. Raw model content,
reasoning and tool outputs never enter the UI. Public arithmetic parameters
remain visible; private source/verifier data never enters model context.

PDF parsing/rendering occurs locally in an owned process tree with a clean
environment, Python file/network audit restrictions, 512 MiB job memory limit,
four-process limit, 45-second parent deadline and 25-second renderer deadline.
Only the authorized source hash reaches the production renderer. Python guards
and Windows Jobs are NOT an exploit-resistant native-code sandbox: pinned
pypdf/Poppler vulnerabilities remain a dependency risk. Unrestricted arbitrary
PDF uploads are deliberately absent. Human review can still be mistaken; single
source support and extraction confidence are not proof of conceptual correctness.

Real Kimi calls, live profiles, further grants, live provider activation and
historical accounting changes remain prohibited.

Approval and verified review-context destruction have separate persisted records.
A crash after approval but before the closure proof is committed blocks startup
with `review_context_closure_unverified`; the application never assumes that an
old answer-bearing context disappeared. This exceptional state needs an explicit
offline operator investigation, not deletion of exposure or learner records.
