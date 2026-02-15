import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { BrowserAPI } from "./browser-api";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

const mcpServer = new McpServer({
  name: "BrowserControl",
  version: "1.5.1",
});

mcpServer.tool(
  "open-browser-tab",
  "Open a new tab in the user's browser (useful when the user asks to open a website)",
  { url: z.string() },
  async ({ url }) => {
    const openedTabId = await browserApi.openTab(url);
    if (openedTabId !== undefined) {
      return {
        content: [
          {
            type: "text",
            text: `${url} opened in tab id ${openedTabId}`,
          },
        ],
      };
    } else {
      return {
        content: [{ type: "text", text: "Failed to open tab", isError: true }],
      };
    }
  }
);

mcpServer.tool(
  "close-browser-tabs",
  "Close tabs in the user's browser by tab IDs",
  { tabIds: z.array(z.number()) },
  async ({ tabIds }) => {
    await browserApi.closeTabs(tabIds);
    return {
      content: [{ type: "text", text: "Closed tabs" }],
    };
  }
);

mcpServer.tool(
  "get-list-of-open-tabs",
  "Get the list of open tabs in the user's browser",
  {},
  async () => {
    const openTabs = await browserApi.getTabList();
    return {
      content: openTabs.map((tab) => {
        let lastAccessed = "unknown";
        if (tab.lastAccessed) {
          lastAccessed = dayjs(tab.lastAccessed).fromNow(); // LLM-friendly time ago
        }
        return {
          type: "text",
          text: `tab id=${tab.id}, tab url=${tab.url}, tab title=${tab.title}, last accessed=${lastAccessed}`,
        };
      }),
    };
  }
);

mcpServer.tool(
  "get-recent-browser-history",
  "Get the list of recent browser history (to get all, don't use searchQuery)",
  { searchQuery: z.string().optional() },
  async ({ searchQuery }) => {
    const browserHistory = await browserApi.getBrowserRecentHistory(
      searchQuery
    );
    if (browserHistory.length > 0) {
      return {
        content: browserHistory.map((item) => {
          let lastVisited = "unknown";
          if (item.lastVisitTime) {
            lastVisited = dayjs(item.lastVisitTime).fromNow(); // LLM-friendly time ago
          }
          return {
            type: "text",
            text: `url=${item.url}, title="${item.title}", lastVisitTime=${lastVisited}`,
          };
        }),
      };
    } else {
      // If nothing was found for the search query, hint the AI to list
      // all the recent history items instead.
      const hint = searchQuery ? "Try without a searchQuery" : "";
      return { content: [{ type: "text", text: `No history found. ${hint}` }] };
    }
  }
);

mcpServer.tool(
  "get-tab-web-content",
  `
    Get the full text content of the webpage and the list of links in the webpage, by tab ID. 
    Use "offset" only for larger documents when the first call was truncated and if you require more content in order to assist the user.
  `,
  { tabId: z.number(), offset: z.number().default(0) },
  async ({ tabId, offset }) => {
    const content = await browserApi.getTabContent(tabId, offset);
    let links: { type: "text"; text: string }[] = [];
    if (offset === 0) {
      // Only include the links if offset is 0 (default value). Otherwise, we can
      // assume this is not the first call. Adding the links again would be redundant.
      links = content.links.map((link: { text: string; url: string }) => {
        return {
          type: "text",

          text: `Link text: ${link.text}, Link URL: ${link.url}`,
        };
      });
    }

    let text = content.fullText;
    let hint: { type: "text"; text: string }[] = [];
    if (content.isTruncated || offset > 0) {
      // If the content is truncated, add a "tip" suggesting
      // that another tool, search in page, can be used to
      // discover additional data.
      const rangeString = `${offset}-${offset + text.length}`;
      hint = [
        {
          type: "text",
          text:
            `The following text content is truncated due to size (includes character range ${rangeString} out of ${content.totalLength}). ` +
            "If you want to read characters beyond this range, please use the 'get-tab-web-content' tool with an offset. ",
        },
      ];
    }

    return {
      content: [...hint, { type: "text", text }, ...links],
    };
  }
);

mcpServer.tool(
  "reorder-browser-tabs",
  "Change the order of open browser tabs",
  { tabOrder: z.array(z.number()) },
  async ({ tabOrder }) => {
    const newOrder = await browserApi.reorderTabs(tabOrder);
    return {
      content: [
        { type: "text", text: `Tabs reordered: ${newOrder.join(", ")}` },
      ],
    };
  }
);

