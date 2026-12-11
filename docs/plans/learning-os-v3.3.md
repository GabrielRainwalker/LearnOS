# Learning_OS V3.3 — plano

**Data:** 2026-12-02. **Base:** V3.2 em develop (S-137…S-161), com o H13 ainda pendente. **Decisões:** ADR-018.

## 1. Escopo escolhido pelo Gabriel (AskUserQuestion, 02/12)

Os oito itens que entram:
- busca na web (Kimi);
- dois computadores;
- edital → concurso;
- lembretes de revisão;
- ritmo no simulado;
- mapa com relações;
- caderno editável;
- espanhol.

**Quando:** as specs foram escritas agora, antes do H13. As correções que o teste do H13 pedir entram como specs extras na mesma fila.

## 2. Specs

| Faixa | Specs |
|---|---|
| Busca | S-162: Formula API da Moonshot (`moonshot/web-search:latest`). Todo link é verificado antes de virar candidato, e sai o retorno provisório da S-155 que pedia links ao modelo. |
| Dois computadores | S-163: relógio de mudança nas duas bases. → S-164: `/sync export, import, status`, sem mesclar. → S-165: pasta sincronizada, aviso no Início e seção em Configurações. |
| Concursos | S-166: edital vira rascunho de concurso, com citação e página por objeto e regras propostas, e só existe depois de aceito. S-168: ritmo no simulado e relatório de tempo. |
| Lembretes | S-167: arquivo `.ics` com alarmes, aviso na abertura e notificação no navegador. |
| Mapa | S-169: a IA sugere relações e o aprendiz valida. Só os pré-requisitos validados contam, e ciclos são recusados. |
| Caderno | S-170: editar e apagar notas, com lixeira de 30 dias, e química (`mhchem`) no KaTeX. |
| Idiomas | S-171: pack `language.es`. |
| Fecho | S-172: UAT V3.3 (seção 23) e H14. |

## 3. Ordem forçada

- **Migrações:**
  - learner 0018 e evidence 0017: S-163;
  - evidence 0018: S-169, por isso a S-169 depende da S-163.
- **Gatilhos de relógio:** a S-163 obriga toda tabela nova a ter os três gatilhos de relógio. A migração da S-169 já os inclui.
- **Onda 0, sem arquivo em comum:** S-162, S-163, S-166, S-167, S-168, S-170 e S-171 começam juntas. O S-53 serializa o que colidir:
  - `web/server.ts`: S-166 e S-170;
  - `hooks.ts`: S-165 e S-167;
  - `web/config.ts`: S-165 e S-167;
  - `concursos.js`: S-166 e S-168.

## 4. Decisões técnicas do planejador

- **Sync troca a base inteira e nunca mescla,** porque mesclar logs de tentativa põe em risco o invariante 1. Num conflito, o aprendiz escolhe o lado, e o outro fica no backup `pre-sync`.
- **Busca:** o resultado da Formula API vem criptografado, então a prova de que um link existe é um `HEAD` HTTPS, não o texto do modelo.
- **Lembretes:** nenhum processo residente. O `.ics` reescrito a cada sessão, numa pasta sincronizada, chega ao calendário do celular.

## 5. Itens humanos

- **H14:**
  1. Estudar no PC.
  2. Abrir no notebook pela pasta sincronizada e continuar do ponto exato.
  3. Buscar fontes pelo Kimi com links que abrem.
  4. Transformar um edital real em concurso revisado.
  5. Ver o lembrete no calendário do celular.
- **O H13 da V3.2 continua antes do H14.**
