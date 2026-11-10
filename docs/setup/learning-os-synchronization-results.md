# Milestone 5 UAT — resultado final da correção de sincronização

**PASS — certificação offline completa em 20/10/2026.** 611 testes Python, 682 checks de navegador/renderer e 83 etapas executadas; zero falhas, erros, skips, timeouts de etapa, erros de cleanup ou processos filhos remanescentes. Código de saída do launcher: **0**.

Preservados os 588 testes Python e 568 checks anteriores. Adicionados 13 testes unitários, dois testes de inicialização lenta com Hermes real, oito cenários Python de navegador e 114 checks de navegador. O inventário anterior é idêntico; nenhum teste foi omitido ou marcado como aprovado sem execução.

Execução completa: `learning-os-ingestion-results.json`; evidência por etapa: `learning-os-ingestion-stage-results/`. Console e código de saída: `learning-os-sync-certification-stdout.log`, `learning-os-sync-certification-stderr.log`, `learning-os-sync-certification-exit.json`. A execução final ocorreu em um supervisor independente e não reutilizou etapas de agregados incompletos.

## Causa comprovada e correção

O cliente mantinha `busy=true` enquanto esperava um POST e uma leitura de progresso sem prazo de entrega nem recuperação automática. Uma resposta retida após o commit real deixou a tela em `Processando.`; o journal já estava `done`, com H1 persistido. F5 criava outro cliente que conseguia ler esse estado. A reprodução anterior à correção usou o Hermes instalado, encaminhamento existente, HTTPS local e Edge, sem substituir o agente ou o harness.

A interface agora limita cada espera de entrega a cinco segundos, consulta somente a identidade já enviada e restaura o progresso autorizado. Não repete POST, geração, tentativa ou transição de fase. Os controles permanecem bloqueados até uma leitura autoritativa válida. A nova consulta de status exige as duas capacidades existentes, usa conexão SQLite somente leitura, é restrita à sessão e retorna apenas `issued`, `pending` ou `done`.

Além disso, uma desconexão não provoca uma segunda resposta HTTP. Uma regressão fragmentada demonstrou o WinError 10053 causado pela recusa antes de consumir o corpo autenticado; o servidor agora o consome dentro dos mesmos limites de bytes e timeout antes de recusar a operação. Provas forjadas de fechamento continuam rejeitadas. Os logs históricos não provam qual evento causou o abort original; não foi atribuída uma causa de rede ou antivírus sem evidência.

## Persistência e política

A inspeção somente leitura encontrou a tentativa inicial incorreta e sua nova tentativa H1, incompleta, com o mesmo vínculo parental. O journal não contém envio dessa nova tentativa antes de Encerrar. Portanto, `Trabalho incompleto` estava correto. Os dois arquivos SQLite reais continuam byte a byte iguais aos hashes anteriores à certificação.

Uma resposta incorreta efetivamente enviada após o H1 suportado termina como lacuna sem intervenção suportada; não cria outra dica. Uma nova tentativa vazia encerrada é trabalho incompleto. Correção assistida, exposição prévia à resposta e ausência de crédito independente continuam separadas. Nenhum harness, schema, verificador, regra H0–H4 ou escritor de maestria foi alterado nesta correção.

## Arquivos de código e testes

