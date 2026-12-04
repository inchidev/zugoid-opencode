# Zugoid for OpenCode Desktop

Open a Zugoid Server in a panel and use its MCP tools in the current OpenCode chat. This beta has been tested with OpenCode Desktop 2.4.4 on macOS.

## Install the beta

```sh
opencode plugin add @zugoid/opencode
```

1. Click the Zugoid logo near the bottom-left edge of the OpenCode Desktop window. You can connect before starting a chat.
2. Add your Zugoid Server by pasting a Server or page URL. Sign in inside the panel.
3. Choose **Connect MCP** and review the requested access. The beta asks to read tasks and Data. Your Member needs **Connect MCP clients** and the relevant read permissions.
4. Open a chat, choose the Server in the panel and ask OpenCode to list tasks. Other chats keep their own selection.

Use [Connected apps](https://zugoid.com/docs/agents/mcp#manage-and-revoke-connections) on your Server to revoke access.
