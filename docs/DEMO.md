# Building a static replay

[Back to the project](../README.md) · [Using the app](USING.md)

## An online demo

Nothing runs online: the agents need your computer. What can go online is a replay. `scripts/build-demo.js` turns a few saved runs into a static page: a short set of slides for each run, then the app's own page replaying the run, sped up to about a minute and a half. Nothing on it can start, answer or stop anything.

```
node scripts/build-demo.js demo/demo.json docs/demo
```

`demo/demo.json` names the run folders and the slides (`title`, `text`, an optional `image`). Home folder paths are taken out of everything copied, and the script then lists every line that still looks personal (a path, an email address, a key, or a word you add under `watch`), for you to read before you publish the folder, for example with GitHub Pages.