| Arquivo | Alteração |
|---|---|
| `learning_os/surface/session_ui.cjs` | Prazos de entrega, recuperação GET-only e controles baseados no estado autorizado. |
| `learning_os/surface/session.py` | Consulta somente leitura e restrita à sessão para acompanhar o journal. |
| `learning_os/surface/server.py` | Rota autenticada; desconexões sem segunda resposta; consumo limitado do corpo antes da recusa. |
| `learning_os/surface/offline_stages.py` | Inventário obrigatório adicional e agregação estrita das novas etapas. |
| `tests/learning_os/ingestion_browser_checks.py` | Diagnóstico sanitizado de falha na inicialização do navegador. |
| `tests/learning_os/ingestion_browser_driver.cjs` | Comandos Playwright de perda de entrega, atraso, refresh, replay e recusa. |
| `tests/learning_os/smoke_runtime_checks.py` | Sincroniza a espera de cada fase com a criação efetiva dos processos. |
| `tests/learning_os/second_runtime_checks.py` | Mesma correção da corrida no fixture da segunda autorização sintética. |
| `tests/learning_os/test_synchronization.py` | 13 regressões unitárias de recuperação, isolamento, recursos e recusa fragmentada. |
| `tests/learning_os/synchronization_runtime_checks.py` | Regressão de inicialização lenta com Hermes real e HTTPS local. |
| `tests/learning_os/synchronization_second_runtime_checks.py` | Regressão equivalente da segunda autorização, com histórico sintético. |
| `tests/learning_os/synchronization_browser_checks.py` | Oito cenários completos de sincronização no navegador. |

Documentação: `learning-os-ingestion.md`, `learning-os-ingestion-results.md`, `learning-os-synchronization.md` e este relatório. O manifesto completo, incluindo evidências novas, arquivos arquivados e SHA-256, está em `learning-os-synchronization-files.json`. Alterações anteriores do Milestone 5 já presentes no workspace foram preservadas, sem serem atribuídas a esta correção.

## Suítes executadas

| Suíte | Testes | Falhas | Erros | Skips |
|---|---:|---:|---:|---:|
| `test_authorization` | 4 | 0 | 0 | 0 |
| `test_surface` | 24 | 0 | 0 | 0 |
| `test_surface_activation` | 4 | 0 | 0 | 0 |
| `test_browser_runner` | 5 | 0 | 0 | 0 |
| `test_live_usage` | 18 | 0 | 0 | 0 |
| `test_live_transport` | 12 | 0 | 0 | 0 |
| `test_smoke` | 28 | 0 | 0 | 0 |
| `test_response_validation` | 34 | 0 | 0 | 0 |
| `test_second_smoke` | 35 | 0 | 0 | 0 |
| `test_third_smoke` | 23 | 0 | 0 | 0 |
| `test_instruction_selection` | 17 | 0 | 0 | 0 |
| `test_offline_stages` | 11 | 0 | 0 | 0 |
| `test_session_sources` | 13 | 0 | 0 | 0 |
| `test_complete_session` | 23 | 0 | 0 | 0 |
| `test_session_surface` | 13 | 0 | 0 | 0 |
| `test_session_launcher` | 12 | 0 | 0 | 0 |
| `test_ingestion_storage` | 5 | 0 | 0 | 0 |
| `test_ingestion` | 28 | 0 | 0 | 0 |
| `test_ingestion_activation` | 6 | 0 | 0 | 0 |
| `test_synchronization` | 13 | 0 | 0 | 0 |
| `surface_runtime_checks` | 21 | 0 | 0 | 0 |
| `live_runtime_checks` | 26 | 0 | 0 | 0 |
| `smoke_runtime_checks` | 57 | 0 | 0 | 0 |
| `second_runtime_checks` | 19 | 0 | 0 | 0 |
| `third_runtime_checks` | 59 | 0 | 0 | 0 |
| `session_runtime_checks` | 12 | 0 | 0 | 0 |
| `session_browser_checks` | 17 | 0 | 0 | 0 |
| `ingestion_runtime_checks` | 8 | 0 | 0 | 0 |
| `ingestion_browser_checks` | 8 | 0 | 0 | 0 |
| `synchronization_runtime_checks` | 1 | 0 | 0 | 0 |
| `synchronization_second_runtime_checks` | 1 | 0 | 0 | 0 |
| `synchronization_browser_checks` | 8 | 0 | 0 | 0 |
| `original` | 46 | 0 | 0 | 0 |

## Navegador e regressões de sincronização

| Grupo | Checks | Resultado |
|---|---:|---|
| Browser/renderer original | 126 | PASS |
| Sessão completa anterior | 284 | PASS |
| Ingestão/aritmética anterior | 158 | PASS |
| Sincronização nova | 114 | PASS |

