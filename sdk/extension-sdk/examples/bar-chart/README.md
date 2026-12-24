# Bar chart block

An editor block: type `/bar` in the Distral editor to insert a chart, then edit
its `label: value` lines. Readers see the chart; the page keeps plain Markdown,
so Git, exports and other editors show the lines as a code block.

It needs no permission, because a block only sees its own fence. "Sort largest
first" shows how an editable block changes its own source: it sends
`distral.update(...)`, which changes the draft, and the person saves the page.

```sh
npm install
PUBLIC_URL=http://localhost:4002 npm start
```
