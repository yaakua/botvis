<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Un espacio de trabajo que da prioridad al almacenamiento local para tus agentes de programación, Bots y tareas programadas.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Última versión" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Licencia MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Escritorio: Go + Wails v3" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.de.md">Deutsch</a> ·
    <strong>Español</strong> ·
    <a href="./README.pt-BR.md">Português</a> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <strong><a href="https://github.com/yaakua/botvis/releases/latest">Descargar</a></strong> ·
    <a href="https://botvis.dev">Sitio web</a> ·
    <a href="../README.md">Documentación</a>
  </p>

<a href="../../assets/readme/sessions-en.webp"><img src="../../assets/readme/sessions-en.webp" alt="Centro de sesiones" width="100%" /></a>
  <p><strong>Centro de sesiones</strong> · Las capturas usan datos de ejemplo. Selecciona una imagen para ampliarla.</p>
</div>

## Del chat al proyecto

**[Bot](../user/bots.md)** · Configura las instrucciones, habilidades y memoria de un Bot para trabajar en varios proyectos. Abre un repositorio para usar la terminal y revisar los cambios.

<table>
  <tr>
    <th width="50%">Inicio del Bot</th>
    <th width="50%">Agente y modelo predeterminados</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/welcome-en.webp"><img src="../../assets/readme/welcome-en.webp" alt="Inicio del Bot" width="100%" /></a></td>
    <td><a href="../../assets/readme/providers-en.webp"><img src="../../assets/readme/providers-en.webp" alt="Agente y modelo predeterminados" width="100%" /></a></td>
  </tr>
</table>

