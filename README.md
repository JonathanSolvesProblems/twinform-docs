# Twinform documentation and support

Twinform is a Forge app for Jira Service Management. It rebuilds ServiceNow catalog items as JSM
request types and checks that each rebuilt form behaves the same before it reaches requesters.

This repository holds the app's public pages, served by GitHub Pages:

- [User guide](https://jonathansolvesproblems.github.io/twinform-docs/)
- [Testing guide](https://jonathansolvesproblems.github.io/twinform-docs/judges.html), from installation to a rebuilt item on the portal
- [Privacy policy](https://jonathansolvesproblems.github.io/twinform-docs/privacy.html)
- [Terms of use](https://jonathansolvesproblems.github.io/twinform-docs/terms.html)

## Agent skill

[`skills/catalog-cutover/SKILL.md`](skills/catalog-cutover/SKILL.md) is the skill Twinform's Rovo
agent uses. It is a plain Agent Skills file, so any agent that reads skills can use it with
Twinform's MCP tools: for Claude Code, copy the `catalog-cutover` folder into `.claude/skills/` of a
project (or `~/.claude/skills/`), then connect the tools as the testing guide shows. The skill is
under the MIT license ([skills/LICENSE](skills/LICENSE)).

## Support

Open an issue in this repository: [new issue](https://github.com/JonathanSolvesProblems/twinform-docs/issues/new/choose).
Issues are public, so never paste a password, ServiceNow credentials, your instance address or
anything your requesters entered.

The pages are generated from the app's own documentation; a change goes there first, then here.
