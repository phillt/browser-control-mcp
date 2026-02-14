import type { ServerMessageRequest } from "@browser-control-mcp/common";
import { WebsocketClient } from "./client";
import { isCommandAllowed, isDomainInDenyList, COMMAND_TO_TOOL_ID, addAuditLogEntry } from "./extension-config";

export class MessageHandler {
  private client: WebsocketClient;

  constructor(client: WebsocketClient) {
    this.client = client;
  }

  public async handleDecodedMessage(req: ServerMessageRequest): Promise<void> {
    const isAllowed = await isCommandAllowed(req.cmd);
    if (!isAllowed) {
      throw new Error(`Command '${req.cmd}' is disabled in extension settings`);
    }

    this.addAuditLogForReq(req).catch((error) => {
      console.error("Failed to add audit log entry:", error);
    });

    switch (req.cmd) {
      case "open-tab":
        await this.openUrl(req.correlationId, req.url);
        break;
      case "close-tabs":
        await this.closeTabs(req.correlationId, req.tabIds);
        break;
      case "get-tab-list":
        await this.sendTabs(req.correlationId);
        break;
      case "get-browser-recent-history":
        await this.sendRecentHistory(req.correlationId, req.searchQuery);
        break;
      case "get-tab-content":
        await this.sendTabsContent(req.correlationId, req.tabId, req.offset);
        break;
      case "reorder-tabs":
        await this.reorderTabs(req.correlationId, req.tabOrder);
        break;
      case "find-highlight":
        await this.findAndHighlightText(
          req.correlationId,
          req.tabId,
          req.queryPhrase
        );
        break;
      case "group-tabs":
        await this.groupTabs(
          req.correlationId,
          req.tabIds,
          req.isCollapsed,
          req.groupColor as browser.tabGroups.Color,
          req.groupTitle
        );
        break;
      case "get-accessibility-snapshot":
        await this.sendAccessibilitySnapshot(req.correlationId, req.tabId, req.chunkNumber);
        break;
      default:
        const _exhaustiveCheck: never = req;
        console.error("Invalid message received:", req);
    }
  }

  private async addAuditLogForReq(req: ServerMessageRequest) {
    // Get the URL in context (either from param or from the tab)
    let contextUrl: string | undefined;
    if ("url" in req && req.url) {
      contextUrl = req.url;
    }
    if ("tabId" in req) {
      try {
        const tab = await browser.tabs.get(req.tabId);
        contextUrl = tab.url;
      } catch (error) {
        console.error("Failed to get tab URL for audit log:", error);
      }
    }

    const toolId = COMMAND_TO_TOOL_ID[req.cmd];
    const auditEntry = {
      toolId,
      command: req.cmd,
      timestamp: Date.now(),
      url: contextUrl
    };
    
    await addAuditLogEntry(auditEntry);
  }

  private async openUrl(correlationId: string, url: string): Promise<void> {
    if (!url.startsWith("https://")) {
      console.error("Invalid URL:", url);
      throw new Error("Invalid URL");
    }

    if (await isDomainInDenyList(url)) {
      throw new Error("Domain in user defined deny list");
    }

    const tab = await browser.tabs.create({
      url,
    });

    await this.client.sendResourceToServer({
      resource: "opened-tab-id",
      correlationId,
      tabId: tab.id,
    });
  }

  private async closeTabs(
    correlationId: string,
    tabIds: number[]
  ): Promise<void> {
    await browser.tabs.remove(tabIds);
    await this.client.sendResourceToServer({
      resource: "tabs-closed",
      correlationId,
    });
  }

  private async sendTabs(correlationId: string): Promise<void> {
    const tabs = await browser.tabs.query({});
    await this.client.sendResourceToServer({
      resource: "tabs",
      correlationId,
      tabs,
    });
  }

