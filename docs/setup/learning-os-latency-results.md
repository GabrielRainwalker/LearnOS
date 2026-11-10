# Milestone 5 — latência offline

**Certificação completa em andamento; este rascunho não autoriza ativação.**

Comparação focada já executada: dois cenários reais de navegador, Hermes instalado e HTTPS mock; 38 checks, zero falhas/erros/skips. A tabela usa segundos. Componentes internos se sobrepõem: não somar preparo/conversa/encaminhador ao total do processo.

| Etapa | H1 sequencial | H1 paralelo | Continue sequencial | Continue paralelo |
|---|---:|---:|---:|---:|
| Navegador total | 38.383000 | 28.289000 | 38.291000 | 29.257000 |
| Supervisor total | 37.954142 | 27.959343 | 37.375303 | 28.192269 |
| Releitura/hash completo | 28.211299 | 18.465703 | 27.781331 | 18.615263 |
| Processo Hermes total | 9.222263 | 8.978208 | 9.080838 | 9.110760 |
| Preparo do worker | 1.251914 | 1.114531 | 1.202923 | 1.131650 |
| Inicialização AIAgent | 2.242532 | 2.237600 | 2.241159 | 2.204865 |
| Conversa Hermes | 2.830173 | 2.820281 | 2.831334 | 2.981881 |
| Encaminhador subprocesso | 1.069012 | 1.059479 | 1.076865 | 1.101413 |
| Gate admissão | 0.000145 | 0.000136 | 0.000134 | 0.000147 |
| Validação da ferramenta | 0.005946 | 0.005705 | 0.005661 | 0.005865 |
| Validação de resposta | 0.004711 | 0.004756 | 0.002555 | 0.002653 |
| Journal SQLite | 0.006569 | 0.006321 | 0.005719 | 0.005685 |
| Transações harness supervisor | 0.006875 | 0.006337 | 0.000000 | 0.000000 |
| Transações harness worker | 0.016666 | 0.016759 | 0.016111 | 0.016850 |

O custo dominante é a verificação integral de arquivos a cada ação, seguida pelo novo processo Hermes. O mock HTTPS responde em milissegundos; polling e reconciliação acrescentam cerca de um segundo ou menos após o servidor concluir. Não há inferência Kimi nessa medição.

A única otimização funcional é sobrepor quatro tarefas independentes de leitura/hash. Os mesmos arquivos e bytes continuam sendo lidos em cada chamada, com as mesmas checagens de caminho e comparação com o permit em memória. Não há cache entre operações, uso de metadados no lugar de conteúdo, redução de deadlines, retry ou pedido especulativo. Cada ação continua criando um AIAgent/contexto novo.

Os valores finais, suítes completas, fingerprints, integridade e manifesto serão inseridos após a certificação finalizar. Diagnóstico de calendário e evidências de execuções parciais estão em learning-os-latency.md. Modo real e novas autorizações permanecem proibidos.
