# Contrato de programação — especificação inativa do Milestone 6

Este documento define a fronteira de uma extensão futura, conforme ADR-001,
ADR-002 e `domain-specialization.md`. Não registra um terceiro pacote, exercício,
ferramenta, rota ou novo slot. Não modifica os contratos quantitativos existentes.
Programação executável continua indisponível. O Hermes continua sendo o runtime
do tutor; um executor futuro não seria outro tutor nem controlador pedagógico.

## Contrato futuro, sem implementação executável

Um pacote de programação aprovado precisaria declarar, imutavelmente:

- Identidade lógica do exercício, versão/hash da fonte aprovada, linguagem,
  versão do pacote, formato da entrega e limite de tamanho.
- Requisito público e, quando autorizado, contexto de leitura com proveniência.
  Uma atividade diagnóstica poderia começar sem leitura, somente por decisão
  explícita do harness; isso não está implementado neste milestone.
- Testes confiáveis versionados, ambiente e limites de execução, expectativas
  verificáveis e separação entre exemplos públicos, testes privados e soluções.
  Testes enviados pelo aluno, PDF ou modelo nunca são autoridade de avaliação.
- Representações suportadas: código escrito pelo aluno, previsão/traçado quando
  exigido e registros de teste/depuração vinculados à tentativa. Acerto numérico,
  AST válido ou descrição textual não prova comportamento de um programa.
- Resultado autenticado do executor com identidades da tentativa, submissão,
  pacote, testes e ambiente, além de conclusão/timeout/limite/recusa. Saída do
  processo é dado não confiável, não é esse atestado e não pode escrever SQLite.
- Categorias de erro realmente observáveis, intervenções canônicas e níveis
  autorizados. Os quatro gargalos e H0–H4 continuam no mesmo harness. Falta de
  diagnóstico suportado exige recusa segura; não autoriza inventar hint/patch.
- Requisitos de evidência e limitações explicitamente aprovados. Uma correção
  após assistência, testes aprovados isoladamente ou código do modelo não cria
  independência, fluência, agenda ou mastery. Nenhum novo requisito é adotado aqui.

Uma entrega futura teria campos explícitos para linguagem e texto-fonte; não
reutilizaria o formulário aritmético como se ele verificasse programas. Esse
formato é apenas especificação: os schemas atuais rejeitam campos `code`,
`module`, `path`, `tests`, `execute` e comandos adicionais. Código digitado em
`production` pode ser salvo como texto opaco dentro do limite existente; não é
compilado, importado, avaliado, executado ou aprovado como exercício de programação.

## Ameaças e fronteiras atuais

| Ameaça | Fronteira vigente | Evidência offline |
|---|---|---|
| Código tentando acessar arquivos, rede ou processos | Não existe executor nem pacote de programação no registro fechado | Payload inerte em draft, restart e submissão; arquivo sentinela ausente |
| Documento ou modelo escolhendo módulo/comando | Registro possui apenas os dois pacotes confiáveis e schemas estritos | Nomes de módulo, caminhos e campos de execução recusados |
| Chamada de ferramenta de execução ou hint inventado | Um único tutor tool e seleção limitada ao estado | IDs `execute`, `run_code`, `reveal`, H5 recusados |
| Requisição HTTP tentando registrar/executar código | Não há rotas de execução/registro | POSTs autorizados a essas rotas recebem erro fixo, sem executar ou refletir payload |
| Código fingindo ser verificação ou mastery | Somente harness escreve evidência e slots | Produção semelhante a código permanece incompleta, slots vazios |
| Exfiltração de testes/soluções/reasoning ou contaminação entre exercícios | Projeção independente, gate, renderer canônico e seleção vinculada | Matrizes completas de isolamento, Hermes/HTTPS local e browser |

Os Jobs Windows, subprocessos isolados, diretórios temporários e restrições de
rede existentes protegem infraestrutura confiável do Hermes e seu ciclo de vida.
Não constituem certificação de sandbox para código hostil. Builtins restritos,
AST filtering, timeout e um processo Python separado também não estabelecem
essa fronteira. Não foi estabelecido nem autorizado um executor seguro para
programas do aluno neste ambiente; não se presume ausência/presença de Hyper-V,
AppContainer ou outro mecanismo com base nessa decisão.

## Gate necessário antes de qualquer execução futura

Uma autorização separada precisaria escolher e testar isolamento efetivo de
sistema operacional/VM: nenhum acesso a credenciais, perfis ou arquivos do host;
rede negada; limites de CPU, memória, processos, disco e saída; teardown de todos
os descendentes e handles; ambiente confiável fixado; proteção dos testes
privados e do canal de resultados. Crash, timeout ou saída parcial não podem
aprovar evidência nem provocar execução automática repetida.

O harness continuaria controlando fonte, tentativa, exposição e assistência.
Somente resultados validados poderiam informar um verificador do pacote, sem
escrita direta em estado ou autoridade pedagógica pelo executor/modelo. Logs e
browser receberiam apenas resultados públicos autorizados e limitados.

Até esse gate separado ser aprovado e certificado, a decisão é **execução
desabilitada**, inclusive em sessões offline. Os testes deste milestone são
estáticos/negativos sobre as fronteiras existentes, não uma alegação de que
código arbitrário foi executado com segurança.
