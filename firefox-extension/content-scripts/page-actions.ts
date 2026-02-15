// Content script that is injected into pages to perform accessibility
// snapshot building and element interactions. Uses aria-api for W3C-spec
// compliant role and name computation.

import { getRole as ariaGetRole, getName as ariaGetName } from "aria-api";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PageActionParams {
  action: string;
  chunkNumber?: number;
  maxChunkSize?: number;
  ref?: number;
  text?: string;
  value?: string;
  key?: string;
}

interface PageActionResult {
  success?: boolean;
  description?: string;
  snapshot?: string;
  overview?: string;
  chunkNumber?: number;
  totalChunks?: number;
  totalLength?: number;
  error?: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const INTERESTING_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "checkbox",
  "radio",
  "slider",
  "spinbutton",
  "switch",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "treeitem",
  "navigation",
  "main",
  "banner",
  "contentinfo",
  "complementary",
  "form",
  "region",
  "search",
  "heading",
  "list",
  "listitem",
  "table",
  "row",
  "cell",
  "columnheader",
  "rowheader",
  "article",
  "dialog",
  "group",
  "figure",
  "img",
  "image",
  "alert",
  "alertdialog",
  "status",
  "progressbar",
  "meter",
  "menu",
  "menubar",
  "tablist",
  "tabpanel",
  "toolbar",
  "radiogroup",
  "tree",
  "treegrid",
  "grid",
  "gridcell",
  "separator",
  "tooltip",
  "log",
]);

const HEADING_LEVELS: Record<string, number> = {
  H1: 1,
  H2: 2,
  H3: 3,
  H4: 4,
  H5: 5,
  H6: 6,
};

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function isVisible(el: Element): boolean {
  if (el.getAttribute("aria-hidden") === "true") return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  return true;
}

/**
 * Simulate a realistic click on an element with the full pointer/mouse event
 * sequence that modern SPA frameworks (React, etc.) expect. This replaces bare
 * `HTMLElement.click()` calls which don't carry coordinates or pointer events.
 */
function simulateClick(el: Element): void {
  const htmlEl = el as HTMLElement;

  // 1. Scroll into view
  htmlEl.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" });

  // 2. Calculate center coordinates
  const rect = htmlEl.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;

  // 3. Resolve the actual innermost element at those coordinates,
  //    like a real browser click does via hit-testing.
  const hitTarget = document.elementFromPoint(x, y) || el;

  const shared: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: 1,
  };

  // 4. Hover sequence (establishes pointer presence)
  hitTarget.dispatchEvent(new PointerEvent("pointerover", { ...shared, pointerId: 1, isPrimary: true }));
  hitTarget.dispatchEvent(new MouseEvent("mouseover", shared));
  hitTarget.dispatchEvent(new PointerEvent("pointermove", { ...shared, pointerId: 1, isPrimary: true }));
  hitTarget.dispatchEvent(new MouseEvent("mousemove", shared));

  // 5. Press sequence
  hitTarget.dispatchEvent(new PointerEvent("pointerdown", { ...shared, pointerId: 1, isPrimary: true }));
  hitTarget.dispatchEvent(new MouseEvent("mousedown", shared));

  // 6. Focus the element (between mousedown and mouseup, like browsers do)
  (hitTarget as HTMLElement).focus();

  // 7. Release sequence
  const releaseShared = { ...shared, buttons: 0 };
  hitTarget.dispatchEvent(new PointerEvent("pointerup", { ...releaseShared, pointerId: 1, isPrimary: true }));
  hitTarget.dispatchEvent(new MouseEvent("mouseup", releaseShared));

  // 8. Click event
  hitTarget.dispatchEvent(new MouseEvent("click", releaseShared));
}

function isContentEditableElement(el: Element): boolean {
  const ce = el.getAttribute("contenteditable");
  return ce === "true" || ce === "";
}

/**
 * Returns the element's accessible role if it's "interesting" (i.e. should
 * receive a ref number in the snapshot), or null otherwise.
 *
 * Uses aria-api's getRole() for W3C-spec compliance, with a contenteditable
 * fallback (aria-api doesn't know about contenteditable → textbox mapping).
 */
