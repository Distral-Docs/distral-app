# Linear example

Creates Linear issues from a page's unchecked tasks (the `create_issues` tool),
and attaches a page to each issue it names when the page is saved.

It is an example to start from, tested against a stand-in for Linear's API.

Run it as in [starter](../starter), with two more settings:

- `LINEAR_API_KEY`: a personal API key from Linear.
- `LINEAR_TEAM_KEYS`: the teams whose issues to look for, such as `ENG,OPS`.
  Without it no page is attached. Other text like `UTF-8` isn't an issue key.

Everyone who can see the issue sees the page's title and address. Opening the
page still needs access to it in Distral.
