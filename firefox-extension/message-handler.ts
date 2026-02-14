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
      case "click-page-element":
        await this.clickPageElement(req.correlationId, req.tabId, req.ref);
        break;
      case "type-into-page-element":
        await this.typeIntoPageElement(req.correlationId, req.tabId, req.ref, req.text);
        break;
      case "select-page-option":
        await this.selectPageOption(req.correlationId, req.tabId, req.ref, req.value);
        break;
      case "clear-page-input":
        await this.clearPageInput(req.correlationId, req.tabId, req.ref);
        break;
      case "press-page-key":
        await this.pressPageKey(req.correlationId, req.tabId, req.ref, req.key);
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
        ${MessageHandler.getElementFinderScript()}

        function getAccessibleName(el) {
          var ariaLabel = el.getAttribute('aria-label');
          if (ariaLabel) return ariaLabel.trim();

          var labelledBy = el.getAttribute('aria-labelledby');
          if (labelledBy) {
            var parts = labelledBy.split(/\\s+/).map(function(id) {
              var labelRef = document.getElementById(id);
              return labelRef ? labelRef.textContent.trim() : '';
            }).filter(Boolean);
            if (parts.length) return parts.join(' ');
          }

          var tag = el.tagName;
          if (tag === 'IMG') {
            var alt = el.getAttribute('alt');
            if (alt !== null) return alt.trim();
          }

          if (tag === 'OPTION') {
            return (el.textContent || '').trim();
          }

          if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' ||
              el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') {
            var id = el.getAttribute('id');
            if (id) {
              var label = document.querySelector('label[for="' + CSS.escape(id) + '"]');
              if (label) return label.textContent.trim();
            }
            var placeholder = el.getAttribute('placeholder');
            if (placeholder) return placeholder.trim();
            var dataPlaceholder = el.getAttribute('data-placeholder');
            if (dataPlaceholder) return dataPlaceholder.trim();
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
          if (el.selected) states.push('selected');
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
            var val;
            if (typeof el.value === 'string') {
              val = el.value.substring(0, 100);
            } else {
              val = (el.textContent || '').trim().substring(0, 100);
            }
            if (val) attrs.push('value=' + val);
          }
          if (role === 'option') {
            var optVal = el.getAttribute('value');
            if (optVal !== null) attrs.push('value=' + optVal);
          }
          return attrs;
        }

        function buildTree(node, depth, counter) {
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
              counter.ref++;
              var name = getAccessibleName(el);
              var states = getStates(el);
              var attrs = getAttributes(el, role);
              var allAttrs = attrs.concat(states);
              var line = '  '.repeat(depth) + '[' + counter.ref + '] ' + role;
              if (name) line += ' "' + name.replace(/"/g, '\\\\"') + '"';
              if (allAttrs.length) line += ' [' + allAttrs.join(', ') + ']';
              lines.push(line);
              var childLines = buildTree(el, depth + 1, counter);
              if (childLines.length) lines = lines.concat(childLines);
            } else {
              var childLines = buildTree(el, depth, counter);
              if (childLines.length) lines = lines.concat(childLines);
            }
          }
          return lines;
        }

        var fullText = buildTree(document.body, 0, { ref: 0 }).join('\\n');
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

  private static getElementFinderScript(): string {
    return `
        var TAG_ROLES = {
          BUTTON: 'button', IMG: 'img', NAV: 'navigation', MAIN: 'main',
          HEADER: 'banner', FOOTER: 'contentinfo', ASIDE: 'complementary',
          FORM: 'form', TABLE: 'table', TR: 'row', TH: 'columnheader',
          TD: 'cell', UL: 'list', OL: 'list', LI: 'listitem',
          SELECT: 'combobox', TEXTAREA: 'textbox', ARTICLE: 'article',
          DIALOG: 'dialog', DETAILS: 'group', SUMMARY: 'button',
          PROGRESS: 'progressbar', METER: 'meter', OPTION: 'option'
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
          if (isContentEditableElement(el)) return 'textbox';
          return null;
        }

        function isVisible(el) {
          if (el.getAttribute('aria-hidden') === 'true') return false;
          var style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          return true;
        }

        function isContentEditableElement(el) {
          var ce = el.getAttribute('contenteditable');
          return ce === 'true' || ce === '';
        }

        function findElementByRef(targetRef) {
          var counter = { ref: 0 };
          function walk(node) {
            var children = node.childNodes;
            for (var i = 0; i < children.length; i++) {
              var child = children[i];
              if (child.nodeType !== Node.ELEMENT_NODE) continue;
              var el = child;
              if (!isVisible(el)) continue;
              var role = getRole(el);
              if (role) {
                counter.ref++;
                if (counter.ref === targetRef) return el;
              }
              var found = walk(el);
              if (found) return found;
            }
            return null;
          }
          return walk(document.body);
        }
    `;
  }

  private async clickPageElement(
    correlationId: string,
    tabId: number,
    ref: number
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);
    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForUrlPermission(tab.url);

    const results = await browser.tabs.executeScript(tabId, {
      code: `
      (function() {
        ${MessageHandler.getElementFinderScript()}

        var el = findElementByRef(${Number(ref)});
        if (!el) {
          return { success: false, description: "Element ref ${Number(ref)} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again." };
        }
        el.click();
        var role = getRole(el);
        var name = el.getAttribute('aria-label') || el.textContent.trim().substring(0, 50) || role;
        return { success: true, description: "Clicked " + role + " element: " + name };
      })();
      `,
    });

    const { success, description } = results[0];
    await this.client.sendResourceToServer({
      resource: "element-interaction-result",
      correlationId,
      success,
      description,
    });
  }

  private async typeIntoPageElement(
    correlationId: string,
    tabId: number,
    ref: number,
    text: string
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);
    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForUrlPermission(tab.url);

    const results = await browser.tabs.executeScript(tabId, {
      code: `
      (function() {
        ${MessageHandler.getElementFinderScript()}

        var el = findElementByRef(${Number(ref)});
        if (!el) {
          return { success: false, description: "Element ref ${Number(ref)} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again." };
        }
        var role = getRole(el);
        if (role !== 'textbox' && role !== 'searchbox' && el.tagName !== 'TEXTAREA') {
          return { success: false, description: "Element ref ${Number(ref)} is a " + role + ", not a text input. Only textbox, searchbox, and textarea elements can be typed into." };
        }
        el.focus();
        if (isContentEditableElement(el)) {
          document.execCommand('selectAll', false, null);
          document.execCommand('insertText', false, ${JSON.stringify(text)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          var nativeInputValueSetter = Object.getOwnPropertyDescriptor(
            el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
            'value'
          ).set;
          nativeInputValueSetter.call(el, ${JSON.stringify(text)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return { success: true, description: "Typed text into " + role + " element" };
      })();
      `,
    });

    const { success, description } = results[0];
    await this.client.sendResourceToServer({
      resource: "element-interaction-result",
      correlationId,
      success,
      description,
    });
  }

  private async selectPageOption(
    correlationId: string,
    tabId: number,
    ref: number,
    value: string
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);
    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForUrlPermission(tab.url);

    const results = await browser.tabs.executeScript(tabId, {
      code: `
      (function() {
        ${MessageHandler.getElementFinderScript()}

        var el = findElementByRef(${Number(ref)});
        if (!el) {
          return { success: false, description: "Element ref ${Number(ref)} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again." };
        }
        var role = getRole(el);
        if (role !== 'combobox' || el.tagName !== 'SELECT') {
          return { success: false, description: "Element ref ${Number(ref)} is a " + role + ", not a select/combobox element." };
        }
        var targetValue = ${JSON.stringify(value)};
        var options = Array.from(el.options);
        var match = options.find(function(opt) {
          return opt.value === targetValue || opt.textContent.trim() === targetValue;
        });
        if (!match) {
          var available = options.map(function(opt) {
            return opt.value + ' ("' + opt.textContent.trim() + '")';
          }).join(', ');
          return { success: false, description: "Option " + JSON.stringify(targetValue) + " not found. Available options: " + available };
        }
        el.value = match.value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return { success: true, description: "Selected option " + JSON.stringify(match.textContent.trim()) + " (value=" + match.value + ")" };
      })();
      `,
    });

    const { success, description } = results[0];
    await this.client.sendResourceToServer({
      resource: "element-interaction-result",
      correlationId,
      success,
      description,
    });
  }

  private async clearPageInput(
    correlationId: string,
    tabId: number,
    ref: number
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);
    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForUrlPermission(tab.url);

    const results = await browser.tabs.executeScript(tabId, {
      code: `
      (function() {
        ${MessageHandler.getElementFinderScript()}

        var el = findElementByRef(${Number(ref)});
        if (!el) {
          return { success: false, description: "Element ref ${Number(ref)} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again." };
        }
        var role = getRole(el);
        if (role !== 'textbox' && role !== 'searchbox' && el.tagName !== 'TEXTAREA') {
          return { success: false, description: "Element ref ${Number(ref)} is a " + role + ", not a text input. Only textbox, searchbox, and textarea elements can be cleared." };
        }
        el.focus();
        if (isContentEditableElement(el)) {
          document.execCommand('selectAll', false, null);
          document.execCommand('delete', false, null);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          var nativeInputValueSetter = Object.getOwnPropertyDescriptor(
            el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
            'value'
          ).set;
          nativeInputValueSetter.call(el, '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return { success: true, description: "Cleared " + role + " element" };
      })();
      `,
    });

    const { success, description } = results[0];
    await this.client.sendResourceToServer({
      resource: "element-interaction-result",
      correlationId,
      success,
      description,
    });
  }

  private async pressPageKey(
    correlationId: string,
    tabId: number,
    ref: number,
    key: string
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);
    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForUrlPermission(tab.url);

    const results = await browser.tabs.executeScript(tabId, {
      code: `
      (function() {
        ${MessageHandler.getElementFinderScript()}

        var el = findElementByRef(${Number(ref)});
        if (!el) {
          return { success: false, description: "Element ref ${Number(ref)} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again." };
        }

        var keyStr = ${JSON.stringify(key)};
        var parts = keyStr.split('+');
        var mainKey = parts.pop();
        var modifierNames = parts.map(function(m) { return m.toLowerCase(); });

        var MODIFIER_ALIASES = {
          'ctrl': 'control', 'cmd': 'meta', 'command': 'meta'
        };
        var ctrlKey = false, shiftKey = false, altKey = false, metaKey = false;
        for (var i = 0; i < modifierNames.length; i++) {
          var mod = MODIFIER_ALIASES[modifierNames[i]] || modifierNames[i];
          if (mod === 'control') ctrlKey = true;
          else if (mod === 'shift') shiftKey = true;
          else if (mod === 'alt') altKey = true;
          else if (mod === 'meta') metaKey = true;
        }

        var KEY_CODE_MAP = {
          'Enter': 13, 'Tab': 9, 'Escape': 27, 'Space': 32, ' ': 32,
          'Backspace': 8, 'Delete': 46,
          'ArrowUp': 38, 'ArrowDown': 40, 'ArrowLeft': 37, 'ArrowRight': 39,
          'Home': 36, 'End': 35, 'PageUp': 33, 'PageDown': 34
        };

        var CODE_MAP = {
          'Enter': 'Enter', 'Tab': 'Tab', 'Escape': 'Escape', 'Space': 'Space', ' ': 'Space',
          'Backspace': 'Backspace', 'Delete': 'Delete',
          'ArrowUp': 'ArrowUp', 'ArrowDown': 'ArrowDown', 'ArrowLeft': 'ArrowLeft', 'ArrowRight': 'ArrowRight',
          'Home': 'Home', 'End': 'End', 'PageUp': 'PageUp', 'PageDown': 'PageDown'
        };

        var keyCode = KEY_CODE_MAP[mainKey] || mainKey.toUpperCase().charCodeAt(0);
        var code = CODE_MAP[mainKey] || (mainKey.length === 1 ? 'Key' + mainKey.toUpperCase() : mainKey);

        var isCharKey = mainKey.length === 1;

        var eventInit = {
          key: mainKey, code: code, keyCode: keyCode, which: keyCode,
          ctrlKey: ctrlKey, shiftKey: shiftKey, altKey: altKey, metaKey: metaKey,
          bubbles: true, cancelable: true
        };

        el.focus();

        var keydownEvent = new KeyboardEvent('keydown', eventInit);
        el.dispatchEvent(keydownEvent);
        var prevented = keydownEvent.defaultPrevented;

        if (isCharKey || mainKey === 'Enter') {
          el.dispatchEvent(new KeyboardEvent('keypress', eventInit));
        }

        if (!prevented) {
          if (mainKey === 'Enter') {
            var form = el.closest('form');
            if (form) {
              if (typeof form.requestSubmit === 'function') {
                form.requestSubmit();
              } else {
                form.submit();
              }
            } else if (el.tagName === 'A' || el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') {
              el.click();
            }
          } else if (mainKey === 'Tab') {
            var focusable = Array.from(document.querySelectorAll(
              'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )).filter(function(e) {
              return e.offsetParent !== null;
            });
            var idx = focusable.indexOf(el);
            if (idx !== -1) {
              var next = shiftKey ? idx - 1 : idx + 1;
              if (next >= 0 && next < focusable.length) {
                focusable[next].focus();
              }
            }
          } else if (mainKey === 'Escape') {
            var dialog = el.closest('dialog[open]');
            if (dialog) {
              dialog.close();
            }
          } else if (mainKey === ' ' || mainKey === 'Space') {
            var tag = el.tagName;
            var role = getRole(el);
            if (tag === 'BUTTON' || role === 'button' || role === 'checkbox' || role === 'radio') {
              el.click();
            }
          }
        }

        el.dispatchEvent(new KeyboardEvent('keyup', eventInit));

        var role = getRole(el);
        var name = el.getAttribute('aria-label') || el.textContent.trim().substring(0, 50) || role;
        return { success: true, description: "Pressed " + keyStr + " on " + role + " element: " + name };
      })();
      `,
    });

    const { success, description } = results[0];
    await this.client.sendResourceToServer({
      resource: "element-interaction-result",
      correlationId,
      success,
      description,
    });
  }
}