| Cenário novo | Checks | Resultado |
|---|---:|---|
| `test_A_committed_post_without_response_recovers` | 18 | PASS |
| `test_B_lost_refresh_response_recovers` | 9 | PASS |
| `test_C_continue_commit_without_delivery_shows_retry` | 9 | PASS |
| `test_D_delayed_actual_worker_pending_refresh_and_duplicate_click` | 10 | PASS |
| `test_E_failed_operation_refresh_restart_never_regenerates` | 14 | PASS |
| `test_F_repeated_wrong_after_h1_is_unsupported_without_more_hints` | 22 | PASS |
| `test_G_refresh_after_commit_restart_and_incomplete_retry_identity` | 24 | PASS |
| `test_H_explicit_refusal_restores_ui_without_duplicate_submission` | 8 | PASS |

Esses cenários verificaram perda da resposta POST após commit, perda de progresso, Continue sem entrega, atraso do Hermes, F5 durante processamento, cliques duplicados, replay idempotente, falha do mock, restart, mesma identidade e assistência, erro repetido sem nova dica, resumo incompleto e recuperação após recusa HTTP. As inspeções de conteúdo privado, armazenamento, DOM e saída continuam obrigatórias.

## Isolamento, integridade e fingerprints

- Isolamento da entrada do modelo: **PASS**, independente do resultado de saída.
- Isolamento da saída visível ao aluno: **PASS**.
- Revogação de fonte no servidor e destruição do contexto do navegador: **PASS** separadamente.
- Todos os 83 snapshots coincidem; conteúdo final e dependências conferidos novamente.
- Remoção de recursos temporários: todas as etapas confirmadas; nenhum processo filho remanescente.
- Três journals históricos e três relatórios de smoke: inalterados byte a byte.
- Reserva original USD 0,044070, registros liquidados USD 0,006378 e USD 0,006543 e autorizações consumidas: preservados; nenhuma reconciliação.
- Evidências anteriores M4 e arquivo da certificação M5: inalterados.
- ZERO chamadas reais Kimi, acesso a perfil/credencial real, nova autorização ou ativação live.

Os fingerprints comuns da certificação M5 anterior permanecem iguais; somente o fingerprint da aplicação mudou em função do código e dos testes desta correção.

Hermes: `eb8d21f482142c236550762ebdb5df4004c39696`.
Aplicação SHA-256: `d6ac5391417ce7aca5313e126d516d2f6c55900c3d76a13ad004d551a86aef0b`.

## Tempos e encerramento por etapa

Cada etapa manteve o limite de 600 segundos. A soma dos tempos de execução das etapas foi 1825.019 segundos, sem contar as verificações de fingerprint entre elas. Evidências JSON contêm tempos por teste, códigos de saída, processos e diagnósticos sanitizados.

