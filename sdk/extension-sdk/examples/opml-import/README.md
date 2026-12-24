# OPML import

Adds **OPML outlines** to Distral's Import. Put your `.opml` files in a ZIP and
pick "OPML outlines" under **Comes from**. Each file becomes a page named after
the outline's title, with one page under it for each top-level item; deeper
items become that page's nested list, and notes come along as text.

It needs only `import:files`. Run it like the [starter](../starter):

```sh
npm install
PUBLIC_URL=http://localhost:4001 npm start
```