mcpServer.tool(
  "find-highlight-in-browser-tab",
  "Find and highlight text in a browser tab (use a query phrase that exists in the web content)",
  { tabId: z.number(), queryPhrase: z.string() },
  async ({ tabId, queryPhrase }) => {
    const noOfResults = await browserApi.findHighlight(tabId, queryPhrase);
    return {
      content: [
        {
          type: "text",
          text: `Number of results found and highlighted in the tab: ${noOfResults}`,
        },
      ],
    };
  }
);

mcpServer.tool(
  "group-browser-tabs",
  "Organize opened browser tabs in a new tab group",
  {
    tabIds: z.array(z.number()),
    isCollapsed: z.boolean().default(false),
    groupColor: z
      .enum([
        "grey",
        "blue",
        "red",
        "yellow",
        "green",
        "pink",
        "purple",
        "cyan",
        "orange",
      ])
      .default("grey"),
    groupTitle: z.string().default("New Group"),
  },
  async ({ tabIds, isCollapsed, groupColor, groupTitle }) => {
    const groupId = await browserApi.groupTabs(
      tabIds,
      isCollapsed,
      groupColor,
      groupTitle
    );
    return {
      content: [
        {
          type: "text",
          text: `Created tab group "${groupTitle}" with ${tabIds.length} tabs (group ID: ${groupId})`,
        },
      ],
    };
  }
);

mcpServer.tool(
  "get-tab-accessibility-snapshot",
  `
    Get an accessibility tree snapshot of a web page by tab ID.
    Returns a structured text representation showing roles, names, states, landmarks, links, buttons, and images — similar to what a screen reader sees.
    For large pages, the snapshot is chunked. If totalChunks > 1, use "get-tab-accessibility-snapshot-chunk" to fetch additional chunks.
    For complex pages with many elements, consider using "get-tab-accessibility-overview" first to see a compact landmark overview, then drill into specific sections with "get-tab-accessibility-section".
  `,
  { tabId: z.number() },
  async ({ tabId }) => {
    const result = await browserApi.getAccessibilitySnapshot(tabId, 1);
    const hint: { type: "text"; text: string }[] = [];
    if (result.totalChunks > 1) {
      hint.push({
        type: "text",
        text: `This is chunk 1 of ${result.totalChunks} (total length: ${result.totalLength} characters). Use "get-tab-accessibility-snapshot-chunk" with chunkNumber to fetch additional chunks. Tip: For large pages, use "get-tab-accessibility-overview" to see a compact section summary first.`,
      });
    }
    return {
      content: [...hint, { type: "text", text: result.snapshot }],
    };
  }
);

mcpServer.tool(
  "get-tab-accessibility-snapshot-chunk",
  "Get a specific chunk of an accessibility tree snapshot (use after get-tab-accessibility-snapshot or get-tab-accessibility-section indicates multiple chunks). Optionally scope to a section by providing ref.",
  { tabId: z.number(), chunkNumber: z.number(), ref: z.number().optional() },
  async ({ tabId, chunkNumber, ref }) => {
    if (ref !== undefined) {
      const result = await browserApi.getAccessibilitySection(tabId, ref, chunkNumber);
      return {
        content: [
          {
            type: "text",
            text: `Section ref=${ref}, chunk ${result.chunkNumber} of ${result.totalChunks} (total length: ${result.totalLength} characters).`,
          },
          { type: "text", text: result.snapshot },
        ],
      };
    }
    const result = await browserApi.getAccessibilitySnapshot(tabId, chunkNumber);
    return {
      content: [
        {
          type: "text",
          text: `Chunk ${result.chunkNumber} of ${result.totalChunks} (total length: ${result.totalLength} characters).`,
        },
        { type: "text", text: result.snapshot },
      ],
    };
  }
);

mcpServer.tool(
  "get-tab-accessibility-overview",
  `
    Get a compact overview of a web page's landmark sections (navigation, main, banner, sidebar, footer, etc.) with hints about what's inside each.
    Use this first on complex pages to see a "table of contents" with ref numbers, then drill into specific sections with "get-tab-accessibility-section".
    Each section shows its landmark role, name, and a summary of interactive elements and headings inside it.
    Ref numbers are globally consistent with the full accessibility snapshot, so elements can be clicked/typed immediately.
  `,
  { tabId: z.number() },
  async ({ tabId }) => {
    const result = await browserApi.getAccessibilityOverview(tabId);
    return {
      content: [{ type: "text", text: result.overview }],
    };
  }
);