| Etapa | Segundos | Exit | Timeout | Temporário removido | Filhos restantes |
|---|---:|---:|---|---|---:|
| `original` | 4.391 | 0 | não | sim | 0 |
| `test_authorization` | 0.281 | 0 | não | sim | 0 |
| `test_surface` | 0.812 | 0 | não | sim | 0 |
| `test_surface_activation` | 0.407 | 0 | não | sim | 0 |
| `test_browser_runner` | 0.938 | 0 | não | sim | 0 |
| `test_live_usage` | 0.782 | 0 | não | sim | 0 |
| `test_live_transport` | 0.422 | 0 | não | sim | 0 |
| `test_smoke` | 1.188 | 0 | não | sim | 0 |
| `test_response_validation` | 0.282 | 0 | não | sim | 0 |
| `test_second_smoke` | 2.297 | 0 | não | sim | 0 |
| `test_third_smoke` | 2.625 | 0 | não | sim | 0 |
| `test_instruction_selection` | 0.61 | 0 | não | sim | 0 |
| `test_offline_stages` | 2.796 | 0 | não | sim | 0 |
| `test_session_sources` | 0.609 | 0 | não | sim | 0 |
| `test_complete_session` | 0.765 | 0 | não | sim | 0 |
| `test_session_surface` | 5.656 | 0 | não | sim | 0 |
| `test_session_launcher` | 0.86 | 0 | não | sim | 0 |
| `test_ingestion_storage` | 0.454 | 0 | não | sim | 0 |
| `test_ingestion` | 1.546 | 0 | não | sim | 0 |
| `test_ingestion_activation` | 0.609 | 0 | não | sim | 0 |
| `test_synchronization` | 7.656 | 0 | não | sim | 0 |
| `surface_runtime_checks_01` | 37.843 | 0 | não | sim | 0 |
| `surface_runtime_checks_02` | 37.765 | 0 | não | sim | 0 |
| `surface_runtime_checks_03` | 26.344 | 0 | não | sim | 0 |
| `surface_runtime_checks_04` | 26.641 | 0 | não | sim | 0 |
| `surface_runtime_checks_05` | 16.516 | 0 | não | sim | 0 |
| `live_runtime_checks_01` | 39.469 | 0 | não | sim | 0 |
| `live_runtime_checks_02` | 42.75 | 0 | não | sim | 0 |
| `live_runtime_checks_03` | 35.515 | 0 | não | sim | 0 |
| `live_runtime_checks_04` | 30.266 | 0 | não | sim | 0 |
| `live_runtime_checks_05` | 15.657 | 0 | não | sim | 0 |
| `live_runtime_checks_06` | 4.906 | 0 | não | sim | 0 |
| `smoke_runtime_checks_01` | 36.75 | 0 | não | sim | 0 |
| `smoke_runtime_checks_02` | 20.296 | 0 | não | sim | 0 |
| `smoke_runtime_checks_03` | 25.015 | 0 | não | sim | 0 |
| `smoke_runtime_checks_04` | 50.5 | 0 | não | sim | 0 |
| `smoke_runtime_checks_05` | 49.563 | 0 | não | sim | 0 |
| `smoke_runtime_checks_06` | 38.266 | 0 | não | sim | 0 |
| `smoke_runtime_checks_07` | 33.547 | 0 | não | sim | 0 |
| `smoke_runtime_checks_08` | 33.5 | 0 | não | sim | 0 |
| `smoke_runtime_checks_09` | 33.328 | 0 | não | sim | 0 |
| `smoke_runtime_checks_10` | 33.625 | 0 | não | sim | 0 |
| `smoke_runtime_checks_11` | 33.718 | 0 | não | sim | 0 |
| `smoke_runtime_checks_12` | 13.625 | 0 | não | sim | 0 |
| `second_runtime_checks_01` | 35.281 | 0 | não | sim | 0 |
| `second_runtime_checks_02` | 25.516 | 0 | não | sim | 0 |
| `second_runtime_checks_03` | 34.766 | 0 | não | sim | 0 |
| `second_runtime_checks_04` | 22.453 | 0 | não | sim | 0 |
| `third_runtime_checks_01` | 35.547 | 0 | não | sim | 0 |
| `third_runtime_checks_02` | 26.078 | 0 | não | sim | 0 |
| `third_runtime_checks_03` | 34.047 | 0 | não | sim | 0 |
| `third_runtime_checks_04` | 35.781 | 0 | não | sim | 0 |
| `third_runtime_checks_05` | 33.172 | 0 | não | sim | 0 |
| `third_runtime_checks_06` | 29.187 | 0 | não | sim | 0 |
| `third_runtime_checks_07` | 34.109 | 0 | não | sim | 0 |
| `third_runtime_checks_08` | 34.094 | 0 | não | sim | 0 |
| `third_runtime_checks_09` | 33.829 | 0 | não | sim | 0 |
| `third_runtime_checks_10` | 33.938 | 0 | não | sim | 0 |
| `third_runtime_checks_11` | 34.0 | 0 | não | sim | 0 |
| `third_runtime_checks_12` | 27.5 | 0 | não | sim | 0 |
| `session_runtime_checks_01` | 27.625 | 0 | não | sim | 0 |
| `session_runtime_checks_02` | 38.985 | 0 | não | sim | 0 |
| `session_runtime_checks_03` | 14.062 | 0 | não | sim | 0 |
| `session_browser_checks_01` | 40.985 | 0 | não | sim | 0 |
| `session_browser_checks_02` | 41.844 | 0 | não | sim | 0 |
| `session_browser_checks_03` | 16.203 | 0 | não | sim | 0 |
| `session_browser_checks_04` | 9.016 | 0 | não | sim | 0 |
| `ingestion_runtime_checks_01` | 22.453 | 0 | não | sim | 0 |
| `ingestion_runtime_checks_02` | 14.781 | 0 | não | sim | 0 |
| `ingestion_browser_checks_01` | 37.75 | 0 | não | sim | 0 |
| `ingestion_browser_checks_02` | 26.907 | 0 | não | sim | 0 |
| `synchronization_runtime_checks_01` | 23.157 | 0 | não | sim | 0 |
| `synchronization_second_runtime_checks_01` | 39.14 | 0 | não | sim | 0 |
| `synchronization_browser_checks_01` | 19.344 | 0 | não | sim | 0 |
| `synchronization_browser_checks_02` | 24.984 | 0 | não | sim | 0 |
| `synchronization_browser_checks_03` | 18.735 | 0 | não | sim | 0 |
| `synchronization_browser_checks_04` | 31.422 | 0 | não | sim | 0 |
| `synchronization_browser_checks_05` | 12.859 | 0 | não | sim | 0 |
| `synchronization_browser_checks_06` | 19.016 | 0 | não | sim | 0 |
| `synchronization_browser_checks_07` | 20.578 | 0 | não | sim | 0 |
| `synchronization_browser_checks_08` | 11.656 | 0 | não | sim | 0 |
| `browser_original` | 18.063 | 0 | não | sim | 0 |
| `browser_forwarded` | 34.765 | 0 | não | sim | 0 |

