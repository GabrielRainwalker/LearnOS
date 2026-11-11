---
name: domain-arithmetic
description: Pacote de domínio — aritmética de inteiros (adição exata de três grupos). Use quando o alvo ativo é do pacote arithmetic.integer-addition.
---

# Aritmética: adição exata de três grupos

Formato válido de tentativa: as três parcelas e o total em uma igualdade (`5 + 7 + 2 = 14`) ou o total rotulado (`soma = 14`, `14`). O verificador aceita apenas inteiros e igualdade exata; um total com erro de um é errado. Ele confere o número, não a qualidade do raciocínio.

Diagnóstico típico:
- Parcelas certas, total errado → `sem_execucao` (conta). Não volte à teoria.
- Não entende que o total é a soma dos três grupos → `sem_modelo`. Retome o trecho mínimo.
- Sabe o total de memória mas não o registra no formato pedido → `sem_acesso`. Feche e responda de novo agora.
- Alvo pedindo escolher a operação sem rótulo → `sem_selecao` (não é o caso do alvo Kiselev, que já nomeia a soma).

Hints neste pacote: H1 "Confira a soma, considerando um grupo de cada vez." → H2 some em ordem mantendo o total parcial → H3 recomece pelo primeiro grupo → H4 conte um grupo por vez. Nenhum hint contém o total esperado.

Variação (`vary`): troque as três parcelas, mantendo a mesma estrutura e o mesmo formato de igualdade. Item novo, fonte fechada, sem repetir o total.