function getInterestingRole(el: Element): string | null {
  // Contenteditable fallback — aria-api returns 'generic' for these
  if (isContentEditableElement(el)) return "textbox";

  const role = ariaGetRole(el);
  if (role && INTERESTING_ROLES.has(role)) return role;

  return null;
}

/**
 * Walk the DOM and find the element matching a given ref number.
 * The ref numbering must match buildTree's traversal order exactly.
 */
function findElementByRef(targetRef: number): Element | null {
  const counter = { ref: 0 };
  function walk(node: Node): Element | null {
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (!isVisible(el)) continue;
      const role = getInterestingRole(el);
      if (role) {
        counter.ref++;
        if (counter.ref === targetRef) return el;
      }
      const found = walk(el);
      if (found) return found;
    }
    return null;
  }
  return walk(document.body);
}

function getStates(el: Element): string[] {
  const states: string[] = [];
  const htmlEl = el as HTMLInputElement;
  if (htmlEl.disabled) states.push("disabled");
  if (htmlEl.checked) states.push("checked");
  if (htmlEl.required) states.push("required");
  if (htmlEl.readOnly) states.push("readonly");
  if (htmlEl.selected) states.push("selected");
  const ariaExpanded = el.getAttribute("aria-expanded");
  if (ariaExpanded === "true") states.push("expanded");
  else if (ariaExpanded === "false") states.push("collapsed");
  const ariaSelected = el.getAttribute("aria-selected");
  if (ariaSelected === "true") states.push("selected");
  const ariaPressed = el.getAttribute("aria-pressed");
  if (ariaPressed === "true") states.push("pressed");
  return states;
}

function getNodeAttributes(el: Element, role: string): string[] {
  const attrs: string[] = [];
  if (role === "heading") {
    attrs.push("level=" + (HEADING_LEVELS[el.tagName] || 1));
  }
  if (role === "link" && (el as HTMLAnchorElement).href) {
    attrs.push("url=" + (el as HTMLAnchorElement).href);
  }
  if (role === "textbox" || role === "searchbox" || role === "combobox") {
    let val: string;
    if (typeof (el as HTMLInputElement).value === "string") {
      val = (el as HTMLInputElement).value.substring(0, 100);
    } else {
      val = (el.textContent || "").trim().substring(0, 100);
    }
    if (val) attrs.push("value=" + val);
  }
  if (role === "option") {
    const optVal = el.getAttribute("value");
    if (optVal !== null) attrs.push("value=" + optVal);
  }
  return attrs;
}

// ---------------------------------------------------------------------------
// Action: snapshot
// ---------------------------------------------------------------------------

