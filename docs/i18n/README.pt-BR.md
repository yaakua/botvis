<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Um espaço de trabalho que prioriza o armazenamento local para agentes de programação, Bots pessoais e tarefas agendadas.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Último lançamento" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Licença MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.de.md">Deutsch</a> ·
    <a href="./README.es.md">Español</a> ·
    <strong>Português</strong> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <strong><a href="https://github.com/yaakua/botvis/releases/latest">Baixar</a></strong> ·
    <a href="https://botvis.dev">Site</a> ·
    <a href="../README.md">Documentação</a>
  </p>

<a href="../../assets/readme/sessions-en.webp"><img src="../../assets/readme/sessions-en.webp" alt="Central de sessões" width="100%" /></a>
  <p><strong>Central de sessões</strong> · As capturas usam dados de exemplo. Selecione uma imagem para ampliá-la.</p>
</div>

## Da conversa ao projeto

**[Bot](../user/bots.md)** · Configure instruções, habilidades e memória de um Bot para vários projetos. Abra um repositório para usar o terminal e revisar as alterações.

<table>
  <tr>
    <th width="50%">Tela inicial do Bot</th>
    <th width="50%">Agente e modelo padrão</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/welcome-en.webp"><img src="../../assets/readme/welcome-en.webp" alt="Tela inicial do Bot" width="100%" /></a></td>
    <td><a href="../../assets/readme/providers-en.webp"><img src="../../assets/readme/providers-en.webp" alt="Agente e modelo padrão" width="100%" /></a></td>
  </tr>
</table>

