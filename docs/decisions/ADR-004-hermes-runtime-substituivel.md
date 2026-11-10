# ADR-004 — Hermes é runtime substituível

## Status

Accepted

## Context

O Learning_OS precisa de loop, sessão, ferramentas e acesso a modelos. Hermes Agent é o runtime nomeado para isso. Ele não está neste workspace. A arquitetura descreve, a partir da documentação pública e à espera da versão instalada, loop, provedores, ferramentas, sessões, subagentes, cron, memória, skills, compressão de contexto e mais de um frontend.

O `learn` é uma configuração de outro runtime (Pi), com skill de ensino, quiz e subagentes. O app Compasso é material de consulta do método. Nenhum dos dois é o protocolo.

Se Hermes for tratado como o Learning_OS, maestria, fusão de fontes e a skill de ensino passam a ser comportamento do runtime. Trocar o runtime obrigaria a reescrever o protocolo.

## Decision

Hermes é um adaptador substituível de loop, ferramentas e sessão. O Learning_OS não é o Hermes.

O Learning_OS é dono da máquina de estados, da loja de evidência, do pacote do aprendiz, dos slots, dos pacotes de domínio, do benchmark e da política do que o tutor pode dizer.

Hermes não declara fluência, não funde fontes, não escolhe o modelo pedagógico e não reescreve a skill de ensino a partir da experiência. Skills pedagógicas ficam versionadas e congeladas. Auto-criação de skill fica desligada neste perfil, ou isolada de `teach` e do harness.

Trocar o runtime exige o adaptador de loop e de ferramentas. Estado, pacote e testes não importam tipos internos do Hermes. Cron, se existir, só dispara recuperação que o harness já tenha agendado. Não decide fluência. Agenda persistida é pós-V1.

Chaves de provedor ficam fora do estado pedagógico.

## Why

O mapa em [learning-os-architecture.md](../architecture/learning-os-architecture.md) e o documento de agentes já fixam essa fronteira. [ADR-003](ADR-003-estado-fora-da-memoria-conversacional.md) tira o estado pedagógico da memória do runtime. [ADR-008](ADR-008-gateway-de-modelos.md) tira a escolha de modelo do runtime. [ADR-002](ADR-002-harness-escreve-maestria.md) tira a escrita de maestria do tutor e, portanto, do adaptador que só executa o turno.

A lista de capacidades do Hermes usada acima é a que a arquitetura atribui à documentação pública. Não é inspeção de uma instalação neste workspace.

## Alternatives Considered

- Tratar Hermes como o Learning_OS: estado, maestria e protocolo dentro das skills e da memória do produto.
- Portar `learn` / Pi e adotar esse repositório como o protocolo.
- Deixar o runtime reescrever a skill de ensino com a experiência da sessão.
- Deixar cron decidir o que está fluente.

## Consequences

A implementação ganha um adaptador e perde a liberdade de espalhar regra pedagógica em skill mutável, memória e cron. O perfil de deploy precisa desligar ou isolar a auto-criação de skill.

O custo é manter o estado estruturado e recolocá-lo no turno, mesmo que o runtime ofereça memória pronta. Frontends do Hermes não são, por esta decisão, a superfície da V1. Se o CLI não mostrar só `instruction` e não esconder a vista de fonte, a V1 inclui um renderizador mínimo. Isso é resultado de sondagem, não premissa, e não está decidido aqui.

Hermes saber delegar não cria um segundo Learning_OS. Subagentes continuam no escopo de [ADR-007](ADR-007-um-tutor.md).

## Rejected / Deferred Alternatives

Não se adota Hermes como dono do protocolo. Não se porta Pi para Hermes como se o `learn` fosse o Learning_OS. Não se confirma nesta fase a versão instalada, nem se o CLI basta como superfície. Cron como agenda pedagógica fica indisponível enquanto a agenda em si for pós-V1.

## Related Documents

- [agent-and-model-architecture.md](../architecture/agent-and-model-architecture.md)
- [learning-os-architecture.md](../architecture/learning-os-architecture.md)
- [learner-state.md](../architecture/learner-state.md)
- [ADR-003](ADR-003-estado-fora-da-memoria-conversacional.md)
- [ADR-007](ADR-007-um-tutor.md)
- [ADR-008](ADR-008-gateway-de-modelos.md)

## Validation / Risk

Na implementação, a versão instalada do Hermes tem de ser conferida contra a lista herdada da documentação pública. Até lá, cron, compressão e memória automática são riscos nomeados, não capacidades verificadas neste repositório.

A sondagem do CLI (só `instruction`, fonte oculta na tentativa) é portão anterior ao núcleo, já escrito no plano da V1. O resultado dessa sondagem escolhe a superfície. Não escolhe quem é dono do protocolo.
