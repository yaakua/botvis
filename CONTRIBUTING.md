# Contributing

Thanks for wanting to help make Botvis better!

## Developer setup

See the [development runbook](docs/operations/development.md#first-checkout) for the initial checkout,
development commands, tests, and native Go + Wails v3 desktop build prerequisites (see also
[Wails Desktop Architecture](docs/WAILS_DESKTOP_ARCHITECTURE.md)).

## Report a bug

Bug reports are welcome. Open an issue with the **Bug report** form on
[GitHub](https://github.com/yaakua/botvis/issues).

- Search existing issues first.
- Keep each report focused on one problem.
- Include the app version, your OS, the agent/provider you used, and the steps to reproduce.
- Screenshots or a short video help when the problem is visual.

## Suggest a feature

Focused feedback and ideas are welcome. Use the **Feature request** form, and describe the problem
you want solved, not only the solution. Small, concrete requests are the easiest to evaluate.

## Pull requests

Focused fixes are welcome: bug fixes, reliability fixes, performance improvements, and documentation updates.

<a id="prior-approval"></a>

### Open an issue before large work

A small fix for an obvious bug needs no issue. For anything larger, open an issue first. That
includes new features, UI changes, new providers, and architectural changes. Agreeing on scope
beforehand helps avoid wasted effort. Link the issue in your pull request.

<a id="one-problem"></a>

### One problem per pull request

Fix one problem at a time. Include every change that fix needs across contracts, server, Go desktop
control plane, web UI, tests, and docs. Cleanup, refactors, and unrelated fixes belong in separate
pull requests.

<a id="verification"></a>

### Show that it works

Explain what changed and why, how you verified it, and what you observed. "Tests pass" alone is not enough.

- Add tests for logic you changed, where it makes sense.
- Add before and after screenshots for any UI change.
- Add a short video if the change involves motion, timing, or interaction.

Upload screenshots and videos to the pull request instead of committing them to the repository.

## Security issues

Do not report security problems in a public issue. Email **support@botvis.dev** instead. See
[SECURITY.md](.github/SECURITY.md) for what to include.