**[Fleet](../user/bots.md#run-parallel-tasks-with-fleet)** · Prueba `/fleet Añade la exportación CSV a la API y un botón de descarga al panel`. Los agentes trabajan en paralelo en árboles de trabajo de Git separados. Revisa los resultados en Fleet.

<table>
  <tr>
    <th width="50%">Chat del proyecto</th>
    <th width="50%">Tareas paralelas en Fleet</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/project-en.webp"><img src="../../assets/readme/project-en.webp" alt="Chat del proyecto" width="100%" /></a></td>
    <td><a href="../../assets/readme/fleet-en.webp"><img src="../../assets/readme/fleet-en.webp" alt="Tareas paralelas en Fleet" width="100%" /></a></td>
  </tr>
</table>

### Herramientas del Bot

**[Memory](../user/en/memory-and-ontology.md)** · Guarda preferencias y decisiones en la memoria y consulta las dependencias en el grafo de conocimiento.

<table>
  <tr>
    <th width="50%">Gestión de memoria</th>
    <th width="50%">Grafo de conocimiento</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/memory-en.webp"><img src="../../assets/readme/memory-en.webp" alt="Gestión de memoria" width="100%" /></a></td>
    <td><a href="../../assets/readme/graph-en.webp"><img src="../../assets/readme/graph-en.webp" alt="Grafo de conocimiento" width="100%" /></a></td>
  </tr>
</table>

**[Secret Vault](../user/en/security-vault-and-approvals.md)** · Autoriza a cada Bot a usar credenciales cifradas en tu equipo.

**[Botvis Connect](../user/en/mobile-and-relay.md)** · Busca conversaciones por proyecto, tarea o Bot en el centro de sesiones. Vincula tu móvil para responder o aprobar solicitudes mientras los agentes se ejecutan en tu ordenador.

<table>
  <tr>
    <th width="50%">Bóveda de secretos</th>
    <th width="50%">Vincular el móvil</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/vault-en.webp"><img src="../../assets/readme/vault-en.webp" alt="Bóveda de secretos" width="100%" /></a></td>
    <td><a href="../../assets/readme/connections-en.webp"><img src="../../assets/readme/connections-en.webp" alt="Vincular el móvil" width="100%" /></a></td>
  </tr>
</table>

<details>
<summary>Android · Conversaciones recientes y por Bot · Diseño anterior (2026-12-27)</summary>

<p align="center">
  <a href="../../assets/readme/mobilerecent-zh.webp"><img src="../../assets/readme/mobilerecent-zh.webp" alt="Android · Conversaciones recientes y por Bot (1)" width="32%" /></a>
  <a href="../../assets/readme/mobilebot-zh.webp"><img src="../../assets/readme/mobilebot-zh.webp" alt="Android · Conversaciones recientes y por Bot (2)" width="32%" /></a>
</p>

</details>

**AI App Store** · Instala aplicaciones para tareas recurrentes desde AI App Store.

<table>
  <tr>
    <th width="50%">Tienda de aplicaciones de IA</th>
    <th width="50%">Conectores MCP</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/store-en.webp"><img src="../../assets/readme/store-en.webp" alt="Tienda de aplicaciones de IA" width="100%" /></a></td>
    <td><a href="../../assets/readme/mcp-en.webp"><img src="../../assets/readme/mcp-en.webp" alt="Conectores MCP" width="100%" /></a></td>
  </tr>
</table>

## El informe editorial de cada mañana

Crea un calendario editorial en Data Hub, concede al Bot acceso a la tabla y programa un informe de lunes a viernes.

> De lunes a viernes a las 9, agrupa los artículos pendientes de revisión por responsable e indica qué materiales faltan.

<table>
  <tr>
    <th width="50%">Calendario en Data Hub</th>
    <th width="50%">Tareas programadas</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/data-hub-en.webp"><img src="../../assets/readme/data-hub-en.webp" alt="Calendario en Data Hub" width="100%" /></a></td>
    <td><a href="../../assets/readme/schedule-en.webp"><img src="../../assets/readme/schedule-en.webp" alt="Tareas programadas" width="100%" /></a></td>
  </tr>
</table>

## Primeros pasos

Descarga compilaciones nativas desde [GitHub Releases](https://github.com/yaakua/botvis/releases) o [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Conecta tus agentes en **Settings → Model Setup** · [Codex · Claude Code · Cursor · OpenCode · Grok Build · Antigravity · Pi · Kiro · Muse Code · fx · ACP](../user/install.md#providers)

<details>
<summary>Ejecutar desde el código fuente</summary>

**Requisitos**: Node.js `24.13.1` o superior, `pnpm` (`pnpm@12.14.0` vía Corepack), Go `1.26+` (para compilar escritorio Wails v3), Git y al menos una CLI de agente de código.

```bash
git clone https://github.com/yaakua/botvis.git
cd botvis
pnpm install
pnpm run dev
```

```bash
# O iniciar la app nativa Go + Wails v3 en modo desarrollo
pnpm run dev:desktop
```

El estado local se guarda por defecto en `~/.botvis` (`BOTVIS_HOME`, con alias retrocompatibles `T3CODE_*`). Consulta [docs/operations/development.md](../operations/development.md) y [docs/WAILS_DESKTOP_ARCHITECTURE.md](../WAILS_DESKTOP_ARCHITECTURE.md).

</details>

## Atribución y agradecimientos

Botvis se desarrolla sobre la base de código abierto de **[T3 Code](https://github.com/pingdotgg/t3code)** (por [T3 Tools Inc.](https://github.com/pingdotgg)).

Agradecemos sinceramente a los autores de **T3 Code** y a todos los colaboradores de código abierto por diseñar y liberar bajo código abierto el motor de orquestación Effect basado en eventos, la capa de adaptadores multi-proveedor, los checkpoints con refs git ocultas y el sistema extensible de plugins que hacen posible Botvis.

Por diseño, los ámbitos internos de paquetes (`@t3tools/*`), las variables de compatibilidad (`T3CODE_*`) y los identificadores centrales de protocolo permanecen alineados con el proyecto original, mientras que la identidad pública, el runtime nativo Go + Wails v3 y el plano de control multi-proyecto (`packages/botvis-*`, `apps/desktop-wails`) son desarrollados y mantenidos de forma independiente por Botvis. Ver [docs/branding.md](../branding.md).

## Licencia y aviso de marca

Botvis se distribuye bajo la **Licencia MIT**, en coherencia con T3 Code. Consulta [LICENSE](../../LICENSE) (conservando todos los avisos de copyright originales junto a **yaakua / Botvis Contributors**) y [third-party-licenses/](../../third-party-licenses/).

La licencia MIT aplica al código fuente y no concede derechos de marca sobre los nombres, logotipos o identidades visuales de T3 Code o Botvis. Botvis es un proyecto independiente y no está afiliado ni respaldado por T3 Tools Inc.

## Contribuciones y comentarios

Las contribuciones, reportes de errores y debates de arquitectura son bienvenidos:

- Incidencias y sugerencias: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Guía de contribución: [CONTRIBUTING.md](../../CONTRIBUTING.md)
- Política de seguridad: [SECURITY.md](../../SECURITY.md)
