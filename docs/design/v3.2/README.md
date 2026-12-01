# Design V3.2 — referência visual para as specs S-142…S-161

Cópia do canvas aprovado pelo Gabriel em 2026-11-30 ([Claude Design](https://claude.ai/artifact/1ShzckyVBzseqiUW4iMK33)).

- **O que é cada arquivo:** cada `*.dc.html` é uma tela estática, e `canvas.json` guarda a posição de cada uma no canvas.
- **Como o coder usa:** como referência de layout, texto e hierarquia. **Não** como código para copiar.
  - A tela real usa `web/public/` (ES modules, `textContent`, tokens CSS da S-142).
- **O que manda em caso de conflito:** quando um texto do desenho contradiz uma spec, vale a spec.
- **Fórmulas:** no desenho, as fórmulas são HTML feito à mão. Na tela real, elas vêm do KaTeX (S-143).

| Tela | Arquivo | Spec |
|---|---|---|
| Estrutura geral (menu, 3 colunas) | Main.dc.html | S-142, S-144 |
| Início | Inicio.dc.html | S-147 |
| Primeiro uso | Primeiro-Uso.dc.html | S-149 |
| Estudar · capítulo | Estudo-Capitulo.dc.html | S-144 |
| Estudar · investigar | Investigacao.dc.html | S-144 |
| Fim de atividade | Estudo-Fim.dc.html | S-145 |
| Biblioteca | Biblioteca-Lista.dc.html, Capitulos.dc.html, Biblioteca.dc.html | S-146 |
| Caderno | Caderno.dc.html | S-150 |
| Progresso | Progresso.dc.html, Progresso-Estudo.dc.html, Mapa.dc.html | S-151 |
| Revisões, Percursos | Revisoes.dc.html, Percursos.dc.html | S-151 |
| Configurações | Config.dc.html | S-148 |
| Concursos | Concurso-Visao.dc.html, Provas.dc.html, Simulado.dc.html, Concurso-Progresso.dc.html | S-153 |
| Concursos · estudar | Concurso-Estudar.dc.html | S-156 |
| Idiomas | Idiomas.dc.html, Idiomas-Escuta.dc.html | S-158 |
| Português | Idiomas-Portugues.dc.html | S-159 |
| Aprofundar | Aprofundar.dc.html | S-160 |
