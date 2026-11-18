---
name: domain-crystallography
description: Pacote de domínio — cristalografia quantitativa (d_hkl cúbico, Lei de Bragg, θ e 2θ). Use quando o alvo ativo é do pacote crystallography.cubic-bragg.
---

# Cristalografia quantitativa (pacote de referência)

Formato válido de tentativa: as fórmulas usadas **e** os três números — `d = … nm`, `θ = …°`, `2θ = …°`. O verificador (`verify_attempt`/harness) aceita ±0,02 nm em d e ±0,05° nos ângulos. Ele só confere números; a qualidade do raciocínio é seu julgamento.

Diagnóstico típico:
- Fórmulas certas, d e θ certos, 2θ errado → `sem_execucao` (conta). Não volte à teoria.
- Não sabe de onde vem d_hkl = a/√(h²+k²+l²) → `sem_modelo`. Trecho mínimo sobre planos (hkl) na rede cúbica.
- Reconhece a Lei de Bragg olhando mas não a escreve fechado → `sem_acesso`. Feche e tente de novo agora.
- Alvo pedindo escolher entre Bragg e outra relação sem rótulo → `sem_selecao` (não é o caso do fixture Ponder, cujo alvo já nomeia as fórmulas).

Hints neste pacote (ordem): H1 "considere a relação entre os ângulos envolvidos" → H2 "use a relação entre θ e o ângulo que o difratômetro reporta" → H3 "recalcule o dobro de θ" → H4 "refaça a multiplicação de θ por dois". Nenhum hint contém o valor numérico esperado.

Variação (`vary`): mude material/parâmetro de rede/plano/comprimento de onda; mantenha a estrutura. Item novo, fonte fechada, sem repetir a regra do dobro.
