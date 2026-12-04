# Zugoid for OpenCode Desktop

Open a Zugoid Server in a panel and use its MCP tools in the current OpenCode chat. This beta has been tested with OpenCode Desktop 2.4.4 on macOS.

## Install the beta from GitHub

```sh
opencode plugin add 'github:inchidev/zugoid-opencode#v0.1.0-beta.1'
```

1. Open a chat in OpenCode Desktop and click the Zugoid logo near the bottom-left edge of the window.
2. Add your Zugoid Server by pasting a Server or page URL. Sign in inside the panel.
3. Choose **Connect MCP** and review the requested access. The beta asks to read tasks and Data. Your Member needs **Connect MCP clients** and the relevant read permissions.
4. Ask OpenCode to list tasks on the selected Server. Choose another Server in the panel to switch the current chat. Other chats keep their own selection.

Use [Connected apps](https://zugoid.com/docs/agents/mcp#manage-and-revoke-connections) on your Server to revoke access.