  private async sendRecentHistory(
    correlationId: string,
    searchQuery: string | null = null
  ): Promise<void> {
    const historyItems = await browser.history.search({
      text: searchQuery ?? "", // Search for all URLs (empty string matches everything)
      maxResults: 200, // Limit to 200 results
      startTime: 0, // Search from the beginning of time
    });
    const filteredHistoryItems = historyItems.filter((item) => {
      return !!item.url;
    });
    await this.client.sendResourceToServer({
      resource: "history",
      correlationId,
      historyItems: filteredHistoryItems,
    });
  }

  // Check that the user has granted permission to access the URL's domain.
  // This will open the options page with a URL parameter to request permission
  // and throw an error to indicate that the request cannot proceed until permission is granted.
  private async checkForUrlPermission(url: string | undefined): Promise<void> {
    if (url) {
      const origin = new URL(url).origin;
      const granted = await browser.permissions.contains({
        origins: [`${origin}/*`],
      });

      if (!granted) {
        // Open the options page with a URL parameter to request permission:
        const optionsUrl = browser.runtime.getURL("options.html");
        const urlWithParams = `${optionsUrl}?requestUrl=${encodeURIComponent(
          url
        )}`;

        await browser.tabs.create({ url: urlWithParams });
        throw new Error(
          `The user has not yet granted permission to access the domain "${origin}". A dialog is now being opened to request permission. If the user grants permission, you can try the request again.`
        );
      }
    }
  }

  private async checkForGlobalPermission(permissions: string[]): Promise<void> {
    const granted = await browser.permissions.contains({
      permissions,
    });

    if (!granted) {
      // Open the options page with a URL parameter to request permission:
      const optionsUrl = browser.runtime.getURL("options.html");
      const urlWithParams = `${optionsUrl}?requestPermissions=${encodeURIComponent(
        JSON.stringify(permissions)
      )}`;

      await browser.tabs.create({ url: urlWithParams });
      throw new Error(
        `The user has not yet granted permission for the following operations: ${permissions.join(
          ", "
        )}. A dialog is now being opened to request permission. If the user grants permission, you can try the request again.`
      );
    }
  }

  private async sendTabsContent(
    correlationId: string,
    tabId: number,
    offset?: number
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);
    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForUrlPermission(tab.url);

