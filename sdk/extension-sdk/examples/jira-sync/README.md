# Jira example

Creates Jira Cloud issues from a page's unchecked tasks (the `create_issues`
tool), and links a page from each issue it names when the page is saved.

It is an example to start from, tested against a stand-in for Jira's API.

Run it as in [starter](../starter), with four more settings:

- `JIRA_BASE_URL`: your site, such as `https://team.atlassian.net`.
- `JIRA_EMAIL` and `JIRA_API_TOKEN`: the account it acts as, and its API token.
- `JIRA_PROJECT_KEYS`: the projects whose issues to look for, such as `OPS,ENG`.
  Without it no page is linked. Other text like `UTF-8` isn't an issue key.

Everyone who can see the issue sees the page's title and address. Opening the
page still needs access to it in Distral.