function buildSnapshot(params: PageActionParams): PageActionResult {
  const maxChunkSize = params.maxChunkSize || 50000;
  const chunkNumber = params.chunkNumber || 1;

  function buildTree(
    node: Node,
    depth: number,
    counter: { ref: number }
  ): string[] {
    const lines: string[] = [];
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType === Node.TEXT_NODE) {
        let text = (child.textContent || "").trim();
        if (text) {
          if (text.length > 200) text = text.substring(0, 200) + "...";
          lines.push(
            "  ".repeat(depth) + '- text "' + text.replace(/"/g, '\\"') + '"'
          );
        }
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (!isVisible(el)) continue;
      const role = getInterestingRole(el);
      if (role) {
        counter.ref++;
        let name = "";
        try {
          name = ariaGetName(el) || "";
        } catch {
          // Fallback if aria-api fails for this element
          name =
            el.getAttribute("aria-label") ||
            (el.textContent || "").trim().substring(0, 200);
        }
        if (name.length > 200) name = name.substring(0, 200) + "...";
        const states = getStates(el);
        const attrs = getNodeAttributes(el, role);
        const allAttrs = attrs.concat(states);
        let line = "  ".repeat(depth) + "[" + counter.ref + "] " + role;
        if (name) line += ' "' + name.replace(/"/g, '\\"') + '"';
        if (allAttrs.length) line += " [" + allAttrs.join(", ") + "]";
        lines.push(line);
        const childLines = buildTree(el, depth + 1, counter);
        if (childLines.length) lines.push(...childLines);
      } else {
        const childLines = buildTree(el, depth, counter);
        if (childLines.length) lines.push(...childLines);
      }
    }
    return lines;
  }

  const fullText = buildTree(document.body, 0, { ref: 0 }).join("\n");
  const totalLength = fullText.length;
  const totalChunks = Math.ceil(totalLength / maxChunkSize) || 1;
  const start = (chunkNumber - 1) * maxChunkSize;
  const snapshot = fullText.substring(start, start + maxChunkSize);
  return { snapshot, chunkNumber, totalChunks, totalLength };
}

// ---------------------------------------------------------------------------
// Action: overview
// ---------------------------------------------------------------------------

const LANDMARK_ROLES = new Set([
  "banner",
  "navigation",
  "main",
  "complementary",
  "contentinfo",
  "search",
  "form",
  "region",
  "article",
]);

interface LandmarkInfo {
  ref: number;
  role: string;
  name: string;
  depth: number;
  element: Element;
  children: LandmarkInfo[];
  interactiveCounts: Record<string, number>;
  headings: string[];
}

function buildOverview(): PageActionResult {
  const landmarks: LandmarkInfo[] = [];
  const landmarkStack: LandmarkInfo[] = [];
  let totalInteractive = 0;
  let outsideInteractive = 0;

  function walk(node: Node, counter: { ref: number }): void {
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (!isVisible(el)) continue;

      const role = getInterestingRole(el);
      if (role) {
        counter.ref++;

        const isLandmark = LANDMARK_ROLES.has(role);
        const isInteractive = [
          "button", "link", "textbox", "searchbox", "combobox", "listbox",
          "checkbox", "radio", "slider", "spinbutton", "switch", "menuitem",
          "menuitemcheckbox", "menuitemradio", "tab", "option", "treeitem",
        ].includes(role);

        if (isInteractive) {
          totalInteractive++;
          if (landmarkStack.length === 0) {
            outsideInteractive++;
          } else {
            const current = landmarkStack[landmarkStack.length - 1];
            current.interactiveCounts[role] = (current.interactiveCounts[role] || 0) + 1;
          }
        }

        if (role === "heading" && landmarkStack.length > 0) {
          const current = landmarkStack[landmarkStack.length - 1];
          let hName = "";
          try {
            hName = ariaGetName(el) || "";
          } catch {
            hName = (el.textContent || "").trim().substring(0, 80);
          }
          if (hName && current.headings.length < 5) {
            current.headings.push(hName.length > 60 ? hName.substring(0, 60) + "..." : hName);
          }
        }

        if (isLandmark) {
          let name = "";
          try {
            name = ariaGetName(el) || "";
          } catch {
            name = el.getAttribute("aria-label") || "";
          }

          const info: LandmarkInfo = {
            ref: counter.ref,
            role,
            name: name.length > 80 ? name.substring(0, 80) + "..." : name,
            depth: landmarkStack.length,
            element: el,
            children: [],
            interactiveCounts: {},
            headings: [],
          };

          if (landmarkStack.length > 0) {
            landmarkStack[landmarkStack.length - 1].children.push(info);
          } else {
            landmarks.push(info);
          }

          landmarkStack.push(info);
          walk(el, counter);
          landmarkStack.pop();
          continue; // don't walk children again
        }
      }
      walk(el, counter);
    }
  }

  walk(document.body, { ref: 0 });

  // Format the overview
  const lines: string[] = [];
  lines.push(`Page overview (${totalInteractive} interactive elements):\n`);

  function formatLandmark(lm: LandmarkInfo, indent: number): void {
    const pad = "  ".repeat(indent);
    let line = `${pad}[${lm.ref}] ${lm.role}`;
    if (lm.name) line += ` "${lm.name}"`;

    const hints: string[] = [];
    for (const [r, count] of Object.entries(lm.interactiveCounts)) {
      hints.push(`${count} ${count === 1 ? r : r + "s"}`);
    }
    if (lm.headings.length > 0) {
      hints.push('headings: "' + lm.headings.join('", "') + '"');
    }
    if (hints.length) line += " — " + hints.join(", ");

    lines.push(line);

    for (const child of lm.children) {
      formatLandmark(child, indent + 1);
    }
  }

  for (const lm of landmarks) {
    formatLandmark(lm, 0);
  }

  if (outsideInteractive > 0) {
    lines.push(`\n${outsideInteractive} interactive element${outsideInteractive === 1 ? "" : "s"} outside any landmark section.`);
  }

  if (landmarks.length < 2) {
    lines.push(`\nThis page has few landmark sections. Consider using "get-tab-accessibility-snapshot" for the full tree.`);
  }

  lines.push(`\nUse get-tab-accessibility-section with a ref number to drill into a section.`);

  return { overview: lines.join("\n") };
}

