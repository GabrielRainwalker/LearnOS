---
name: crystallography
description: Pacote de cristalografia quantitativa. dhkl cúbico, Lei de Bragg, θ e 2θ.
version: 0.1.0
metadata:
  hermes:
    tags: [learning-os, crystallography]
    category: learning
---

# Cristalografia quantitativa

Pacote ativo da V1. Não é um tutor genérico de matemática. Outro domínio não está carregado.

O formato e as grandezas estão em `docs/architecture/domain-specialization.md`. O fixture `ponder_bragg_2theta` está em `docs/architecture/mastery-and-evaluation.md`. Esta skill não executa o verificador e não grava o fixture.

## Formato da tentativa

Fórmulas e conta, não prosa no lugar da conta.

Grandezas deste pacote: dhkl do sistema cúbico, θ da Lei de Bragg, e 2θ. θ é o ângulo da lei. 2θ é o ângulo que o difratômetro reporta. Não tratar um como o outro.

dhkl cúbico: a dividido pela raiz de h² + k² + l². Lei de Bragg: nλ = 2d·sinθ.

## O que o hint não entrega

Não entregar dhkl, θ nem 2θ do item. Não entregar o valor numérico que a tentativa pede. Não nomear, num turno de seleção, a lei, a fórmula ou o capítulo que o aprendiz teria de escolher. O alvo que já nomeia as fórmulas não fica marcado como se a seleção tivesse sido testada.

Erro de conta com o plano certo é sem execução. Não voltar à teoria só por isso. Diagnóstico de execução não autoriza fluência.

`hidden_cues` e os slots exigidos também moram no registro do alvo, para o plugin aplicar sem interpretar esta prosa. Esse registro ainda não está implementado.