**[Fleet](../user/bots.md#run-parallel-tasks-with-fleet)** · Experimente `/fleet Adicione exportação CSV à API e um botão de download ao painel`. Os agentes trabalham em paralelo em worktrees Git separadas. Confira os resultados no painel do Fleet.

<table>
  <tr>
    <th width="50%">Conversa do projeto</th>
    <th width="50%">Tarefas paralelas no Fleet</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/project-en.webp"><img src="../../assets/readme/project-en.webp" alt="Conversa do projeto" width="100%" /></a></td>
    <td><a href="../../assets/readme/fleet-en.webp"><img src="../../assets/readme/fleet-en.webp" alt="Tarefas paralelas no Fleet" width="100%" /></a></td>
  </tr>
</table>

### Ferramentas do Bot

**[Memory](../user/en/memory-and-ontology.md)** · Guarde preferências e decisões na memória e consulte dependências no grafo de conhecimento.

<table>
  <tr>
    <th width="50%">Gerenciamento de memória</th>
    <th width="50%">Grafo de conhecimento</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/memory-en.webp"><img src="../../assets/readme/memory-en.webp" alt="Gerenciamento de memória" width="100%" /></a></td>
    <td><a href="../../assets/readme/graph-en.webp"><img src="../../assets/readme/graph-en.webp" alt="Grafo de conhecimento" width="100%" /></a></td>
  </tr>
</table>

**[Secret Vault](../user/en/security-vault-and-approvals.md)** · Autorize cada Bot a usar credenciais criptografadas no dispositivo.

**[Botvis Connect](../user/en/mobile-and-relay.md)** · Encontre conversas por projeto, tarefa ou Bot na central de sessões. Use o celular pareado para responder ou aprovar solicitações enquanto os agentes rodam no computador.

<table>
  <tr>
    <th width="50%">Cofre de credenciais</th>
    <th width="50%">Pareamento do celular</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/vault-en.webp"><img src="../../assets/readme/vault-en.webp" alt="Cofre de credenciais" width="100%" /></a></td>
    <td><a href="../../assets/readme/connections-en.webp"><img src="../../assets/readme/connections-en.webp" alt="Pareamento do celular" width="100%" /></a></td>
  </tr>
</table>

<details>
<summary>Android · Conversas recentes e por Bot · Layout anterior (2026-12-27)</summary>

<p align="center">
  <a href="../../assets/readme/mobilerecent-zh.webp"><img src="../../assets/readme/mobilerecent-zh.webp" alt="Android · Conversas recentes e por Bot (1)" width="32%" /></a>
  <a href="../../assets/readme/mobilebot-zh.webp"><img src="../../assets/readme/mobilebot-zh.webp" alt="Android · Conversas recentes e por Bot (2)" width="32%" /></a>
</p>

</details>

**AI App Store** · Instale aplicativos para tarefas recorrentes na AI App Store.

<table>
  <tr>
    <th width="50%">Loja de aplicativos de IA</th>
    <th width="50%">Conectores MCP</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/store-en.webp"><img src="../../assets/readme/store-en.webp" alt="Loja de aplicativos de IA" width="100%" /></a></td>
    <td><a href="../../assets/readme/mcp-en.webp"><img src="../../assets/readme/mcp-en.webp" alt="Conectores MCP" width="100%" /></a></td>
  </tr>
</table>

## Resumo editorial diário

Crie um calendário editorial no Data Hub, dê ao Bot acesso à tabela e agende um resumo para os dias úteis.

> De segunda a sexta às 9h, agrupe os artigos que aguardam revisão por responsável e indique os materiais que faltam.

<table>
  <tr>
    <th width="50%">Calendário no Data Hub</th>
    <th width="50%">Tarefas agendadas</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/data-hub-en.webp"><img src="../../assets/readme/data-hub-en.webp" alt="Calendário no Data Hub" width="100%" /></a></td>
    <td><a href="../../assets/readme/schedule-en.webp"><img src="../../assets/readme/schedule-en.webp" alt="Tarefas agendadas" width="100%" /></a></td>
  </tr>
</table>

## Primeiros passos

Baixe builds nativos em [GitHub Releases](https://github.com/yaakua/botvis/releases) ou [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Conecte seus agentes em **Settings → Model Setup** · [Codex · Claude Code · Cursor · OpenCode · Grok Build · Antigravity · Pi · Kiro · Muse Code · fx · ACP](../user/install.md#providers)

<details>
<summary>Executar a partir do código-fonte</summary>

**Pré-requisitos**: Node.js `24.13.1` ou superior, `pnpm` (`pnpm@12.14.0` via Corepack), Go `1.26+` (para builds desktop Wails v3), Git e ao menos uma CLI de agente de código.

```bash
git clone https://github.com/yaakua/botvis.git
cd botvis
pnpm install
pnpm run dev
```

```bash
# Ou iniciar o aplicativo nativo Go + Wails v3 em modo dev
pnpm run dev:desktop
```

O estado local fica em `~/.botvis` por padrão (`BOTVIS_HOME`, com aliases retrocompatíveis `T3CODE_*`). Veja [docs/operations/development.md](../operations/development.md) e [docs/WAILS_DESKTOP_ARCHITECTURE.md](../WAILS_DESKTOP_ARCHITECTURE.md).

</details>

## Atribuição e agradecimentos

O Botvis é desenvolvido sobre a base open source do **[T3 Code](https://github.com/pingdotgg/t3code)** (por [T3 Tools Inc.](https://github.com/pingdotgg)).

Somos profundamente gratos aos autores do **T3 Code** e aos contribuidores open source por criarem e disponibilizarem em código aberto o motor de orquestração Effect orientado a eventos, a camada de adaptadores multi-provedor, os checkpoints em refs git ocultas e a arquitetura extensível de plugins sobre os quais o Botvis foi construído.

Por decisão técnica, escopos internos de pacotes (`@t3tools/*`), prefixos de variáveis de compatibilidade (`T3CODE_*`) e protocolos centrais permanecem alinhados ao upstream, enquanto a identidade visual, o runtime nativo Go + Wails v3 e o plano de controle multi-projeto (`packages/botvis-*`, `apps/desktop-wails`) são desenvolvidos e mantidos de forma independente pelo Botvis. Veja [docs/branding.md](../branding.md).

## Licença e aviso de marca

O Botvis é licenciado sob a **Licença MIT**, em conformidade com o T3 Code. Veja [LICENSE](../../LICENSE) (preservando todos os avisos de copyright originais, juntamente com **yaakua / Botvis Contributors**) e [third-party-licenses/](../../third-party-licenses/).

A licença MIT cobre apenas o código-fonte e não concede direitos sobre os nomes, logotipos ou identidades visuais de T3 Code ou Botvis. O Botvis é um projeto independente, sem afiliação ou endosso da T3 Tools Inc.

## Contribuições e feedback

Contribuições, relatos de bugs e discussões arquiteturais são muito bem-vindos:

- Issues e solicitações: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Guia de contribuição: [CONTRIBUTING.md](../../CONTRIBUTING.md)
- Política de segurança: [SECURITY.md](../../SECURITY.md)