// ---------------------------------------------------------------------------
// Action: snapshot-section
// ---------------------------------------------------------------------------

function buildScopedSnapshot(params: PageActionParams): PageActionResult {
  const targetRef = params.ref!;
  const maxChunkSize = params.maxChunkSize || 50000;
  const chunkNumber = params.chunkNumber || 1;

  // First, find the scope element and its DOM node
  let scopeElement: Element | null = null;

  function findScope(node: Node, counter: { ref: number }): void {
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (!isVisible(el)) continue;
      const role = getInterestingRole(el);
      if (role) {
        counter.ref++;
        if (counter.ref === targetRef) {
          scopeElement = el;
          return;
        }
      }
      findScope(el, counter);
      if (scopeElement) return;
    }
  }

  findScope(document.body, { ref: 0 });

  if (!scopeElement) {
    return { error: `Element ref ${targetRef} not found. The page may have changed since the last snapshot.` };
  }

  // Now walk the full DOM with global ref counting, but only output elements
  // that are descendants of scopeElement
  function buildTree(
    node: Node,
    depth: number,
    counter: { ref: number }
  ): string[] {
    const lines: string[] = [];
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const inScope = scopeElement!.contains(child);

      if (child.nodeType === Node.TEXT_NODE) {
        if (inScope) {
          let text = (child.textContent || "").trim();
          if (text) {
            if (text.length > 200) text = text.substring(0, 200) + "...";
            lines.push(
              "  ".repeat(depth) + '- text "' + text.replace(/"/g, '\\"') + '"'
            );
          }
        }
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (!isVisible(el)) continue;
      const role = getInterestingRole(el);
      if (role) {
        counter.ref++;
        if (inScope) {
          let name = "";
          try {
            name = ariaGetName(el) || "";
          } catch {
            name =
              el.getAttribute("aria-label") ||
              (el.textContent || "").trim().substring(0, 200);
          }
          if (name.length > 200) name = name.substring(0, 200) + "...";
          const states = getStates(el);
          const attrs = getNodeAttributes(el, role);
          const allAttrs = attrs.concat(states);
          let line = "  ".repeat(depth) + "[" + counter.ref + "] " + role;
          if (name) line += ' "' + name.replace(/"/g, '\\"') + '"';
          if (allAttrs.length) line += " [" + allAttrs.join(", ") + "]";
          lines.push(line);
          const childLines = buildTree(el, depth + 1, counter);
          if (childLines.length) lines.push(...childLines);
        } else {
          // Still need to walk children in case they contain or lead to scope
          const childLines = buildTree(el, depth, counter);
          if (childLines.length) lines.push(...childLines);
        }
      } else {
        const childLines = buildTree(el, inScope ? depth : depth, counter);
        if (childLines.length) lines.push(...childLines);
      }
    }
    return lines;
  }

  const fullText = buildTree(document.body, 0, { ref: 0 }).join("\n");
  const totalLength = fullText.length;
  const totalChunks = Math.ceil(totalLength / maxChunkSize) || 1;
  const start = (chunkNumber - 1) * maxChunkSize;
  const snapshot = fullText.substring(start, start + maxChunkSize);
  return { snapshot, chunkNumber, totalChunks, totalLength };
}

// ---------------------------------------------------------------------------
// Action: click
// ---------------------------------------------------------------------------

function clickElement(params: PageActionParams): PageActionResult {
  const el = findElementByRef(params.ref!);
  if (!el) {
    return {
      success: false,
      description: `Element ref ${params.ref} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again.`,
    };
  }
  simulateClick(el);
  const role = getInterestingRole(el);
  const name =
    el.getAttribute("aria-label") ||
    (el.textContent || "").trim().substring(0, 50) ||
    role;
  return { success: true, description: "Clicked " + role + " element: " + name };
}

// ---------------------------------------------------------------------------
// Action: type
// ---------------------------------------------------------------------------

function typeElement(params: PageActionParams): PageActionResult {
  const el = findElementByRef(params.ref!);
  if (!el) {
    return {
      success: false,
      description: `Element ref ${params.ref} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again.`,
    };
  }
  const role = getInterestingRole(el);
  if (role !== "textbox" && role !== "searchbox" && el.tagName !== "TEXTAREA") {
    return {
      success: false,
      description: `Element ref ${params.ref} is a ${role}, not a text input. Only textbox, searchbox, and textarea elements can be typed into.`,
    };
  }
  simulateClick(el);
  if (isContentEditableElement(el)) {
    document.execCommand("selectAll", false, undefined);
    document.execCommand("insertText", false, params.text);
    el.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      cancelable: false,
      inputType: "insertText",
      data: params.text,
    }));
  } else {
    const proto =
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      proto,
      "value"
    )!.set!;
    nativeInputValueSetter.call(el, params.text);
    el.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      cancelable: false,
      inputType: "insertText",
      data: params.text,
    }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return { success: true, description: "Typed text into " + role + " element" };
}

