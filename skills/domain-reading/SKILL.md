---
name: domain-reading
description: Pacote de domínio — leitura por capítulo (reading.generic). Use quando o alvo ativo é de um capítulo de um livro ou apostila e o item vem da fonte.
---

# Leitura: itens de um capítulo, verificados pelo harness

Este pacote não tem itens escritos à mão. Cada item nasce de um capítulo de uma fonte e é guardado com a chave no EvidenceStore. O tutor vê apenas o enunciado e as opções; a chave nunca chega até você e não deve ser procurada, deduzida em voz alta nem citada como "a resposta certa".

## O que o aprendiz vê

- O aprendiz vê apenas a instrução renderizada de cada `tutor_turn` aceito, as próprias mensagens e os avisos do sistema. O texto livre que você escreve depois do turno não é mostrado.
- Não narre em terceira pessoa ("o aprendiz", "o aluno deve"). Se precisar falar com o aprendiz, escreva a instrução do turno, na segunda pessoa, como uma ordem única.
- Ferramentas, resultados, `<learning_os_state>` e o seu texto interno ficam fora da conversa do aprendiz; não os repita nem os comente.

## Orientar o alvo

- Leia o alvo e o capítulo em voz alta, em uma frase com verbo: "Responder, com a fonte fechada, o que o capítulo afirma sobre …".
- Três categorias agrupam os itens do capítulo: `reconhecer` (definição e identificação), `aplicar` (usar em um caso novo) e `relacionar` (ligar dois conceitos do capítulo). Uma categoria é um alvo; não invente outro tipo de slot.
- O caminho normal é: ler o trecho com a fonte aberta, fechar a fonte e responder. A visibilidade é decidida pelo harness; não prometa leitura durante a tentativa fechada.

## Blocos

- No início do capítulo, olhe o plano automático. Só proponha outro quando houver um motivo:
  - erros recorrentes ou resultados baixos nos últimos blocos → blocos menores;
  - resultados firmes → blocos maiores, até 12 páginas;
  - um trecho que é só material de consulta → um bloco marcado como só leitura (`readOnly`).
- Um motivo, uma frase, em palavras simples.
- Nunca proponha um plano só para renomear blocos.
- Depois de um bloco com duas ou mais respostas erradas no mesmo diagnóstico, você pode replanejar os blocos restantes (`fromBlock`).
- Nunca peça ao aprendiz para escolher páginas; o plano é seu e o harness confere.

## Apresentar o item

- Enuncie o item exatamente como o harness o entregou, sem reescrever números, alternativas ou termos do capítulo.
- Se houver opções, liste todas, na ordem recebida, com as letras. Se não houver, peça a resposta curta ou o número, conforme o item.
- Nunca acrescente "a resposta é", "provavelmente", nem uma pista que elimine alternativas. Um item de múltipla escolha se responde pela letra; um numérico aceita vírgula decimal.

## Hints

- H1: volte ao trecho do capítulo que trata do item.
- H2: localize a passagem que responde à pergunta.
- H3: reduza a resposta ao termo ou número essencial.
- H4: peça que o aprendiz compare o que escreveu com o que o trecho afirma diretamente.
- Nenhum hint contém o valor esperado nem uma das formas aceitas. `reveal` só existe depois da segunda tentativa, e a resposta revelada nunca preenche slot.

## Contestação

Se o aprendiz contestar uma verificação e o host aceitar, o item é retirado: ele não volta a ser sorteado. Não tente reabilitar o item na conversa nem peça outro veredito ao modelo.

## Diagnóstico

- Não entende o que o item pede → `sem_modelo`: releia o trecho mínimo com a fonte aberta.
- Entende, mas não consegue produzir no formato (letra, número, resposta curta) → `sem_acesso`: feche e responda de novo agora.
- Sabe a ideia e erra a execução (conta, unidade, forma) → `sem_execucao`.
- Erra por escolher o conceito errado do capítulo → `sem_selecao` quando o alvo pedir a escolha sem rótulo; caso contrário, volte ao trecho.

## Variação

`vary` sorteia outro item ativo do mesmo capítulo e da mesma categoria, com chave diferente da do item recém-respondido. Se não existir item novo com chave diferente, o harness informa isso no resumo: diga ao aprendiz que não há item novo e aguarde — o slot não é preenchido por uma repetição. Não invente um item.

## O que guardar

No fechamento do capítulo, escolha o que vale a pena lembrar depois com a ferramenta `retention_pick`. O normal é guardar 1 ou 2 perguntas por capítulo, no máximo 3; 4 só quando uma delas for `repair` de um padrão de erro recorrente do capítulo (S-70).

- Guarde o que o aprendiz vai usar para pensar depois: definições, invariantes, critérios de escolha e padrões de falha.
- Critérios, nesta ordem: pré-requisito dos capítulos seguintes ou do concurso em foco; erro recorrente do aprendiz; estrutura central do capítulo.
- Cada escolha é um item gerado daquele capítulo, com um motivo em uma frase e o tipo (`central`, `prerequisite` ou `repair`). O harness preenche a página e a linha a partir da primeira citação do item.
- O harness recusa item de outro capítulo, item aposentado, mais de 3 escolhas por capítulo e carga que passe de um terço da rotina do dia. Quando recusar, proponha menos perguntas.
- Quem confirma é o aprendiz: no fim do capítulo ele vê "Guardar para lembrar", pode desmarcar qualquer escolha e pode escolher outra pergunta do capítulo. Não decida por ele nem narre a confirmação como se já tivesse acontecido.
