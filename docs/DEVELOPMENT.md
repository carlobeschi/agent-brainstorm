# Development and testing

[Back to the project](../README.md) · [Using the app](USING.md)

## Develop

```sh
npm ci
npx playwright install chromium
npm run check   # lint, type check, tests
```

The tests drive the real app and page against fake agents (`tests/fixtures/brainstorm/fake.js`); study mode's tests use `examples/study/fake-agent.js` and need no browser. They never call a model, so they are free and offline.

## Study mode

For research: the same brief done three ways (one agent alone in one pass; the same agent alone through research, ideas, scoring, build, reviews in fresh sessions, refinement and a final choice; a group through this app's own steps), then a blind A/B export for people to judge. A frozen manifest, a record of every call (what it saw, what it replied, time, tokens and cost or "unknown"), limits that stop a study, resume, a failed call retried only when a person authorises it (with a preview first, every attempt kept and counted), an audit of the logs, derived studies when the setup changes, one renderer for every package, and people's votes kept apart from the agents'. Command line only: `node app/study.js`. It never runs real agents without `--real`. Try it offline with fake agents: `node app/study.js example`. Everything is in [docs/STUDY.md](STUDY.md).