// ---------------------------------------------------------------------------
// Action: select
// ---------------------------------------------------------------------------

function selectOption(params: PageActionParams): PageActionResult {
  const el = findElementByRef(params.ref!) as HTMLSelectElement | null;
  if (!el) {
    return {
      success: false,
      description: `Element ref ${params.ref} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again.`,
    };
  }
  const role = getInterestingRole(el);
  if (role !== "combobox" || el.tagName !== "SELECT") {
    return {
      success: false,
      description: `Element ref ${params.ref} is a ${role}, not a select/combobox element.`,
    };
  }
  const targetValue = params.value!;
  const options = Array.from(el.options);
  const match = options.find(
    (opt) =>
      opt.value === targetValue || opt.textContent!.trim() === targetValue
  );
  if (!match) {
    const available = options
      .map((opt) => opt.value + ' ("' + opt.textContent!.trim() + '")')
      .join(", ");
    return {
      success: false,
      description: `Option ${JSON.stringify(targetValue)} not found. Available options: ${available}`,
    };
  }
  simulateClick(el);
  el.value = match.value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return {
    success: true,
    description: `Selected option ${JSON.stringify(match.textContent!.trim())} (value=${match.value})`,
  };
}

// ---------------------------------------------------------------------------
// Action: clear
// ---------------------------------------------------------------------------

function clearInput(params: PageActionParams): PageActionResult {
  const el = findElementByRef(params.ref!);
  if (!el) {
    return {
      success: false,
      description: `Element ref ${params.ref} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again.`,
    };
  }
  const role = getInterestingRole(el);
  if (role !== "textbox" && role !== "searchbox" && el.tagName !== "TEXTAREA") {
    return {
      success: false,
      description: `Element ref ${params.ref} is a ${role}, not a text input. Only textbox, searchbox, and textarea elements can be cleared.`,
    };
  }
  simulateClick(el);
  if (isContentEditableElement(el)) {
    document.execCommand("selectAll", false, undefined);
    document.execCommand("delete", false, undefined);
    el.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      cancelable: false,
      inputType: "deleteContentBackward",
      data: null,
    }));
  } else {
    const proto =
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      proto,
      "value"
    )!.set!;
    nativeInputValueSetter.call(el, "");
    el.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      cancelable: false,
      inputType: "deleteContentBackward",
      data: null,
    }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return { success: true, description: "Cleared " + role + " element" };
}

// ---------------------------------------------------------------------------
// Action: pressKey
// ---------------------------------------------------------------------------