    const MAX_CONTENT_LENGTH = 50_000;
    const results = await browser.tabs.executeScript(tabId, {
      code: `
      (function () {
        function getLinks() {
          const linkElements = document.querySelectorAll('a[href]');
          return Array.from(linkElements).map(el => ({
            url: el.href,
            text: el.innerText.trim() || el.getAttribute('aria-label') || el.getAttribute('title') || ''
          })).filter(link => link.text !== '' && link.url.startsWith('https://') && !link.url.includes('#'));
        }

        function getTextContent() {
          let isTruncated = false;
          let text = document.body.innerText.substring(${Number(offset) || 0});
          if (text.length > ${MAX_CONTENT_LENGTH}) {
            text = text.substring(0, ${MAX_CONTENT_LENGTH});
            isTruncated = true;
          }
          return {
            text, isTruncated
          }
        }

        const textContent = getTextContent();

        return {
          links: getLinks(),
          fullText: textContent.text,
          isTruncated: textContent.isTruncated,
          totalLength: document.body.innerText.length
        };
      })();
    `,
    });
    const { isTruncated, fullText, links, totalLength } = results[0];
    await this.client.sendResourceToServer({
      resource: "tab-content",
      tabId,
      correlationId,
      isTruncated,
      fullText,
      links,
      totalLength,
    });
  }

  private async reorderTabs(
    correlationId: string,
    tabOrder: number[]
  ): Promise<void> {
    // Reorder the tabs sequentially
    for (let newIndex = 0; newIndex < tabOrder.length; newIndex++) {
      const tabId = tabOrder[newIndex];
      await browser.tabs.move(tabId, { index: newIndex });
    }
    await this.client.sendResourceToServer({
      resource: "tabs-reordered",
      correlationId,
      tabOrder,
    });
  }

  private async findAndHighlightText(
    correlationId: string,
    tabId: number,
    queryPhrase: string
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);

    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForGlobalPermission(["find"]);

    const findResults = await browser.find.find(queryPhrase, {
      tabId,
      caseSensitive: true,
    });

    // If there are results, highlight them
    if (findResults.count > 0) {
      // But first, activate the tab. In firefox, this would also enable
      // auto-scrolling to the highlighted result.
      await browser.tabs.update(tabId, { active: true });
      browser.find.highlightResults({
        tabId,
      });
    }

    await this.client.sendResourceToServer({
      resource: "find-highlight-result",
      correlationId,
      noOfResults: findResults.count,
    });
  }

  private async groupTabs(
    correlationId: string,
    tabIds: number[],
    isCollapsed: boolean,
    groupColor: browser.tabGroups.Color,
    groupTitle: string
  ): Promise<void> {
    const groupId = await browser.tabs.group({
      tabIds,
    });

    let tabGroup = await browser.tabGroups.update(groupId, {
      collapsed: isCollapsed,
      color: groupColor,
      title: groupTitle,
    });

    await this.client.sendResourceToServer({
      resource: "new-tab-group",
      correlationId,
      groupId: tabGroup.id,
    });
  }

  private async sendAccessibilitySnapshot(
    correlationId: string,
    tabId: number,
    chunkNumber: number
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);
    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForUrlPermission(tab.url);

    const MAX_CHUNK_SIZE = 50_000;
    const results = await browser.tabs.executeScript(tabId, {
      code: `
      (function() {
        var TAG_ROLES = {
          BUTTON: 'button', IMG: 'img', NAV: 'navigation', MAIN: 'main',
          HEADER: 'banner', FOOTER: 'contentinfo', ASIDE: 'complementary',
          FORM: 'form', TABLE: 'table', TR: 'row', TH: 'columnheader',
          TD: 'cell', UL: 'list', OL: 'list', LI: 'listitem',
          SELECT: 'combobox', TEXTAREA: 'textbox', ARTICLE: 'article',
          DIALOG: 'dialog', DETAILS: 'group', SUMMARY: 'button',
          PROGRESS: 'progressbar', METER: 'meter'
        };

        var HEADING_TAGS = { H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 };

        function getRole(el) {
          var tag = el.tagName;
          if (tag in HEADING_TAGS) return 'heading';
          if (tag in TAG_ROLES) return TAG_ROLES[tag];
          if (tag === 'A') return el.hasAttribute('href') ? 'link' : null;
          if (tag === 'INPUT') {
            var type = (el.getAttribute('type') || 'text').toLowerCase();
            if (type === 'hidden') return null;
            var inputMap = {
              checkbox: 'checkbox', radio: 'radio', button: 'button',
              submit: 'button', reset: 'button', image: 'button',
              range: 'slider', search: 'searchbox'
            };
            return inputMap[type] || 'textbox';
          }
          if (tag === 'SECTION') {
            return (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) ? 'region' : null;
          }
          return null;
        }

        function isVisible(el) {
          if (el.getAttribute('aria-hidden') === 'true') return false;
          var style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          return true;
        }

        function getAccessibleName(el) {
          var ariaLabel = el.getAttribute('aria-label');
          if (ariaLabel) return ariaLabel.trim();

          var labelledBy = el.getAttribute('aria-labelledby');
          if (labelledBy) {
            var parts = labelledBy.split(/\\s+/).map(function(id) {
              var ref = document.getElementById(id);
              return ref ? ref.textContent.trim() : '';
            }).filter(Boolean);
            if (parts.length) return parts.join(' ');
          }

          var tag = el.tagName;
          if (tag === 'IMG') {
            var alt = el.getAttribute('alt');
            if (alt !== null) return alt.trim();
          }

          if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
            var id = el.getAttribute('id');
            if (id) {
              var label = document.querySelector('label[for="' + CSS.escape(id) + '"]');
              if (label) return label.textContent.trim();
            }
            var placeholder = el.getAttribute('placeholder');
            if (placeholder) return placeholder.trim();
          }

          var title = el.getAttribute('title');
          if (title) return title.trim();

          var textTags = ['BUTTON', 'A', 'SUMMARY', 'LI',
            'H1', 'H2', 'H3', 'H4', 'H5', 'H6'];
          if (textTags.indexOf(tag) !== -1) {
            var text = el.textContent.trim();
            if (text.length > 200) text = text.substring(0, 200) + '...';
            return text;
          }

          return '';
        }

        function getStates(el) {
          var states = [];
          if (el.disabled) states.push('disabled');
          if (el.checked) states.push('checked');
          if (el.required) states.push('required');
          if (el.readOnly) states.push('readonly');
          var ariaExpanded = el.getAttribute('aria-expanded');
          if (ariaExpanded === 'true') states.push('expanded');
          else if (ariaExpanded === 'false') states.push('collapsed');
          var ariaSelected = el.getAttribute('aria-selected');
          if (ariaSelected === 'true') states.push('selected');
          var ariaPressed = el.getAttribute('aria-pressed');
          if (ariaPressed === 'true') states.push('pressed');
          return states;
        }

        function getAttributes(el, role) {
          var attrs = [];
          if (role === 'heading') {
            attrs.push('level=' + HEADING_TAGS[el.tagName]);
          }
          if (role === 'link' && el.href) {
            attrs.push('url=' + el.href);
          }
          if (role === 'textbox' || role === 'searchbox' || role === 'combobox') {
            var val = (el.value || '').substring(0, 100);
            if (val) attrs.push('value=' + val);
          }
          return attrs;
        }

        function buildTree(node, depth) {
          var lines = [];
          var children = node.childNodes;
          for (var i = 0; i < children.length; i++) {
            var child = children[i];
            if (child.nodeType === Node.TEXT_NODE) {
              var text = child.textContent.trim();
              if (text) {
                if (text.length > 200) text = text.substring(0, 200) + '...';
                lines.push('  '.repeat(depth) + '- text "' + text.replace(/"/g, '\\\\"') + '"');
              }
              continue;
            }
            if (child.nodeType !== Node.ELEMENT_NODE) continue;
            var el = child;
            if (!isVisible(el)) continue;
            var role = getRole(el);
            if (role) {
              var name = getAccessibleName(el);
              var states = getStates(el);
              var attrs = getAttributes(el, role);
              var allAttrs = attrs.concat(states);
              var line = '  '.repeat(depth) + '- ' + role;
              if (name) line += ' "' + name.replace(/"/g, '\\\\"') + '"';
              if (allAttrs.length) line += ' [' + allAttrs.join(', ') + ']';
              lines.push(line);
              var childLines = buildTree(el, depth + 1);
              if (childLines.length) lines = lines.concat(childLines);
            } else {
              var childLines = buildTree(el, depth);
              if (childLines.length) lines = lines.concat(childLines);
            }
          }
          return lines;
        }

        var fullText = buildTree(document.body, 0).join('\\n');
        var totalLength = fullText.length;
        var totalChunks = Math.ceil(totalLength / ${MAX_CHUNK_SIZE}) || 1;
        var chunkNumber = ${chunkNumber};
        var start = (chunkNumber - 1) * ${MAX_CHUNK_SIZE};
        var snapshot = fullText.substring(start, start + ${MAX_CHUNK_SIZE});
        return { snapshot: snapshot, chunkNumber: chunkNumber, totalChunks: totalChunks, totalLength: totalLength };
      })();
      `,
    });

    const { snapshot, chunkNumber: chunk, totalChunks, totalLength } = results[0];
    await this.client.sendResourceToServer({
      resource: "accessibility-snapshot",
      tabId,
      correlationId,
      snapshot,
      chunkNumber: chunk,
      totalChunks,
      totalLength,
    });
  }
}