mcpServer.tool(
  "get-tab-accessibility-section",
  `
    Get the full accessibility tree for a specific section of the page, identified by its ref number from the overview or snapshot.
    Returns the same detailed format as get-tab-accessibility-snapshot but scoped to just that element's subtree.
    Ref numbers are globally consistent — you can use click/type/etc. tools immediately on any ref from the result.
    For large sections, the result is chunked. If totalChunks > 1, use "get-tab-accessibility-snapshot-chunk" with the same ref to fetch additional chunks.
  `,
  { tabId: z.number(), ref: z.number() },
  async ({ tabId, ref }) => {
    const result = await browserApi.getAccessibilitySection(tabId, ref, 1);
    const hint: { type: "text"; text: string }[] = [];
    if (result.totalChunks > 1) {
      hint.push({
        type: "text",
        text: `This is chunk 1 of ${result.totalChunks} (total length: ${result.totalLength} characters). Use "get-tab-accessibility-snapshot-chunk" with chunkNumber and ref=${ref} to fetch additional chunks.`,
      });
    }
    return {
      content: [...hint, { type: "text", text: result.snapshot }],
    };
  }
);

mcpServer.tool(
  "click-page-element",
  "Click an element on the page identified by its ref number from the accessibility snapshot. Works with buttons, links, checkboxes, and radio buttons.",
  { tabId: z.number(), ref: z.number() },
  async ({ tabId, ref }) => {
    const result = await browserApi.clickPageElement(tabId, ref);
    return {
      content: [{ type: "text", text: result.description, isError: !result.success }],
    };
  }
);

mcpServer.tool(
  "type-into-page-element",
  "Type text into a text input element identified by its ref number from the accessibility snapshot. Replaces any existing content. Works with textbox, searchbox, and textarea elements.",
  { tabId: z.number(), ref: z.number(), text: z.string() },
  async ({ tabId, ref, text }) => {
    const result = await browserApi.typeIntoPageElement(tabId, ref, text);
    return {
      content: [{ type: "text", text: result.description, isError: !result.success }],
    };
  }
);

mcpServer.tool(
  "select-page-option",
  "Select an option from a dropdown/combobox element identified by its ref number from the accessibility snapshot. Use the option value attribute or text content.",
  { tabId: z.number(), ref: z.number(), value: z.string() },
  async ({ tabId, ref, value }) => {
    const result = await browserApi.selectPageOption(tabId, ref, value);
    return {
      content: [{ type: "text", text: result.description, isError: !result.success }],
    };
  }
);

mcpServer.tool(
  "clear-page-input",
  "Clear the content of a text input element identified by its ref number from the accessibility snapshot. Works with textbox, searchbox, and textarea elements.",
  { tabId: z.number(), ref: z.number() },
  async ({ tabId, ref }) => {
    const result = await browserApi.clearPageInput(tabId, ref);
    return {
      content: [{ type: "text", text: result.description, isError: !result.success }],
    };
  }
);

mcpServer.tool(
  "press-page-key",
  `Simulate a keyboard event on an element identified by its ref number from the accessibility snapshot.
Use standard KeyboardEvent.key names (e.g. "Enter", "Tab", "Escape", "ArrowDown", "Backspace", "a", "1").
Combine modifiers with "+": "Shift+Tab", "Control+a", "Alt+F4".
Modifier aliases: Control/Ctrl, Meta/Cmd/Command (case-insensitive).
Special behavior: Enter submits forms or clicks links/buttons; Tab/Shift+Tab moves focus; Escape closes dialogs; Space clicks buttons/checkboxes.`,
  { tabId: z.number(), ref: z.number(), key: z.string() },
  async ({ tabId, ref, key }) => {
    const result = await browserApi.pressPageKey(tabId, ref, key);
    return {
      content: [{ type: "text", text: result.description, isError: !result.success }],
    };
  }
);

const browserApi = new BrowserAPI();
browserApi.init().catch((err) => {
  console.error("Browser API init error", err);
  process.exit(1);
});

const transport = new StdioServerTransport();
mcpServer.connect(transport).catch((err) => {
  console.error("MCP Server connection error", err);
  process.exit(1);
});

process.stdin.on("close", () => {
  browserApi.close();
  mcpServer.close();
  process.exit(0);
});