function pressKey(params: PageActionParams): PageActionResult {
  const el = findElementByRef(params.ref!);
  if (!el) {
    return {
      success: false,
      description: `Element ref ${params.ref} not found. The page may have changed since the last accessibility snapshot. Please take a new snapshot and try again.`,
    };
  }

  const keyStr = params.key!;
  const parts = keyStr.split("+");
  const mainKey = parts.pop()!;
  const modifierNames = parts.map((m) => m.toLowerCase());

  const MODIFIER_ALIASES: Record<string, string> = {
    ctrl: "control",
    cmd: "meta",
    command: "meta",
  };
  let ctrlKey = false,
    shiftKey = false,
    altKey = false,
    metaKey = false;
  for (const modName of modifierNames) {
    const mod = MODIFIER_ALIASES[modName] || modName;
    if (mod === "control") ctrlKey = true;
    else if (mod === "shift") shiftKey = true;
    else if (mod === "alt") altKey = true;
    else if (mod === "meta") metaKey = true;
  }

  const KEY_CODE_MAP: Record<string, number> = {
    Enter: 13,
    Tab: 9,
    Escape: 27,
    Space: 32,
    " ": 32,
    Backspace: 8,
    Delete: 46,
    ArrowUp: 38,
    ArrowDown: 40,
    ArrowLeft: 37,
    ArrowRight: 39,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
  };

  const CODE_MAP: Record<string, string> = {
    Enter: "Enter",
    Tab: "Tab",
    Escape: "Escape",
    Space: "Space",
    " ": "Space",
    Backspace: "Backspace",
    Delete: "Delete",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
  };

  const keyCode =
    KEY_CODE_MAP[mainKey] || mainKey.toUpperCase().charCodeAt(0);
  const code =
    CODE_MAP[mainKey] ||
    (mainKey.length === 1 ? "Key" + mainKey.toUpperCase() : mainKey);
  const isCharKey = mainKey.length === 1;

  const eventInit: KeyboardEventInit & { keyCode: number; which: number } = {
    key: mainKey,
    code,
    keyCode,
    which: keyCode,
    ctrlKey,
    shiftKey,
    altKey,
    metaKey,
    bubbles: true,
    cancelable: true,
  };

  (el as HTMLElement).focus();

  const keydownEvent = new KeyboardEvent("keydown", eventInit);
  el.dispatchEvent(keydownEvent);
  const prevented = keydownEvent.defaultPrevented;

  if (isCharKey || mainKey === "Enter") {
    el.dispatchEvent(new KeyboardEvent("keypress", eventInit));
  }

  if (!prevented) {
    if (mainKey === "Enter") {
      const form = (el as HTMLElement).closest("form");
      if (form) {
        if (typeof form.requestSubmit === "function") {
          form.requestSubmit();
        } else {
          form.submit();
        }
      } else if (
        el.tagName === "A" ||
        el.tagName === "BUTTON" ||
        el.getAttribute("role") === "button"
      ) {
        simulateClick(el);
      }
    } else if (mainKey === "Tab") {
      const focusable = Array.from(
        document.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((e) => (e as HTMLElement).offsetParent !== null);
      const idx = focusable.indexOf(el);
      if (idx !== -1) {
        const next = shiftKey ? idx - 1 : idx + 1;
        if (next >= 0 && next < focusable.length) {
          (focusable[next] as HTMLElement).focus();
        }
      }
    } else if (mainKey === "Escape") {
      const dialog = (el as HTMLElement).closest(
        "dialog[open]"
      ) as HTMLDialogElement | null;
      if (dialog) {
        dialog.close();
      }
    } else if (mainKey === " " || mainKey === "Space") {
      const role = getInterestingRole(el);
      if (
        el.tagName === "BUTTON" ||
        role === "button" ||
        role === "checkbox" ||
        role === "radio"
      ) {
        simulateClick(el);
      }
    }
  }

  el.dispatchEvent(new KeyboardEvent("keyup", eventInit));

  const role = getInterestingRole(el);
  const name =
    el.getAttribute("aria-label") ||
    (el.textContent || "").trim().substring(0, 50) ||
    role;
  return {
    success: true,
    description: "Pressed " + keyStr + " on " + role + " element: " + name,
  };
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

try {
  const params: PageActionParams = (window as any).__bcmcpParams;
  let result: PageActionResult;

  switch (params.action) {
    case "snapshot":
      result = buildSnapshot(params);
      break;
    case "overview":
      result = buildOverview();
      break;
    case "snapshot-section":
      result = buildScopedSnapshot(params);
      break;
    case "click":
      result = clickElement(params);
      break;
    case "type":
      result = typeElement(params);
      break;
    case "select":
      result = selectOption(params);
      break;
    case "clear":
      result = clearInput(params);
      break;
    case "pressKey":
      result = pressKey(params);
      break;
    default:
      result = { error: "Unknown action: " + params.action };
  }

  (window as any).__bcmcpResult = result;
} catch (err: any) {
  (window as any).__bcmcpResult = {
    error: err.message || String(err),
  };
}
