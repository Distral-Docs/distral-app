# Starter extension

The smallest useful Distral extension: an MCP tool that counts the words in a
page (with the `pages:read` grant) and an event handler that logs new pages.
Copy this folder to start your own.

1. Change `id`, `name`, `publisher` and `description` in `extension.ts`.
2. Run it where Distral can reach it, with `PUBLIC_URL` set to its public
   address (HTTPS, or `http://localhost` while you develop next to a local
   Distral):

   ```sh
   npm install
   PUBLIC_URL=http://localhost:4000 npm start
   ```

3. In Distral, an admin opens **Extensions → Add**, pastes the manifest from
   `http://localhost:4000/distral-extension.json`, turns it on and grants the
   permissions. Distral shows a signing secret once: restart the service with
   `DISTRAL_SIGNING_SECRET` set to it.
4. Ask your assistant to count the words in a page. The tool is listed as
   `example_starter__count_words`.

`package.json` points at the SDK in this repository (`file:../..`), because the
SDK isn't on npm yet; build it first with `npm run build` in `sdk/extension-sdk`.
`npm start` runs the TypeScript directly with `tsx`.
