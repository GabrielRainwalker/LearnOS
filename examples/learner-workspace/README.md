# Workspace do aprendiz — exemplo

Como rodar o tutor (depois de M2):

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent   # uma vez
cp models.json ~/.pi/agent/models.json                             # Kimi K3 + OpenCode Go
export KIMI_API_KEY=...            # PowerShell: $env:KIMI_API_KEY="..."
export OPENCODE_GO_API_KEY=...     # opcional
```

No `models.json`, `apiKey` usa a sintaxe `$NOME` (o Pi 1.5 trata `NOME` sem `$` como texto literal e o enviaria como credencial).

```bash
cd examples/learner-workspace
pi                                 # instala o pacote git declarado em .pi/settings.json
```

Dentro do Pi:

- `/model` troca o modelo do tutor a qualquer momento (Kimi K3, DeepSeek V4.1 Flash, …). A pedagogia não muda.
- `/study calcular d_hkl e 2θ pela Lei de Bragg` abre um alvo.
- `/close` fecha a fonte; a mensagem seguinte é a tentativa.
- `/status` mostra NOW / GAP / NEXT / LATER.

Dados do aprendiz ficam em `LEARNING_OS_DATA_DIR` (padrão `%LOCALAPPDATA%\LearnOS`), nunca neste repositório.
