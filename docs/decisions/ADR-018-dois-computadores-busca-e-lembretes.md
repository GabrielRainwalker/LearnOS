# ADR-018 — Dois computadores, busca na web pelo provedor e lembretes sem processo em segundo plano

**Status:** aceito (2026-12-02). **Contexto:** escopo da V3.3, escolhido pelo Gabriel (plano V3.3 §1).

## 1. Dois computadores: um dono de cada vez, sem mesclar

O Gabriel estuda no PC e no notebook. O estado pedagógico mora em dois SQLite locais (invariante 6). Mesclar dois logs de tentativas e slots é arriscado: um slot só pode ser preenchido pelo harness, com as regras do invariante 1. Por isso:

- **Pacote de transferência.** A unidade de transferência é um **pacote**: as duas bases copiadas com `VACUUM INTO`, mais um manifesto.
  - **O manifesto traz:** o aparelho, o perfil, os relógios de mudança e a base de onde o pacote partiu.
  - **Importar troca as bases inteiras**, depois de um backup `pre-sync`. Nunca mescla.
- **Relógio de mudança.** Cada base ganha um **relógio de mudança** (`change_clock`), que gatilhos SQLite incrementam em toda escrita.
  - **A base comum** é o valor do relógio no último sync, igual nos dois aparelhos depois de uma troca.
- **Ao importar,** o sistema compara o relógio local e o do pacote com a base comum:
  - **Só o outro mudou:** importa.
  - **Só este mudou:** recusa ("este computador está mais novo").
  - **Nada mudou:** "nada novo".
  - **Os dois mudaram:** **conflito**. O aprendiz escolhe qual manter, e o outro lado fica guardado como backup e nunca é apagado.
- **Pasta sincronizada.** A pasta de transferência pode ser uma pasta sincronizada pelo próprio aprendiz (OneDrive, Google Drive). O Learning_OS só lê e escreve arquivos ali e nunca fala com a nuvem.
  - **Fora do Git:** os dados do aprendiz nunca entram no Git (invariante 11).
- **Chaves:** as chaves de API nunca vão no pacote. `auth.json` fica em cada computador.

## 2. Busca na web pela Formula API da Moonshot

- **Por que não `$web_search`.** O `$web_search` (`builtin_function`) foi aposentado em 20/10/2026. Para o `kimi-k3`, a Moonshot recomenda a ferramenta oficial `moonshot/web-search:latest` pela Formula API:
  1. `GET /formulas/{uri}/tools`;
  2. `chat/completions` com as ferramentas;
  3. `POST /formulas/{uri}/fibers` com `name` e `arguments` copiados;
  4. o resultado (`context.output` ou `encrypted_output`) volta ao modelo como mensagem `tool`.
- **O resultado da busca é opaco (criptografado).** Por isso a IA não pode ser a prova de que um link existe:
  - Todo link devolvido passa por uma verificação HTTPS (`HEAD`, com cair para `GET` sem corpo) antes de virar candidato.
  - Link morto é descartado e contado.
- **Sem adaptador, não há busca.** Quando o provedor não tem adaptador, o modo `search` recusa. O modelo **não** inventa links (isso substitui o retorno provisório da S-155).
- **A chave** é a que o Pi resolve para o modelo ativo. O adaptador nunca lê `auth.json`, variáveis de ambiente nem `.env` por conta própria.
- **Custo:** cada chamada de busca (fiber) é cobrada pelo provedor e entra no orçamento como tarefa `web_search`.

## 3. Lembretes sem processo em segundo plano

- **Sem processo residente.** O Learning_OS não instala nenhum processo residente.
- **Os lembretes vêm de três lugares:**
  1. Um arquivo `.ics` gerado a cada sessão, com a rotina e as revisões dos próximos 14 dias com alarme. Serve para qualquer calendário e para o celular.
  2. O espelho do Google Agenda que já existe (S-96).
  3. Avisos na abertura: no terminal, no início da sessão; no site, com a Notification API enquanto a aba estiver aberta e o aprendiz tiver permitido.
- **O que um lembrete nunca contém:** a pergunta de recuperação, como já vale no S-95.

## Consequências

- **Migrações reservadas:**
  - learner 0018 e evidence 0017: relógio de mudança (S-163);
  - evidence 0018: relações entre conceitos (S-169).
- **Tabela nova sem gatilho:** uma tabela nova sem gatilho de relógio quebra o teste da S-163. Assim nenhuma escrita escapa do sync.