## Tentativas anteriores e limites

As três execuções que falharam e as duas interrompidas permanecem arquivadas e não autorizam ativação. Os fixtures de interrupção agora medem a fase de rede após criação efetiva do worker/forwarder, mantendo os prazos e asserções anteriores. A execução final repetiu a suíte inteira no mesmo supervisor, sem reaproveitar aprovação de JSON. A execução longa foi separada do host interativo após seu encerramento interromper uma rodada; isso não modifica o launcher nem seus critérios.

Uma falha intermitente de inicialização do Edge e um timeout de desenvolvimento permaneceram registrados sem serem convertidos em sucesso; a causa histórica exata desses eventos não foi estabelecida. Todos os testes da execução final passaram. Não foi adicionado retry de certificação, flag permissiva do navegador ou flexibilização de isolamento.

A verificação integral de fingerprints antes de uma geração pode levar dezenas de segundos. Cinco segundos é prazo de entrega HTTP, não prazo para cancelar o worker. Se o servidor encerrar, a página antiga não procura outra porta nem reenvia trabalho: reabra pelo launcher. Durante indisponibilidade, as ações permanecem bloqueadas com mensagem fixa de sincronização.

## UAT manual e ativação

A correção está pronta para nova UAT offline. Os cenários certificados permitem concluir o fluxo sem F5. O launcher continua exigindo uma nova execução completa e seu permit em memória antes de abrir a interface; nenhum JSON isolado autoriza ativação. Nenhuma interface de estudo foi aberta durante esta certificação.

```powershell
& ".\scripts\start-learning-os-arithmetic.ps1" -EnableOfflineSession
```

Siga o roteiro atualizado em `learning-os-ingestion.md`: incorreto → H1 aceito → Continue → nova tentativa habilitada, sem F5; depois valide correção assistida ou erro repetido com parada segura. A sessão real já encerrada permanece encerrada. Para repetir sem alterá-la, use o diretório UAT isolado documentado, guardando seu caminho para retomada.

Permissão certificada: **somente interface offline condicionada ao launcher**. Provedor real continua desabilitado. Isto não certifica provedor live nem Learning_OS V1 completo.
